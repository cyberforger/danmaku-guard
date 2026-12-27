import asyncio
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from guard.config import Settings
from guard.mpv import install_mpv_routes
from guard.service import GuardService


class FakeClassifier:
    async def aclose(self):
        pass

    async def classify(self, texts, settings, api_key, *, use_canary=True, max_attempts=5):
        return ["spoiler" if "死" in t or "剧透" in t else "safe" for t in texts]


@pytest.mark.asyncio
async def test_mpv_comment_filter_and_match_forward(tmp_path: Path):
    def upstream_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v2/match":
            return httpx.Response(200, json={"isMatched": True, "matches": [{"episodeId": 9001}]})
        if request.url.path == "/api/v2/comment/9001":
            return httpx.Response(
                200,
                json={
                    "count": 3,
                    "comments": [
                        {"cid": 1, "p": "1.0,1,16777215", "m": "哈哈哈"},
                        {"cid": 2, "p": "5.0,1,16777215", "m": "这段作画真棒"},
                        {"cid": 3, "p": "9.0,1,16777215", "m": "剧透：男主最后死了"},
                    ],
                },
            )
        return httpx.Response(404)

    service = GuardService(tmp_path, classifier=FakeClassifier())
    service.configure(
        Settings(
            provider="openai_compatible",
            preset_id="ollama-local",
            base_url="http://127.0.0.1:11434/v1",
            model="qwen2.5:7b",
            fastpath_enabled=True,
        )
    )

    app = FastAPI()
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream_handler)) as mock_up:
        install_mpv_routes(app, service, upstream_client=mock_up)
        worker = asyncio.create_task(service.run_worker())
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:17861"
            ) as client:
                match_resp = await client.post("/mpv/api/v2/match", json={"fileName": "ep1.mkv"})
                assert match_resp.status_code == 200
                assert match_resp.json()["matches"][0]["episodeId"] == 9001

                comment_resp = await client.get(
                    "/mpv/api/v2/comment/9001?withRelated=true&chConvert=0"
                )
                assert comment_resp.status_code == 200
                body = comment_resp.json()
                assert body["count"] == 2
                assert [c["m"] for c in body["comments"]] == ["哈哈哈", "这段作画真棒"]
                assert service.last_mpv_connect is not None
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
            service.store.close()


def test_mpv_upstream_error_fails_closed(tmp_path: Path):
    def broken_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="error")

    service = GuardService(tmp_path, classifier=FakeClassifier())
    app = FastAPI()
    mock_up = httpx.AsyncClient(transport=httpx.MockTransport(broken_handler))
    install_mpv_routes(app, service, upstream_client=mock_up)
    client = TestClient(app)

    resp = client.get("/mpv/api/v2/comment/9999")
    assert resp.status_code == 200
    assert resp.json()["comments"] == []
    service.store.close()
