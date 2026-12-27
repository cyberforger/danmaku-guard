import asyncio
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from guard.config import Settings
from guard.service import GuardService
from guard.web import create_app


class FakeClassifier:
    def __init__(self):
        self.calls: list[list[str]] = []

    async def aclose(self):
        pass

    async def classify(self, texts, settings, api_key, *, use_canary=True, max_attempts=5):
        self.calls.append(list(texts))
        await asyncio.sleep(0.02)
        return ["spoiler" if "死" in t or "剧透" in t else "safe" for t in texts]


@pytest.mark.asyncio
async def test_service_fastpath_chronological_and_sync_wait(tmp_path: Path):
    clf = FakeClassifier()
    service = GuardService(tmp_path, classifier=clf)
    service.configure(
        Settings(
            provider="openai_compatible",
            preset_id="ollama-local",
            base_url="http://127.0.0.1:11434/v1",
            model="qwen2.5:7b",
            first_batch_size=10,
            batch_size=20,
            concurrency=4,
            fastpath_enabled=True,
        )
    )

    payload = {
        "comments": [
            {"cid": 1, "p": "120.0,1,16777215", "m": "哈哈哈哈哈"},
            {"cid": 2, "p": "5.0,1,16777215", "m": "这段作画太顶了"},
            {"cid": 3, "p": "10.0,1,16777215", "m": "男主下一集死了"},
            {"cid": 4, "p": "15.0,1,16777215", "m": "哈哈哈"},
        ]
    }
    job = service.submit("/api/v2/comment/1001?", "1001", payload)
    worker = asyncio.create_task(service.run_worker())
    try:
        done_job = await service.wait_for_job(job["id"], 5.0)
        assert done_job is not None
        assert done_job["state"] == "ready"
        assert done_job["fastpath_hits"] == 2
        assert done_job["kept"] == 3
        assert done_job["hidden"] == 1
        assert done_job["duration_ms"] >= 1
        # Fastpath skipped the two laughter comments; AI only saw the 2 remaining texts.
        assert clf.calls == [["这段作画太顶了", "男主下一集死了"]]
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        service.store.close()


def test_web_app_routes_and_secret_masking(tmp_path: Path):
    clf = FakeClassifier()
    service = GuardService(tmp_path, classifier=clf)
    app = create_app(service, proxy_port=17860, web_port=17861)
    client = TestClient(app)

    home = client.get("/")
    assert home.status_code == 200
    assert "MakuPop" in home.text
    token_match = re.search(r'<meta name="guard-token" content="([^"]+)"', home.text)
    assert token_match
    token = token_match.group(1)

    assert client.get("/static/styles.css").status_code == 200
    assert client.get("/static/app.js").status_code == 200

    presets_resp = client.get("/api/presets")
    assert presets_resp.status_code == 200
    assert len(presets_resp.json()["presets"]) >= 5

    # Save an API key and verify it is stored in secrets.json and masked in /api/status
    save_resp = client.post(
        "/api/config",
        headers={"X-Guard-Token": token},
        json={
            "provider": "openai_compatible",
            "preset_id": "zhipu-free",
            "base_url": "https://open.bigmodel.cn/api/paas/v4",
            "model": "glm-4-flash",
            "batch_size": 180,
            "first_batch_size": 64,
            "concurrency": 4,
            "timeout_seconds": 45,
            "proxy_wait_seconds": 8,
            "strict": True,
            "hide_hype": True,
            "fastpath_enabled": True,
            "cache_hours": 6,
            "cache_days": 30,
            "api_key": "sk-secret-value-12345678",
        },
    )
    assert save_resp.status_code == 200
    status = client.get("/api/status").json()
    assert status["service"] == "danmaku-guard"
    assert status["ai_ready"] is True
    assert status["has_api_key"] is True
    assert "secret-value" not in str(status)
    assert status["masked_api_key"].endswith("5678")

    # Test speed-test endpoint
    test_resp = client.post("/api/test", headers={"X-Guard-Token": token}, json={})
    assert test_resp.status_code == 200
    data = test_resp.json()
    assert data["ok"] is True
    assert data["latency_ms"] >= 1

    service.store.close()
