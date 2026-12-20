"""Conservative local text normalization and zero-AI safe fast-path."""
from __future__ import annotations

import re
import unicodedata

# Collapse 3+ repeated characters (e.g. 哈哈哈哈哈 -> 哈哈, 233333 -> 233).
_REPEAT_RE = re.compile(r"(.)\1{2,}")
_SPACE_RE = re.compile(r"\s+")

# Pure punctuation, digits, laughter, and basic non-plot reactions that cannot carry spoilers.
_PURE_PUNCT_OR_LAUGH_RE = re.compile(
    r"^(?:[\s\W_0-9]|"
    r"[哈呵嘿嘻吼草笑嗷呜啊哇哦喔噢耶冲燃帅美萌棒赞绝顶牛强稳]|"
    r"(?:233+|666+|888+|999+|www+|hhh+|lol+|lmao|awsl|yyds|nb+|nice|cool|good|wow|cute|kawaii|qaq|tat|qwq|awa|tvt|uwu|orz|otz|xd+|gg+))+$",
    re.IGNORECASE,
)

# Short, unambiguous non-spoiler phrases (checked after normalization & stripping trailing punct).
_SAFE_EXACT_PHRASES = frozenset(
    {
        "哈哈",
        "呵呵",
        "嘿嘿",
        "笑死",
        "笑死了",
        "草",
        "大草",
        "生草",
        "好听",
        "好好听",
        "太好听了",
        "好帅",
        "好美",
        "好可爱",
        "太可爱了",
        "可爱",
        "打卡",
        "签到",
        "第一",
        "前排",
        "沙发",
        "冒泡",
        "路过",
        "来了",
        "来啦",
        "我来了",
        "终于来了",
        "更新了",
        "撒花",
        "完结撒花",
        "好耶",
        "耶",
        "燃起来了",
        "经费燃烧",
        "作画爆炸",
        "神仙作画",
        "神回",
        "神曲",
        "op好听",
        "ed好听",
        "片头好听",
        "片尾好听",
        "感谢字幕组",
        "字幕组辛苦了",
        "辛苦了",
        "辛苦",
        "空降成功",
        "精准空降",
        "欢迎回来",
        "梦回",
        "青春回来了",
        "爷青回",
        "泪目",
        "好温馨",
        "好甜",
        "太甜了",
        "磕到了",
        "awsl",
        "yyds",
        "66",
        "233",
        "ww",
        "hh",
        "好强",
        "太强了",
        "好帅啊",
        "帅呆了",
        "真好看",
        "好好看",
        "太好看了",
        "爱了",
        "爱了爱了",
        "老婆",
        "老公",
        "贴贴",
    }
)

_EDGE_PUNCT_RE = re.compile(r"^[\s~～!！?？。.,，、·\-_=+—…]+|[\s~～!！?？。.,，、·\-_=+—…]+$")


def normalize_text(text: str) -> str:
    """Normalize danmaku text for deduplication and caching."""
    normalized = unicodedata.normalize("NFKC", text)
    normalized = _SPACE_RE.sub(" ", normalized).strip().lower()
    normalized = _REPEAT_RE.sub(r"\1\1", normalized)
    return normalized


def is_trivially_safe(text: str) -> bool:
    """Return True only when a danmaku is unambiguously free of any plot spoiler or hype."""
    norm = normalize_text(text)
    if not norm:
        return False
    if len(norm) > 24:
        return False
    stripped = _EDGE_PUNCT_RE.sub("", norm)
    if not stripped:
        return True
    if stripped in _SAFE_EXACT_PHRASES:
        return True
    if _PURE_PUNCT_OR_LAUGH_RE.fullmatch(stripped):
        return True
    return False
