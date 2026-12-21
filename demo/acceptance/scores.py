"""Small public API for a grading workflow."""


def normalize_score(score):
    if score > 100:
        raise ValueError("Score above 100")
    return max(0, score)


def prepare(scores):
    if not scores:
        raise ValueError("Missing batch")
    return {"scores": [normalize_score(value) for value in scores]}


def summarize(scores):
    return {"count": len(scores), "mean": sum(scores) / len(scores)}
