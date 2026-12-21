"""Dandanplay-compatible local reverse proxy for MPV Lazy (uosc_danmaku)."""
from __future__ import annotations

import hashlib
import os
import time
from urllib.parse import parse_qsl, urlencode

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from guard.service import GuardService, empty_payload

DEFAULT_MPV_UPSTREAM = "https://danmaku-api.152468.xyz"
MPV_SYNC_WAIT_SECONDS = 25.0


def get_mpv_upstream() -> str:
    return os.environ.get("DANMAKU_GUARD_MPV_UPSTREAM", DEFAULT_MPV_UPSTREAM).rstrip("/")


def install_mpv_routes(
    app: FastAPI,
    service: GuardService,
    upstream_client: httpx.AsyncClient | None = None,
) -> None:
    def make_client() -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=20.0, follow_redirects=True)

    async def forward_raw(method: str, upstream_path: str, request: Request) -> Response:
        service.last_mpv_connect = time.time()
        url = f"{get_mpv_upstream()}{upstream_path}"
        params = list(request.query_params.multi_items())
        body = await request.body() if method == "POST" else None
        headers = {
            "Accept": "application/json",
            "User-Agent": request.headers.get("user-agent", "mpv_danmaku/1.0"),
        }
        if method == "POST":
            headers["Content-Type"] = request.headers.get("content-type", "application/json")

        try:
            if upstream_client is not None:
                resp = await upstream_client.request(
                    method, url, params=params, content=body, headers=headers
                )
            else:
                async with make_client() as client:
                    resp = await client.request(
                        method, url, params=params, content=body, headers=headers
                    )
        except httpx.HTTPError as error:
            raise HTTPException(502, "无法连接上游弹幕源。") from error

        return Response(
            content=resp.content,
            status_code=resp.status_code,
            media_type=resp.headers.get("content-type", "application/json"),
        )

    async def filter_upstream_comments(
        source: str,
        episode_label: str,
        upstream_path: str,
        request: Request,
    ) -> JSONResponse:
        service.last_mpv_connect = time.time()
        settings = service.settings

        cached = service.store.latest(source, settings.profile, settings.cache_hours)
        if cached and cached["state"] == "ready":
            service.cache_hits += 1
            return JSONResponse(service.response_for(cached))

        url = f"{get_mpv_upstream()}{upstream_path}"
        params = list(request.query_params.multi_items())
        headers = {
            "Accept": "application/json",
            "User-Agent": request.headers.get("user-agent", "mpv_danmaku/1.0"),
        }
        try:
            if upstream_client is not None:
                resp = await upstream_client.get(url, params=params, headers=headers)
            else:
                async with make_client() as client:
                    resp = await client.get(url, params=params, headers=headers)
            resp.raise_for_status()
            payload = resp.json()
        except Exception:
            # Fail-closed: never leak unfiltered danmaku on upstream errors.
            return JSONResponse(empty_payload())

        try:
            job = service.submit(source, episode_label, payload)
        except ValueError:
            return JSONResponse(empty_payload())

        if service.is_ready and job["state"] != "ready":
            wait_sec = max(float(settings.proxy_wait_seconds), MPV_SYNC_WAIT_SECONDS)
            updated = await service.wait_for_job(job["id"], wait_sec)
            if updated:
                job = updated

        return JSONResponse(service.response_for(job))

    @app.post("/mpv/api/v2/match")
    async def mpv_match(request: Request):
        return await forward_raw("POST", "/api/v2/match", request)

    @app.get("/mpv/api/v2/search/anime")
    async def mpv_search_anime(request: Request):
        return await forward_raw("GET", "/api/v2/search/anime", request)

    @app.get("/mpv/api/v2/bangumi/{bangumi_id}")
    async def mpv_bangumi(bangumi_id: str, request: Request):
        return await forward_raw("GET", f"/api/v2/bangumi/{bangumi_id}", request)

    @app.get("/mpv/api/v2/comment/{episode_id}")
    async def mpv_comment(episode_id: str, request: Request):
        query = sorted(
            (k, v)
            for k, v in parse_qsl(request.url.query)
            if k in {"withRelated", "chConvert"}
        )
        source = f"mpv/comment/{episode_id}?{urlencode(query)}"
        return await filter_upstream_comments(
            source,
            episode_id,
            f"/api/v2/comment/{episode_id}",
            request,
        )

    @app.get("/mpv/api/v2/extcomment")
    async def mpv_extcomment(request: Request):
        target_url = request.query_params.get("url", "").strip()
        if not target_url:
            return JSONResponse(empty_payload())
        digest = hashlib.sha256(target_url.encode("utf-8")).hexdigest()[:12]
        source = f"mpv/ext/{digest}"
        return await filter_upstream_comments(
            source,
            f"外链 {digest[:8]}",
            "/api/v2/extcomment",
            request,
        )
