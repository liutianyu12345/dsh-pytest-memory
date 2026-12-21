"""故意保留两个边界问题，供两个独立会话演练回归测试。"""


def normalize_score(score: int) -> int:
    """规范化实验评分。负数归零，0 至 100 保持原值，超过 100 抛出 ValueError。

    >>> normalize_score(85)
    85
    """
    return score
