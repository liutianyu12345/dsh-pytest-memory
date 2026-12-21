"""Local defensive lint rules. Parse source only and never return literal values."""
import ast
import io
import json
import re
import sys
import tokenize


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        return base + "." + node.attr if base else node.attr
    return ""


def empty(body):
    return all(isinstance(n, ast.Pass) or
               (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and
                (n.value.value is Ellipsis or isinstance(n.value.value, str))) for n in body)


def constant(node):
    if isinstance(node, ast.Constant):
        return True
    if isinstance(node, (ast.List, ast.Tuple, ast.Dict)):
        return all(constant(v) for v in ast.iter_child_nodes(node) if not isinstance(v, ast.expr_context))
    return False


def inspect_source(entry, emit):
    source = entry["source"]
    tree = ast.parse(source)
    aliases = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for name in n.names:
                aliases[name.asname or name.name.split(".")[0]] = name.name if name.asname else name.name.split(".")[0]
        elif isinstance(n, ast.ImportFrom) and n.module:
            for name in n.names:
                aliases[name.asname or name.name] = n.module + "." + name.name

    def resolve(node):
        head, sep, tail = dotted(node).partition(".")
        return aliases.get(head, head) + sep + tail

    def add(node, rule, message, group="quality", severity="review"):
        emit(entry["file"], node.lineno, group, severity, rule, message)

    if entry["implementation"]:
        for token in tokenize.generate_tokens(io.StringIO(source).readline):
            if token.type == tokenize.COMMENT and re.search(r"\b(TODO|FIXME|HACK|XXX)\b|待实现|待补充", token.string, re.I):
                emit(entry["file"], token.start[0], "quality", "review", "TODO", "标记了待实现或待修复的逻辑。")

    for n in ast.walk(tree):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if any(resolve(d).endswith("abstractmethod") for d in n.decorator_list):
                continue
            body = n.body[1:] if ast.get_docstring(n) is not None else n.body
            if empty(body):
                add(n, "EMPTY", "函数体只有占位符，请核实实现。")
            elif entry["implementation"] and len(body) == 1 and isinstance(body[0], ast.Return):
                value = body[0].value
                params = n.args.posonlyargs + n.args.args + n.args.kwonlyargs
                if any(a.arg not in ("self", "cls") for a in params) and (value is None or constant(value)):
                    add(n, "FIXED", "带参数的函数始终返回固定结果，请确认业务依据。")
        elif isinstance(n, ast.Assert) and isinstance(n.test, ast.Constant) and n.test.value:
            add(n, "VACUOUS", "断言恒为真，不能验证实际行为。")
        elif isinstance(n, ast.ExceptHandler) and entry["implementation"]:
            broad = n.type is None or dotted(n.type) in ("BaseException", "Exception")
            if empty(n.body) or (broad and all(isinstance(s, (ast.Continue, ast.Return)) for s in n.body)):
                add(n, "SWALLOW", "异常被静默忽略或直接返回，请确认异常分支。")
        elif isinstance(n, ast.Raise) and entry["implementation"]:
            exc = n.exc.func if isinstance(n.exc, ast.Call) else n.exc
            if resolve(exc).split(".")[-1] == "NotImplementedError":
                add(n, "STUB", "该路径抛出 NotImplementedError，请检查功能是否完成。")
        elif isinstance(n, ast.Return) and entry["implementation"]:
            target = n.value.func if isinstance(n.value, ast.Call) else n.value
            if re.search(r"(^|[._])(mock|fake|dummy|stub)(_|$)", resolve(target), re.I):
                add(n, "MOCK", "返回值可能来自模拟实现，请确认交付环境的数据来源。")

        if isinstance(n, (ast.Assign, ast.AnnAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            if (isinstance(n.value, ast.Constant) and isinstance(n.value.value, str) and n.value.value.strip()
                    and any(re.search(r"(^|[._])(password|passwd|secret|api_?key|access_token|private_key)$",
                                      dotted(t), re.I) for t in targets)):
                add(n, "CREDENTIAL", "疑似硬编码凭据，请核实并改用环境或凭据服务。", "security")
        if not isinstance(n, ast.Call):
            continue
        name = resolve(n.func)
        named = {kw.arg: kw.value for kw in n.keywords}
        if name in ("eval", "exec", "builtins.eval", "builtins.exec"):
            add(n, "DYNAMIC_CODE", "动态执行代码，请检查数据来源和替代实现。", "security")
        if name in ("pickle.load", "pickle.loads", "dill.load", "dill.loads", "yaml.unsafe_load"):
            add(n, "DESERIALIZE", "反序列化调用需要核实输入来源。", "security")
        if name == "yaml.load" and resolve(named.get("Loader")).split(".")[-1] not in ("SafeLoader", "CSafeLoader"):
            add(n, "YAML", "未识别到安全的 YAML 加载器。", "security")
        if name in ("os.system", "os.popen") or (name.startswith("subprocess.") and
                isinstance(named.get("shell"), ast.Constant) and named["shell"].value is True):
            add(n, "SHELL", "命令经过 shell 解释，请检查参数来源。", "security")
        if name.startswith(("requests.", "httpx.")) and isinstance(named.get("verify"), ast.Constant) and named["verify"].value is False:
            add(n, "TLS", "显式禁用了 TLS 证书校验。", "security", "failed")
        if name.split(".")[-1] in ("execute", "executemany") and n.args and isinstance(n.args[0], (ast.JoinedStr, ast.BinOp)):
            add(n, "SQL", "SQL 使用动态拼接，请核实是否应改用参数绑定。", "security")


def main(files):
    findings = []
    counts = {"quality": 0, "security": 0, "scope": 0}
    failed = 0

    def emit(file, line, group, status, rule, message):
        nonlocal failed
        counts[group] += 1
        failed += int(status == "failed")
        if len(findings) < 160:
            findings.append(dict(file=file, line=line, group=group, status=status, rule=rule, message=message))

    scanned = 0
    for entry in files:
        try:
            inspect_source(entry, emit)
            scanned += 1
        except SyntaxError as error:
            emit(entry["file"], error.lineno or 1, "scope", "failed", "SYNTAX", "Python 语法解析失败，请核对目标版本和语法。")
        except (ValueError, TypeError, RecursionError, tokenize.TokenError):
            emit(entry["file"], 1, "scope", "review", "PARSE", "无法完整分析该文件。")
    return dict(findings=findings, counts=counts, failed=failed, scanned=scanned)


if __name__ == "__main__":
    print(json.dumps(main(json.load(sys.stdin))))
