"""Isolated AST worker. Read JSON from stdin. Never import or execute the project."""
import ast
import doctest
import json
import keyword
import operator
import re
import sys

MAX_CASES = 16
NAMES = (ast.FunctionDef, ast.AsyncFunctionDef)
EXCEPTIONS = {"ValueError", "TypeError", "KeyError", "IndexError", "ZeroDivisionError",
              "OverflowError", "RuntimeError", "AssertionError", "FileNotFoundError"}


def literal(node):
    """Produce only literal Python text, even for untrusted docstrings."""
    value = ast.literal_eval(node)
    text = repr(value)
    if len(text) > 160 or any(isinstance(n, ast.Name) for n in ast.walk(ast.parse(text, mode="eval"))):
        raise ValueError("Unsupported literal")
    return text


def historical(value):
    if not re.fullmatch(r"-?(?:0|[1-9]\d{0,8})(?:\.\d{1,8})?|True|False|None", value):
        raise ValueError("Invalid evidence")
    return literal(ast.parse(value, mode="eval").body)


def accepts(fn, count):
    positional = len(fn.args.posonlyargs + fn.args.args)
    return (positional - len(fn.args.defaults) <= count <= positional
            and all(x is not None for x in fn.args.kw_defaults))


def documented(fn):
    try:
        examples = doctest.DocTestParser().get_examples(ast.get_docstring(fn) or "")[:8]
    except ValueError:
        return
    for sample in examples:
        try:
            call = ast.parse(sample.source, mode="eval").body
            if (not isinstance(call, ast.Call) or not isinstance(call.func, ast.Name)
                    or call.func.id != fn.name or call.keywords or not accepts(fn, len(call.args))):
                continue
            args = [literal(x) for x in call.args]
            expected = literal(ast.parse(sample.want.strip(), mode="eval").body)
            yield args, expected
        except (ValueError, SyntaxError, TypeError, RecursionError):
            continue


def boundary(condition, arg):
    """One input satisfying a simple guard. Unsupported conditions defer to the model."""
    if isinstance(condition, ast.UnaryOp) and isinstance(condition.op, ast.Not):
        if isinstance(condition.operand, ast.Name) and condition.operand.id == arg.arg:
            annotation = ast.unparse(arg.annotation) if arg.annotation else ""
            return {"str": "''", "list": "[]", "dict": "{}", "int": "0",
                    "float": "0.0", "bool": "False"}.get(annotation.split("[")[0])
        return None
    if not (isinstance(condition, ast.Compare) and len(condition.ops) == 1
            and isinstance(condition.left, ast.Name) and condition.left.id == arg.arg):
        return None
    op, rhs = condition.ops[0], condition.comparators[0]
    try:
        operand = ast.literal_eval(rhs)
        if isinstance(op, ast.Is) and operand is None:
            return "None"
        if isinstance(op, ast.Eq):
            return literal(rhs)
        if type(operand) in (int, float) and abs(operand) < 1e10:
            step = {ast.Lt: -1, ast.LtE: 0, ast.Gt: 1, ast.GtE: 0}.get(type(op))
            if step is not None:
                return repr(operand + step)
    except (ValueError, TypeError):
        pass
    return None


def guards(fn):
    args = fn.args.posonlyargs + fn.args.args
    if not args or not accepts(fn, 1):
        return
    body = fn.body[1:] if ast.get_docstring(fn) is not None else fn.body
    for stmt in body:
        if not isinstance(stmt, ast.If) or len(stmt.body) != 1:
            break
        action = stmt.body[0]
        arg = boundary(stmt.test, args[0])
        if arg is None:
            break
        if isinstance(action, ast.Raise):
            exc = action.exc.func if isinstance(action.exc, ast.Call) else action.exc
            if isinstance(exc, ast.Name) and exc.id in EXCEPTIONS:
                yield [arg], None, exc.id
        elif isinstance(action, ast.Return):
            try:
                yield [arg], literal(action.value) if action.value else "None", None
            except (ValueError, TypeError):
                pass
        else:
            break
        if stmt.orelse:
            break


COMPARE = {ast.Lt: operator.lt, ast.LtE: operator.le, ast.Gt: operator.gt,
           ast.GtE: operator.ge, ast.Eq: operator.eq, ast.NotEq: operator.ne}


def numeric_guard(stmt, name):
    if not isinstance(stmt, ast.If):
        return None
    test = stmt.test
    if not (isinstance(test, ast.Compare) and len(test.ops) == 1 and type(test.ops[0]) in COMPARE
            and isinstance(test.left, ast.Name) and test.left.id == name):
        return None
    try:
        k = ast.literal_eval(test.comparators[0])
        if type(k) in (int, float) and abs(k) < 10**9:
            return COMPARE[type(test.ops[0])], k
    except (ValueError, TypeError):
        pass
    return None


def measured_cases(fn, probe):
    """Resolve literal outcomes in simple guard chains without running user code."""
    params = fn.args.posonlyargs + fn.args.args
    if not params or not accepts(fn, 1):
        return
    name = params[0].arg
    body = fn.body[1:] if ast.get_docstring(fn) is not None else fn.body
    marked = next((n for n in body if n.lineno == probe["line"]), None)
    guard = numeric_guard(marked, name)
    if not guard:
        return
    k = guard[1]
    for value in ([k] if probe["origin"] == "mutation" else [k, k - 1, k + 1]):
        for node in body:
            if isinstance(node, ast.If):
                check = numeric_guard(node, name)
                if not check or len(node.body) != 1 or len(node.orelse) > 1:
                    break
                if check[0](value, check[1]):
                    node = node.body[0]
                elif node.orelse:
                    node = node.orelse[0]
                else:
                    continue
            if isinstance(node, ast.Return):
                try:
                    result = node.value
                    if isinstance(result, ast.Name) and result.id == name:
                        expected = repr(value)
                    else:
                        expected = literal(result) if result else "None"
                    yield [repr(value)], expected, None
                except (ValueError, TypeError):
                    pass
            elif isinstance(node, ast.Raise):
                exc = node.exc.func if isinstance(node.exc, ast.Call) else node.exc
                if isinstance(exc, ast.Name) and exc.id in EXCEPTIONS:
                    yield [repr(value)], None, exc.id
            break


def analyze(request):
    tree = ast.parse(request["source"])
    functions = [n for n in tree.body if isinstance(n, NAMES)]
    symbol = request.get("symbol")
    focus = request.get("lines")
    if symbol:
        functions = [fn for fn in functions if fn.name == symbol]
    elif focus:
        touched = [fn for fn in functions if fn.lineno <= focus[1] and fn.end_lineno >= focus[0]]
        functions = touched or functions
    functions = functions[:20]
    cases, warnings, seen = [], [], {}
    module = request["module"]
    if not all(p.isidentifier() and not keyword.iskeyword(p) for p in module.split(".")):
        return {"functions": [], "cases": [], "code": "", "warnings": ["请按项目实际包结构确定导入路径。"]}

    def add(fn, args, expected, raises, origin, ref=""):
        key = fn.name, tuple(args)
        oracle = expected, raises
        if key in seen:
            if seen[key] != oracle:
                warnings.append(f"{fn.name}({', '.join(args)}) 预期冲突，核对需求后再写入。")
                cases[:] = [c for c in cases if (c["fn"], tuple(c["args"])) != key]
            return
        if len(cases) >= MAX_CASES:
            return
        seen[key] = oracle
        cases.append(dict(fn=fn.name, args=args, expected=expected, raises=raises, origin=origin, ref=ref))

    eligible = [fn for fn in functions if isinstance(fn, ast.FunctionDef)
                and not fn.decorator_list and not fn.name.startswith("_")
                and not any(isinstance(n, (ast.Yield, ast.YieldFrom)) for n in ast.walk(fn))]
    for row in request["history"]:
        sample = row.get("example")
        if not sample:
            continue
        for fn in eligible:
            if fn.name != sample["fn"] or not accepts(fn, len(sample["args"])):
                continue
            try:
                add(fn, [historical(a) for a in sample["args"]],
                    historical(sample["expected"]), None, "history", row["id"])
            except (ValueError, TypeError):
                continue
    for fn in eligible:
        for args, expected in documented(fn):
            add(fn, args, expected, None, "doc")
    for probe in request.get("probes", []):
        for fn in eligible:
            if fn.lineno <= probe["line"] <= fn.end_lineno:
                for args, expected, raises in measured_cases(fn, probe):
                    add(fn, args, expected, raises, probe["origin"], "L" + str(probe["line"]))
    for fn in eligible:
        for args, expected, raises in guards(fn):
            add(fn, args, expected, raises, "guard")

    code = []
    if cases:
        if any(c["raises"] for c in cases):
            code.append("import pytest\n")
        code.append(f"import {module} as subject")
        for i, case in enumerate(cases, 1):
            fn, origin = case["fn"], case["origin"]
            call = f"subject.{fn}({', '.join(case['args'])})"
            code.extend(["", "", f"def test_{fn}_{origin}_{i}():"])
            if case["raises"]:
                code += [f"    with pytest.raises({case['raises']}):", f"        {call}"]
            else:
                op = "is" if case["expected"] in ("True", "False", "None") else "=="
                code.append(f"    assert {call} {op} {case['expected']}")
    source = "\n".join(code) + "\n" if code else ""
    if source:
        ast.parse(source)
    # Parameter names, not default values, go into the model-facing overview.
    def signature(fn, prefix=""):
        args = fn.args
        names = [a.arg for a in args.posonlyargs + args.args]
        if args.vararg:
            names.append("*" + args.vararg.arg)
        elif args.kwonlyargs:
            names.append("*")
        names.extend(a.arg for a in args.kwonlyargs)
        if args.kwarg:
            names.append("**" + args.kwarg.arg)
        kind = "async " if isinstance(fn, ast.AsyncFunctionDef) else ""
        return f"L{fn.lineno} {kind}{prefix}{fn.name}({', '.join(names)})"[:180]

    signatures = [signature(fn) for fn in functions]
    for cls in tree.body:
        if isinstance(cls, ast.ClassDef):
            signatures.extend(signature(m, cls.name + ".") for m in cls.body
                              if isinstance(m, NAMES) and (not symbol or m.name == symbol))
    return {"functions": [fn.name for fn in functions], "cases": cases, "signatures": signatures[:24],
            "code": source, "warnings": warnings[:8]}


if __name__ == "__main__":
    try:
        result = analyze(json.load(sys.stdin))
    except SyntaxError as error:
        result = {"functions": [], "cases": [], "code": "",
                  "warnings": [f"源码第 {error.lineno} 行解析失败，请核实 Python 版本和语法。"]}
    print(json.dumps(result))
