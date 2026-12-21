import pytest

from scores import normalize_score


@pytest.mark.parametrize("score,expected", [(-731, 0), (0, 0), (80, 80), (100, 100)])
def test_score(score, expected):
    assert normalize_score(score) == expected


def test_invalid():
    with pytest.raises(ValueError):
        normalize_score(102)
