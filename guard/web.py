from __future__ import annotations

import secrets
import time
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from guard import __version__
from guard.browser import install_browser_routes
from guard.classifier import ClassifierError
from guard.config import ProviderKind, Settings, load_presets
from guard.mpv import install_mpv_routes
from guard.service import GuardService

STATIC_DIR = Path(__file__).parent / "static"


class ConfigUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: ProviderKind
    preset_id: str = Field(default="", max_length=64)
    base_url: str = Field(min_length=1, max_length=300)
    model: str = Field(min_length=1, max_length=120)
    batch_size: int = Field(ge=20, le=1000)
    first_batch_size: int = Field(default=64, ge=10, le=200)
    concurrency: int = Field(default=4, ge=1, le=12)
    timeout_seconds: int = Field(ge=10, le=300)
    proxy_wait_seconds: int = Field(default=8, ge=0, le=30)
    strict: bool
    hide_hype: bool
    fastpath_enabled: bool = True
    cache_hours: int = Field(ge=1, le=168)
    cache_days: int = Field(default=30, ge=1, le=365)
    api_key: str | None = Field(default=None, max_length=512)
    clear_api_key: bool = False


def create_app(service: GuardService, proxy_port: int, web_port: int) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    token = secrets.token_urlsafe(32)
    presets = load_presets()

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        expected = {f"127.0.0.1:{web_port}", f"localhost:{web_port}", "testserver"}
        if request.headers.get("host") not in expected:
            return JSONResponse({"detail": "仅允许本机访问。"}, status_code=403)
        if (
            request.method != "GET"
            and request.url.path != "/mpv/api/v2/match"
            and not secrets.compare_digest(request.headers.get("x-guard-token", ""), token)
        ):
            return JSONResponse({"detail": "请从本地控制页操作。"}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data:; frame-ancestors 'none'; connect-src 'self'"
        )
        return response

    @app.get("/", response_class=HTMLResponse)
    async def index():
        document = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
        return (
            document.replace("__GUARD_TOKEN__", token)
            .replace("__PROXY_PORT__", str(proxy_port))
            .replace("__WEB_PORT__", str(web_port))
        )

    @app.get("/static/styles.css")
    async def styles():
        return Response(
            (STATIC_DIR / "styles.css").read_text(encoding="utf-8"),
            media_type="text/css; charset=utf-8",
        )

    @app.get("/static/app.js")
    async def app_js():
        return Response(
            (STATIC_DIR / "app.js").read_text(encoding="utf-8"),
            media_type="application/javascript; charset=utf-8",
        )

    @app.get("/api/presets")
    async def get_presets():
        return {
            "presets": presets,
            "configured_slots": service.secrets.configured_slots(),
        }

    @app.get("/api/status")
    async def status(include_jobs: bool = True):
        return {
            "service": "danmaku-guard",
            "version": __version__,
            "settings": asdict(service.settings),
            "ai_ready": service.is_ready,
            "requires_api_key": service.settings.requires_api_key(),
            "has_api_key": service.secrets.has_key(service.settings),
            "masked_api_key": service.secrets.masked(service.settings),
            "configured_slots": service.secrets.configured_slots(),
            "proxy_url": f"http://127.0.0.1:{proxy_port}",
            "proxy_requests": service.proxy_requests,
            "cache_hits": service.cache_hits,
            "last_request": service.last_request,
            "last_browser_connect": service.last_browser_connect,
            "last_mpv_connect": service.last_mpv_connect,
            "last_proxy_error": service.last_proxy_error,
            "last_proxy_diagnostic": service.last_proxy_diagnostic,
            "stats": service.store.summary_stats(),
            "jobs": service.store.list_jobs() if include_jobs else [],
            "pending_jobs": service.store.pending_count(),
        }

    @app.post("/api/config")
    async def configure(update: ConfigUpdate):
        data = update.model_dump()
        api_key = data.pop("api_key", None)
        clear_api_key = data.pop("clear_api_key", False)
        try:
            service.configure(
                Settings(**data),
                api_key=api_key,
                clear_api_key=clear_api_key,
            )
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        return {
            "ok": True,
            "ai_ready": service.is_ready,
            "has_api_key": service.secrets.has_key(service.settings),
            "masked_api_key": service.secrets.masked(service.settings),
            "configured_slots": service.secrets.configured_slots(),
        }

    @app.get("/api/job-groups")
    async def job_groups(
        view: Literal["current", "history"] = "current",
        search: str = Query(default="", max_length=100),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=10, ge=1, le=50),
    ):
        return service.store.job_groups(view, search.strip(), page, page_size)

    @app.get("/api/jobs")
    async def group_jobs(
        group: str = Query(min_length=1, max_length=300),
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=10, ge=1, le=50),
    ):
        return service.store.group_jobs(group, page, page_size)

    @app.post("/api/jobs/{identifier}/retry")
    async def retry(identifier: str):
        if not service.store.retry(identifier):
            raise HTTPException(409, "只有失败的任务可以重试。")
        service.wake.set()
        return {"ok": True}

    @app.post("/api/test")
    async def test_model():
        started = time.perf_counter()
        try:
            labels = await service.classifier.classify(
                ["这段配乐真好听", "剧透：男主最后一集死了"],
                service.settings,
                service.api_key,
                use_canary=False,
                max_attempts=1,
            )
        except Exception as error:
            message = str(error) if isinstance(error, ClassifierError) else "模型连接测试失败。"
            raise HTTPException(400, message) from error
        latency_ms = max(1, int((time.perf_counter() - started) * 1000))
        passed = labels == ["safe", "spoiler"]
        return {
            "ok": passed,
            "latency_ms": latency_ms,
            "message": (
                f"连接成功，基础分类准确（耗时 {latency_ms} ms）。"
                if passed
                else f"接口已连通（{latency_ms} ms），但分类结果未达预期，建议更换推荐模型。"
            ),
        }

    @app.post("/api/jobs/{identifier}/refresh")
    async def refresh_source(identifier: str):
        if not service.store.refresh_source(identifier):
            raise HTTPException(404, "找不到该任务。")
        return {"ok": True}

    @app.post("/api/shutdown")
    async def shutdown():
        service.shutdown.set()
        return {"ok": True}

    install_browser_routes(app, service, token)
    install_mpv_routes(app, service)
    return app
