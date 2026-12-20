from guard.fastpath import is_trivially_safe, normalize_text


def test_normalize_collapses_repeats_and_width():
    assert normalize_text("  哈哈哈哈哈！！！ ") == "哈哈!!"
    assert normalize_text("２３３３３３") == "233"
    assert normalize_text("AWSL") == "awsl"


def test_fastpath_accepts_unambiguous_safe_danmaku():
    safe_samples = [
        "哈哈哈哈哈哈",
        "2333333",
        "66666",
        "草",
        "awsl",
        "OP好听！",
        "感谢字幕组",
        "完结撒花~",
        "？？？",
        "QAQ",
    ]
    for sample in safe_samples:
        assert is_trivially_safe(sample), f"Expected safe: {sample}"


def test_fastpath_never_passes_spoilers_or_hype():
    risky_samples = [
        "前方高能",
        "刀子来了",
        "男主最后死了",
        "珍惜现在的他吧",
        "其实反派是他哥",
        "名场面要来了",
        "后面好虐",
        "这个角色下一集领便当",
        "原作党路过",
        "",
        "   ",
    ]
    for sample in risky_samples:
        assert not is_trivially_safe(sample), f"Must NOT fastpath: {sample}"
