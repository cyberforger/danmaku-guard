"""Narrow, authenticated bridge for the manually enabled Bilibili Chrome extension."""
from __future__ import annotations

import json
import re
import secrets
import time

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from guard.service import GuardService


class BrowserComment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64)
    at: int = Field(ge=0, le=2_147_483_647)
    mode: int = Field(ge=1, le=9)
    color: int = Field(ge=0, le=16_777_215)
    size: int = Field(ge=12, le=100)
    text: str = Field(max_length=2000)


class BrowserSegment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cid: str = Field(pattern=r"^[1-9][0-9]{0,19}$")
    segment: int = Field(ge=1, le=1000)
    comments: list[BrowserComment] = Field(max_length=12_000)

    @model_validator(mode="after")
    def bound_input(self):
        if sum(len(item.text) for item in self.comments) > 1_000_000:
            raise ValueError("弹幕片段过大。")
        if len({item.id for item in self.comments}) != len(self.comments):
            raise ValueError("弹幕编号重复。")
        start = (self.segment - 1) * 360_000
        if any(not start <= item.at < start + 360_000 for item in self.comments):
            raise ValueError("弹幕时间与片段不一致。")
        return self


def install_browser_routes(app: FastAPI, service: GuardService, token: str) -> None:
    def require_extension(request: Request):
        origin = request.headers.get("origin", "")
        if origin and not re.fullmatch(r"chrome-extension://[a-p]{32}", origin):
            raise HTTPException(403, "仅允许浏览器插件连接。")
        if request.headers.get("x-guard-client") != "bilibili-extension":
            raise HTTPException(403, "请从插件连接本地服务。")

    def require_token(request: Request):
        require_extension(request)
        if not secrets.compare_digest(request.headers.get("x-guard-token", ""), token):
            raise HTTPException(403, "本地连接已更新，请重试。")

    def browser_job(identifier: str):
        job = service.store.get(identifier)
        if not job or not job["source"].startswith("bilibili/cid/"):
            raise HTTPException(404, "找不到该弹幕任务。")
        return job

    def describe(job):
        original = json.loads(job["original"])["comments"]
        labels = service.store.decisions(service.settings.profile, [c["m"] for c in original])
        strict = service.settings.strict
        approved = [
            c
            for c in original
            if labels.get(c["m"]) == "safe"
            or (not strict and labels.get(c["m"]) == "uncertain")
        ]
        known = sum(c["m"] in labels for c in original)
        return {
            "id": job["id"],
            "profile": service.settings.profile,
            "state": job["state"],
            "total": len(original),
            "done": known,
            "kept": len(approved),
            "hidden": known - len(approved),
            "error": job["error"],
            "comments": [
                {
                    "id": c["cid"],
                    "at": c["at"],
                    "mode": c["mode"],
                    "color": c["color"],
                    "size": c["size"],
                    "text": c["m"],
                }
                for c in approved
            ],
        }

    @app.get("/api/browser/connect")
    async def connect(request: Request):
        require_extension(request)
        service.last_browser_connect = time.time()
        return {
            "token": token,
            "version": 1,
            "model": service.settings.model,
            "ai_ready": service.is_ready,
        }

    @app.post("/api/browser/segments")
    async def submit_segment(request: Request, segment: BrowserSegment):
        require_token(request)
        service.last_browser_connect = time.time()
        comments = [
            {
                "cid": c.id,
                "at": c.at,
                "mode": c.mode,
                "color": c.color,
                "size": c.size,
                "m": c.text,
            }
            for c in sorted(segment.comments, key=lambda item: (item.at, item.id))
        ]
        job = service.submit(
            f"bilibili/cid/{segment.cid}/segment/{segment.segment}",
            f"B站 {segment.cid} · 片段 {segment.segment}",
            {"comments": comments},
        )
        return describe(job)

    @app.get("/api/browser/jobs/{identifier}")
    async def job_status(identifier: str, request: Request):
        require_token(request)
        return describe(browser_job(identifier))

    @app.post("/api/browser/jobs/{identifier}/retry")
    async def retry_job(identifier: str, request: Request):
        require_token(request)
        job = browser_job(identifier)
        if job["state"] == "failed":
            service.store.retry(identifier)
            service.wake.set()
        return describe(browser_job(identifier))
