from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

PROMPT_VERSION = "sparse-v2"
ProviderKind = Literal["openai_compatible", "gemini"]

PRESETS_PATH = Path(__file__).with_name("presets.json")


def load_presets() -> list[dict]:
    return json.loads(PRESETS_PATH.read_text(encoding="utf-8"))


def is_local_url(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    return host in {"127.0.0.1", "localhost", "::1"}


def mask_api_key(key: str) -> str:
    clean = key.strip()
    if not clean:
        return ""
    if len(clean) <= 8:
        return "*" * len(clean)
    return f"{clean[:4]}••••{clean[-4:]}"


@dataclass(frozen=True)
class Settings:
    provider: ProviderKind = "openai_compatible"
    preset_id: str = "zhipu-free"
    base_url: str = "https://open.bigmodel.cn/api/paas/v4"
    model: str = "glm-4-flash"
    batch_size: int = 180
    first_batch_size: int = 64
    concurrency: int = 4
    timeout_seconds: int = 45
    proxy_wait_seconds: int = 8
    strict: bool = True
    hide_hype: bool = True
    fastpath_enabled: bool = True
    cache_hours: int = 6
    cache_days: int = 30

    @property
    def profile(self) -> str:
        policy = [
            PROMPT_VERSION,
            self.provider,
            self.base_url.rstrip("/"),
            self.model,
            self.strict,
            self.hide_hype,
            self.fastpath_enabled,
        ]
        return hashlib.sha256(json.dumps(policy, ensure_ascii=False).encode()).hexdigest()

    def requires_api_key(self) -> bool:
        if self.provider == "gemini":
            return True
        return not is_local_url(self.base_url)

    def is_ready(self, api_key: str) -> bool:
        return (not self.requires_api_key()) or bool(api_key.strip())

    def validate(self) -> None:
        if self.provider not in {"openai_compatible", "gemini"}:
            raise ValueError("不支持的 AI 接口类型。")
        parsed = urlsplit(self.base_url.strip())
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("请输入有效的 API Base URL（http:// 或 https://）。")
        if parsed.scheme == "http" and not is_local_url(self.base_url):
            raise ValueError("远程 API 必须使用 https://，仅本机地址允许 http://。")
        if not self.model.strip() or len(self.model) > 120:
            raise ValueError("请输入有效的模型名称。")
        if not 20 <= self.batch_size <= 1000:
            raise ValueError("单批弹幕数量需要在 20–1000 之间。")
        if not 10 <= self.first_batch_size <= 200:
            raise ValueError("首包弹幕数量需要在 10–200 之间。")
        if not 1 <= self.concurrency <= 12:
            raise ValueError("并发请求数需要在 1–12 之间。")
        if not 10 <= self.timeout_seconds <= 300:
            raise ValueError("单批超时时间需要在 10–300 秒之间。")
        if not 0 <= self.proxy_wait_seconds <= 30:
            raise ValueError("代理同步等待需要在 0–30 秒之间。")
        if not 1 <= self.cache_hours <= 168:
            raise ValueError("弹幕源刷新间隔需要在 1–168 小时之间。")
        if not 1 <= self.cache_days <= 365:
            raise ValueError("缓存保留天数需要在 1–365 天之间。")

    @classmethod
    def load(cls, path: Path) -> Settings:
        if not path.exists():
            return cls()
        raw = json.loads(path.read_text(encoding="utf-8"))
        allowed = {k: v for k, v in raw.items() if k in cls.__dataclass_fields__}
        settings = cls(**allowed)
        settings.validate()
        return settings

    def save(self, path: Path) -> None:
        self.validate()
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(asdict(self), ensure_ascii=False, indent=2), encoding="utf-8"
        )
        temporary.replace(path)


class SecretStore:
    """Stores API keys separately from settings.json so keys never leak into exports or git."""

    def __init__(self, path: Path):
        self.path = path
        self._keys: dict[str, str] = {}
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            self._keys = {}
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                self._keys = {str(k): str(v) for k, v in data.items() if isinstance(v, str)}
        except (OSError, ValueError):
            self._keys = {}

    def _slot(self, settings: Settings) -> str:
        return settings.preset_id or f"{settings.provider}:{settings.base_url.rstrip('/')}"

    def get(self, settings: Settings) -> str:
        slot = self._slot(settings)
        saved = self._keys.get(slot, "").strip()
        if saved:
            return saved
        return os.environ.get("DANMAKU_GUARD_API_KEY", "").strip()

    def set(self, settings: Settings, api_key: str) -> None:
        slot = self._slot(settings)
        clean = api_key.strip()
        if clean:
            self._keys[slot] = clean
        else:
            self._keys.pop(slot, None)
        self._save()

    def clear(self, settings: Settings) -> None:
        slot = self._slot(settings)
        if slot in self._keys:
            self._keys.pop(slot, None)
            self._save()

    def has_key(self, settings: Settings) -> bool:
        return bool(self.get(settings))

    def masked(self, settings: Settings) -> str:
        return mask_api_key(self.get(settings))

    def configured_slots(self) -> list[str]:
        return sorted(k for k, v in self._keys.items() if v.strip())

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(self._keys, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temporary.replace(self.path)
