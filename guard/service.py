from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

from guard.classifier import (
    BatchOutputError,
    BatchTimeoutError,
    ClassifierError,
    HttpClassifier,
)
from guard.config import SecretStore, Settings
from guard.fastpath import is_trivially_safe, normalize_text
from guard.store import Store

MAX_BATCH_INPUT_CHARACTERS = 40000


def _comment_timestamp(comment: dict) -> float:
    at = comment.get("at")
    if isinstance(at, (int, float)):
        return float(at)
    p = comment.get("p")
    if isinstance(p, str):
        head = p.split(",", 1)[0]
        try:
            return float(head) * 1000.0
        except ValueError:
            pass
    return 0.0


def slice_batches(texts: list[str], first_limit: int, batch_limit: int) -> list[list[str]]:
    batches: list[list[str]] = []
    index = 0
    total = len(texts)
    while index < total:
        limit = first_limit if not batches else batch_limit
        batch: list[str] = []
        characters = 0
        for text in texts[index : index + limit]:
            size = len(text) + 16
            if batch and characters + size > MAX_BATCH_INPUT_CHARACTERS:
                break
            batch.append(text)
            characters += size
        batches.append(batch)
        index += len(batch)
    return batches


def empty_payload(original: dict | None = None) -> dict:
    result = dict(original or {"errorCode": 0, "success": True})
    result["comments"] = []
    if "count" in result:
        result["count"] = 0
    return result


def validate_payload(payload: object) -> dict:
    if not isinstance(payload, dict) or not isinstance(payload.get("comments"), list):
        raise ValueError("弹幕响应格式不符合预期。")
    for comment in payload["comments"]:
        if not isinstance(comment, dict) or not isinstance(comment.get("m"), str):
            raise ValueError("弹幕文本字段不符合预期。")
    return payload


class GuardService:
    def __init__(self, data_dir: Path, classifier: HttpClassifier | None = None):
        self.data_dir = data_dir
        self.settings_path = data_dir / "settings.json"
        self.secrets = SecretStore(data_dir / "secrets.json")
        self.settings = Settings.load(self.settings_path)
        self.store = Store(data_dir / "cache.sqlite3")
        self.needs_compaction = False
        self.cleanup_cache()
        self.store.reconfigure(self.settings.profile)
        self.classifier = classifier or HttpClassifier()
        self.wake = asyncio.Event()
        self.shutdown = asyncio.Event()
        self._job_events: dict[str, asyncio.Event] = {}
        self.proxy_requests = 0
        self.cache_hits = 0
        self.last_request: float | None = None
        self.last_browser_connect: float | None = None
        self.last_mpv_connect: float | None = None
        self.last_proxy_error: str | None = None
        self.last_proxy_diagnostic: dict | None = None

    @property
    def api_key(self) -> str:
        return self.secrets.get(self.settings)

    @property
    def is_ready(self) -> bool:
        return self.settings.is_ready(self.api_key)

    def configure(
        self,
        settings: Settings,
        *,
        api_key: str | None = None,
        clear_api_key: bool = False,
    ) -> None:
        settings.save(self.settings_path)
        if clear_api_key:
            self.secrets.clear(settings)
        elif api_key is not None and api_key.strip():
            self.secrets.set(settings, api_key)
        self.settings = settings
        self.cleanup_cache()
        self.store.reconfigure(settings.profile)
        self.wake.set()

    def cleanup_cache(self) -> dict[str, int]:
        removed = self.store.prune(self.settings.cache_days)
        self.needs_compaction |= any(removed.values())
        return removed

    async def run_maintenance(self) -> None:
        while True:
            self.cleanup_cache()
            if self.needs_compaction and self.store.compact_if_idle():
                self.needs_compaction = False
            await asyncio.sleep(60)

    def submit(self, source: str, episode: str, payload: object) -> dict:
        payload = validate_payload(payload)
        job = self.store.submit(source, episode, payload, self.settings.profile)
        self._job_events.setdefault(job["id"], asyncio.Event())
        self.wake.set()
        return job

    def _notify_job(self, job_id: str) -> None:
        event = self._job_events.pop(job_id, None)
        if event:
            event.set()

    async def wait_for_job(self, job_id: str, timeout_seconds: float) -> dict | None:
        job = self.store.get(job_id)
        if not job or job["state"] in {"ready", "failed"} or timeout_seconds <= 0:
            return job
        event = self._job_events.setdefault(job_id, asyncio.Event())
        try:
            await asyncio.wait_for(event.wait(), timeout=timeout_seconds)
        except TimeoutError:
            pass
        return self.store.get(job_id)

    def response_for(self, job: dict) -> dict:
        if job["state"] == "ready" and job["profile"] == self.settings.profile:
            return json.loads(job["result"])
        return empty_payload(json.loads(job["original"]))

    async def run_worker(self) -> None:
        while True:
            self.wake.clear()
            job = self.store.next_job() if self.is_ready else None
            if job:
                await self.process(job)
                continue
            try:
                await asyncio.wait_for(self.wake.wait(), timeout=2)
            except TimeoutError:
                pass

    async def process(self, job: dict) -> None:
        started = time.perf_counter()
        settings = self.settings
        profile = settings.profile
        api_key = self.api_key
        if job["profile"] != profile:
            self._notify_job(job["id"])
            return

        original = json.loads(job["original"])
        comments = original["comments"]
        # Sort chronologically for first-chunk priority without mutating the output order.
        ordered_comments = sorted(comments, key=_comment_timestamp)

        # Deduplicate by normalized text, preserving chronological first occurrence.
        norm_to_rep: dict[str, str] = {}
        for comment in ordered_comments:
            raw_text = comment["m"]
            norm = normalize_text(raw_text)
            if norm not in norm_to_rep:
                norm_to_rep[norm] = raw_text

        reps = list(norm_to_rep.values())
        cached = self.store.decisions(profile, reps)
        labels_by_norm: dict[str, str] = {
            normalize_text(text): label for text, label in cached.items()
        }

        # Step 1: Conservative local zero-AI fast-path.
        fastpath_norms: set[str] = set()
        if settings.fastpath_enabled:
            fastpath_texts: list[str] = []
            for norm, rep in norm_to_rep.items():
                if norm not in labels_by_norm and is_trivially_safe(rep):
                    labels_by_norm[norm] = "safe"
                    fastpath_norms.add(norm)
                    fastpath_texts.append(rep)
            if fastpath_texts:
                self.store.save_decisions(
                    profile, fastpath_texts, ["safe"] * len(fastpath_texts)
                )

        fastpath_hits = sum(
            1
            for comment in comments
            if settings.fastpath_enabled and is_trivially_safe(comment["m"])
        )

        def count_done() -> int:
            return sum(normalize_text(c["m"]) in labels_by_norm for c in comments)

        if fastpath_hits or cached:
            self.store.progress(job["id"], profile, count_done(), fastpath_hits)

        pending = [rep for norm, rep in norm_to_rep.items() if norm not in labels_by_norm]
        semaphore = asyncio.Semaphore(settings.concurrency)

        async def classify_batch(batch: list[str]) -> bool:
            if self.settings.profile != profile:
                return False
            normal = [text for text in batch if text.strip() and len(text) <= 2000]
            try:
                async with semaphore:
                    if self.settings.profile != profile:
                        return False
                    batch_labels = (
                        await self.classifier.classify(normal, settings, api_key) if normal else []
                    )
                if len(batch_labels) != len(normal) or any(
                    label not in {"safe", "spoiler", "uncertain"} for label in batch_labels
                ):
                    raise BatchOutputError("AI 分类结果不完整，本批弹幕未放行。")
            except (BatchOutputError, BatchTimeoutError):
                if len(normal) <= 20:
                    raise
                midpoint = len(batch) // 2
                left_ok, right_ok = await asyncio.gather(
                    classify_batch(batch[:midpoint]),
                    classify_batch(batch[midpoint:]),
                )
                return left_ok and right_ok

            classified = dict(zip(normal, batch_labels, strict=True))
            for text in batch:
                classified.setdefault(text, "uncertain")
            self.store.save_decisions(profile, batch, [classified[text] for text in batch])
            for text in batch:
                labels_by_norm[normalize_text(text)] = classified[text]
            self.store.progress(job["id"], profile, count_done(), fastpath_hits)
            return self.settings.profile == profile

        try:
            if pending:
                batches = slice_batches(pending, settings.first_batch_size, settings.batch_size)
                # Launch all batches concurrently; Batch 0 is tiny so it finishes first in ~1-2s!
                results = await asyncio.gather(*(classify_batch(batch) for batch in batches))
                if not all(results) or self.settings.profile != profile:
                    self._notify_job(job["id"])
                    return

            if self.settings.profile != profile:
                self._notify_job(job["id"])
                return

            kept = [
                comment
                for comment in comments
                if labels_by_norm.get(normalize_text(comment["m"])) == "safe"
                or (
                    not settings.strict
                    and labels_by_norm.get(normalize_text(comment["m"])) == "uncertain"
                )
            ]
            result = dict(original)
            result["comments"] = kept
            if "count" in result:
                result["count"] = len(kept)
            duration_ms = max(1, int((time.perf_counter() - started) * 1000))
            self.store.finish(job["id"], profile, result, len(kept), fastpath_hits, duration_ms)
        except asyncio.CancelledError:
            raise
        except ClassifierError as error:
            self.store.fail(job["id"], profile, str(error))
        except Exception:
            self.store.fail(job["id"], profile, "后台处理失败；弹幕保持隐藏，可点击重试。")
        finally:
            self._notify_job(job["id"])
