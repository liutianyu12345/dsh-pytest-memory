"""One explicit acceptance job per interpreter. Return no application data."""
import asyncio
import contextlib
from copy import deepcopy
import importlib
import inspect
import io
import json
import math
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit
from wsgiref.util import setup_testing_defaults

ROOT = Path.cwd().resolve()
SRC = (ROOT / "src").resolve()
SEARCH = [ROOT]
if SRC.is_dir() and ROOT in SRC.parents:
    SEARCH.append(SRC)
sys.path[:0] = [str(directory) for directory in SEARCH]


class CheckError(Exception):
    """Only fixed diagnostics from this module are used in the report."""


def endpoint(target, wsgi=False):
    name, attr = target.split(":")
    candidates = []
    for directory in SEARCH:
        path = directory.joinpath(*name.split("."))
        for file in (path.with_suffix(".py"), path / "__init__.py"):
            if file.is_file() and ROOT in file.resolve().parents:
                candidates.append(file.resolve())
    if len(candidates) != 1:
        raise CheckError("项目内无法唯一定位该模块")
    try:
        module = importlib.import_module(name)
        function = vars(module).get(attr)
    except Exception as error:
        raise CheckError("导入失败 · " + type(error).__name__) from None
    if not getattr(module, "__file__", None) or Path(module.__file__).resolve() != candidates[0]:
        raise CheckError("导入的模块与指定项目文件不一致")
    if not callable(function):
        raise CheckError("入口不存在或不可调用")
    if not wsgi and (not inspect.isfunction(function) or function.__module__ != name):
        raise CheckError("请指定本地模块定义的公开 Python 函数")
    return function


def resolve(value, context):
    if isinstance(value, list):
        return [resolve(v, context) for v in value]
    if isinstance(value, dict):
        if set(value) == {"$ref"}:
            result = context
            for key in value["$ref"].split("."):
                if isinstance(result, dict) and key in result:
                    result = result[key]
                elif isinstance(result, list) and key.isdigit() and int(key) < len(result):
                    result = result[int(key)]
                else:
                    raise CheckError("前序步骤缺少引用的结果字段")
            return deepcopy(result)
        return {k: resolve(v, context) for k, v in value.items()}
    return value


def equal(actual, expected):
    # JSON has one numeric type. Python booleans must not compare equal to 1/0.
    if type(expected) in (int, float):
        return type(actual) in (int, float) and actual == expected
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(equal(actual[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(equal(a, e) for a, e in zip(actual, expected))
    return actual == expected


def request(app, step, context):
    """Exercise an actual local WSGI application without opening a network port."""
    env = {}
    setup_testing_defaults(env)
    address = urlsplit(step["path"])
    body = b""
    if "json" in step:
        body = json.dumps(resolve(step["json"], context)).encode("utf-8")
        env["CONTENT_TYPE"] = "application/json"
    env.update(REQUEST_METHOD=step["method"], PATH_INFO=address.path, QUERY_STRING=address.query,
               CONTENT_LENGTH=str(len(body)))
    env["wsgi.input"] = io.BytesIO(body)
    response = bytearray()
    status = None

    def write(chunk):
        if len(response) + len(chunk) > 1024 * 1024:
            raise CheckError("响应超过 1 MiB")
        response.extend(chunk)

    def start_response(code, headers, exc_info=None):
        nonlocal status
        status = int(code.split()[0])
        return write

    stream = app(env, start_response)
    try:
        for chunk in stream:
            write(chunk)
    finally:
        if hasattr(stream, "close"):
            stream.close()
    if status != step["status"]:
        raise CheckError("HTTP 状态不符 · 实际 " + str(status))
    if not response:
        return None
    try:
        return json.loads(response)
    except (ValueError, UnicodeError):
        raise CheckError("响应不是有效 JSON") from None


def execute(step, context, function):
    if "wsgi" in step:
        actual = request(function, step, context)
        duration = None
    else:
        args = resolve(step.get("args", []), context)
        kwargs = resolve(step.get("kwargs", {}), context)
        # Bind separately so a bad manifest cannot satisfy an expected TypeError.
        try:
            inspect.signature(function).bind(*args, **kwargs)
        except (ValueError, TypeError):
            raise CheckError("参数与函数签名不匹配") from None
        start = time.perf_counter_ns()
        try:
            actual = function(*args, **kwargs)
            if inspect.iscoroutine(actual):
                actual = asyncio.run(actual)
        except Exception as error:
            if "raises" in step and type(error).__name__ == step["raises"]:
                return None
            raise CheckError("抛出非预期异常 · " + type(error).__name__) from None
        duration = (time.perf_counter_ns() - start) / 1_000_000
        if "raises" in step:
            raise CheckError("未抛出预期异常 " + step["raises"])
    if "equals" in step and not equal(actual, resolve(step["equals"], context)):
        raise CheckError("返回值或类型与需求不符")
    if "save" in step:
        context[step["save"]] = actual
    return duration


def run(job):
    context = {}
    results = []
    for step in job["steps"]:
        if results and results[-1]["status"] != "passed":
            results.append(dict(status="review", message="前序步骤失败，未执行"))
            continue
        try:
            function = endpoint(step.get("call") or step["wsgi"], "wsgi" in step)
            execute(step, context, function)
            result = dict(status="passed", message="符合预期")
            if "maxMs" in step:
                timings = sorted(execute(step, {}, function) for _ in range(20))
                p95 = timings[math.ceil(len(timings) * 0.95) - 1]
                result.update(p95Ms=p95, samples=len(timings))
                if p95 > step["maxMs"]:
                    result.update(status="failed", message="超过耗时预算")
            results.append(result)
        except CheckError as error:
            results.append(dict(status="failed", message=str(error)))
        except Exception as error:
            results.append(dict(status="failed", message="执行失败 · " + type(error).__name__))
    return results


if __name__ == "__main__":
    task = json.load(sys.stdin)
    with open(os.devnull, "w", encoding="utf-8") as sink:
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            output = run(task)
    print("PYMEM_JSON:" + json.dumps(output))
