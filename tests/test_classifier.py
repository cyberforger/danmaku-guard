import json

import httpx
import pytest

from guard.classifier import (
    BatchOutputError,
    ClassifierError,
    HttpClassifier,
    RateLimitError,
    parse_sparse_decisions,
)
from guard.config import Settings


def test_parse_sparse_decisions_maps_unlisted_to_safe():
    labels = parse_sparse_decisions('{"spoiler": [1, 3], "uncertain": [2]}', 5)
    assert labels == ["safe", "spoiler", "uncertain", "spoiler", "safe"]


def test_parse_sparse_decisions_extracts_fenced_json():
    raw = '```json\n{"spoiler": [0], "uncertain": []}\n```'
    assert parse_sparse_decisions(raw, 2) == ["spoiler", "safe"]


def test_parse_sparse_decisions_rejects_out_of_range_id():
    with pytest.raises(BatchOutputError):
        parse_sparse_decisions('{"spoiler": [9], "uncertain": []}', 3)


@pytest.mark.asyncio
async def test_openai_compatible_with_canary_passes():
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        user_msg = body["messages"][1]["content"]
        # Find the injected canary line and mark it + index 0 if real spoiler
        spoilers = []
        for line in user_msg.splitlines():
            if ": " in line:
                head, text = line.split(": ", 1)
                if head.isdigit() and ("剧透" in text or "死了" in text):
                    spoilers.append(int(head))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": json.dumps({"spoiler": spoilers, "uncertain": []})}}
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="openai_compatible",
            base_url="https://api.example.com/v1",
            model="test-model",
        )
        texts = [
            "这一段男主死了",
            "画风真舒服",
            "配色好清新",
            "声优配得真好",
            "背景细节拉满",
            "节奏很棒",
        ]
        result = await clf.classify(texts, settings, "sk-test", use_canary=True)
        assert result == ["spoiler", "safe", "safe", "safe", "safe", "safe"]


@pytest.mark.asyncio
async def test_canary_failure_raises_batch_output_error():
    def lazy_handler(_request: httpx.Request) -> httpx.Response:
        # Lazy model returns empty spoiler list, missing the injected canary!
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"spoiler": [], "uncertain": []}'}}]},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(lazy_handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="openai_compatible",
            base_url="https://api.example.com/v1",
            model="lazy-model",
        )
        with pytest.raises(BatchOutputError):
            await clf.classify([f"普通弹幕 {i}" for i in range(6)], settings, "sk-test")


@pytest.mark.asyncio
async def test_gemini_provider_parses_structured_output():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["key"] = request.headers.get("x-goog-api-key")
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {"content": {"parts": [{"text": '{"spoiler": [1], "uncertain": []}'}]}}
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="gemini",
            base_url="https://generativelanguage.googleapis.com/v1beta",
            model="gemini-2.5-flash-lite",
        )
        labels = await clf.classify(["好听", "剧透"], settings, "gem-key", use_canary=False)
        assert labels == ["safe", "spoiler"]
        assert seen["url"].endswith("/models/gemini-2.5-flash-lite:generateContent")
        assert seen["key"] == "gem-key"


@pytest.mark.asyncio
async def test_429_retries_then_succeeds():
    attempts = {"n": 0}

    def handler(_request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "0.01"})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"spoiler": [1], "uncertain": []}'}}]},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="openai_compatible",
            base_url="https://api.example.com/v1",
            model="fast-model",
        )
        labels = await clf.classify(["好听", "剧透"], settings, "sk-test", use_canary=False)
        assert labels == ["safe", "spoiler"]
        assert attempts["n"] == 2


@pytest.mark.asyncio
async def test_401_raises_classifier_error_immediately():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="unauthorized")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="openai_compatible",
            base_url="https://api.example.com/v1",
            model="fast-model",
        )
        with pytest.raises(ClassifierError, match="401"):
            await clf.classify(["好听"], settings, "bad-key", use_canary=False)


@pytest.mark.asyncio
async def test_429_exhausted_raises_rate_limit_error():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "0.01"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        clf = HttpClassifier(client=client)
        settings = Settings(
            provider="openai_compatible",
            base_url="https://api.example.com/v1",
            model="fast-model",
        )
        with pytest.raises(RateLimitError):
            await clf.classify(["好听"], settings, "sk-test", use_canary=False)
