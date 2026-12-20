from __future__ import annotations

import asyncio
import json
import re
import time
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit

import httpx
from mitmproxy import http

from guard.service import GuardService, empty_payload

TARGET_HOST = "api.dandanplay.net"
COMMENT_PATH = re.compile(r"^/api/v2/comment/(\d+)/?$")
REDIRECT_STATUSES = {301, 302, 303, 307, 308}


def create_redirect_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=12, follow_redirects=False, trust_env=False)


def identify(url: str) -> tuple[str, str] | None:
    parsed = urlsplit(url)
    match = COMMENT_PATH.fullmatch(parsed.path)
    if parsed.hostname != TARGET_HOST or not match:
        return None
    query = sorted(
        (key, value)
        for key, value in parse_qsl(parsed.query)
        if key in {"withRelated", "chConvert"}
    )
    return parsed.path + "?" + urlencode(query), match.group(1)


class GuardAddon:
    def __init__(self, service: GuardService):
        self.service = service
        self.source_fetches: dict[str, asyncio.Task] = {}

    def done(self) -> None:
        for task in self.source_fetches.values():
            task.cancel()

    def record_error(self, diagnostic: dict) -> None:
        self.service.last_proxy_diagnostic = diagnostic
        status = diagnostic.get("status_code")
        suffix = f"（HTTP {status}）" if status else ""
        self.service.last_proxy_error = f"弹幕源响应异常{suffix}，已隐藏弹幕；可重新进入重试。"
        try:
            (self.service.data_dir / "last-proxy-diagnostic.json").write_text(
                json.dumps(diagnostic, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError:
            pass

    async def fetch_redirect(
        self, source: str, episode: str, origin: str, location: str, headers: dict
    ) -> None:
        diagnostic = {"episode": episode, "stage": "redirect-fetch"}
        try:
            url = urljoin(origin, location)
            origin_parts = urlsplit(origin)
            async with asyncio.timeout(40), create_redirect_client() as client:
                for _ in range(5):
                    target = urlsplit(url)
                    if target.scheme != "https" or not target.hostname or target.username:
                        raise ValueError("Unsupported redirect target")
                    diagnostic["redirect_host"] = target.hostname
                    same_origin = (target.hostname, target.port or 443) == (
                        origin_parts.hostname,
                        origin_parts.port or 443,
                    )
                    forwarded = {
                        key: value
                        for key, value in headers.items()
                        if key.lower() in {"user-agent", "accept"}
                        or (
                            same_origin
                            and key.lower()
                            in {"x-auth", "x-appid", "x-timestamp", "x-signature", "authorization"}
                        )
                    }
                    response = await client.get(url, headers=forwarded)
                    diagnostic["status_code"] = response.status_code
                    if response.status_code in REDIRECT_STATUSES:
                        url = urljoin(url, response.headers["location"])
                        continue
                    response.raise_for_status()
                    payload = response.json()
                    if isinstance(payload, dict):
                        diagnostic["json_keys"] = sorted(payload.keys())
                        diagnostic["comments_type"] = type(payload.get("comments")).__name__
                    self.service.submit(source, episode, payload)
                    self.service.last_proxy_error = None
                    self.service.last_proxy_diagnostic = None
                    return
                raise ValueError("Too many source redirects")
        except asyncio.CancelledError:
            raise
        except Exception as error:
            diagnostic["error_type"] = type(error).__name__
            self.record_error(diagnostic)

    @staticmethod
    def replace(flow: http.HTTPFlow, payload: dict, state: str) -> None:
        flow.response = http.Response.make(
            200,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Spoiler-Guard": state,
            },
        )

    def request(self, flow: http.HTTPFlow) -> None:
        target = identify(flow.request.pretty_url)
        if flow.request.method != "GET" or target is None:
            return
        source, _ = target
        self.service.proxy_requests += 1
        self.service.last_request = time.time()
        settings = self.service.settings
        job = self.service.store.latest(source, settings.profile, settings.cache_hours)
        if job:
            self.service.cache_hits += 1
            self.replace(flow, self.service.response_for(job), job["state"])
            flow.metadata["guard_replied"] = True
        elif source in self.source_fetches:
            self.replace(flow, empty_payload(), "fetching")
            flow.metadata["guard_replied"] = True
        else:
            for name in ("if-none-match", "if-modified-since"):
                flow.request.headers.pop(name, None)

    async def response(self, flow: http.HTTPFlow) -> None:
        target = identify(flow.request.pretty_url)
        if flow.request.method != "GET" or target is None or flow.metadata.get("guard_replied"):
            return
        source, episode = target
        diagnostic = {
            "episode": episode,
            "status_code": flow.response.status_code if flow.response else None,
            "content_type": flow.response.headers.get("content-type", "") if flow.response else "",
            "body_bytes": len(flow.response.raw_content or b"") if flow.response else 0,
        }
        try:
            if flow.response and flow.response.status_code in REDIRECT_STATUSES:
                location = flow.response.headers["location"]
                if source not in self.source_fetches:
                    task = asyncio.create_task(
                        self.fetch_redirect(
                            source,
                            episode,
                            flow.request.pretty_url,
                            location,
                            dict(flow.request.headers),
                        )
                    )
                    self.source_fetches[source] = task
                    task.add_done_callback(lambda _task: self.source_fetches.pop(source, None))
                self.replace(flow, empty_payload(), "fetching")
                return
            if not flow.response or flow.response.status_code != 200:
                raise ValueError
            payload = json.loads(flow.response.content)
            if isinstance(payload, dict):
                diagnostic["json_keys"] = sorted(payload.keys())
                diagnostic["comments_type"] = type(payload.get("comments")).__name__
            job = self.service.submit(source, episode, payload)
            # Short sync-wait: if AI finishes fast, return filtered danmaku immediately.
            wait_sec = self.service.settings.proxy_wait_seconds
            if wait_sec > 0 and self.service.is_ready and job["state"] != "ready":
                updated = await self.service.wait_for_job(job["id"], float(wait_sec))
                if updated:
                    job = updated
            self.replace(flow, self.service.response_for(job), job["state"])
            self.service.last_proxy_error = None
            self.service.last_proxy_diagnostic = None
        except Exception as error:
            diagnostic["error_type"] = type(error).__name__
            self.record_error(diagnostic)
            self.replace(flow, empty_payload(), "source-error")
