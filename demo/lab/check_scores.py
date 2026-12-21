"""在本目录执行 python -m pytest -v check_scores.py，首次运行预期失败。"""

from scores import normalize_score


def test_below_zero():
    assert normalize_score(-7) == 0
