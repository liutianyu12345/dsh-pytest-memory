"""Read-only import graph for an incremental pytest plan. No project imports."""
import ast
import json
import os
import subprocess
import sys
from collections import defaultdict, deque
from pathlib import Path

SKIP = {"venv", "env", "__pycache__", "site-packages", "node_modules", "build", "dist", "vendor"}
CONFIG = {"pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "conftest.py", "requirements.txt"}


def is_test(file):
    name = Path(file).name
    return name.startswith(("test_", "check_")) or name.endswith("_test.py")


def module(file):
    parts = file[:-3].split("/")
    if parts[0] == "src":
        parts = parts[1:]
    if parts[-1:] == ["__init__"]:
        parts.pop()
    return ".".join(parts)


def imports(tree, file):
    pkg = module(file).split(".")
    if not file.endswith("/__init__.py"):
        pkg = pkg[:-1]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for name in node.names:
                yield name.name
        if isinstance(node, ast.ImportFrom):
            parts = pkg[:max(0, len(pkg) + 1 - node.level)] if node.level else []
            if node.module:
                parts.append(node.module)
            yield ".".join(parts)
            for name in node.names:
                yield ".".join(parts + [name.name])


def git_changes(root):
    def git(*args):
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        return subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(root), *args],
                              check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env=env, timeout=5).stdout
    try:
        git("rev-parse", "--show-toplevel")
        try:
            git("rev-parse", "--verify", "HEAD")
        except subprocess.CalledProcessError:
            tracked = git("ls-files", "--cached", "-z", "--", ".")
        else:
            tracked = git("diff", "--no-ext-diff", "--no-textconv", "--relative", "--no-renames",
                          "--name-only", "-z", "HEAD", "--", ".")
        new = git("ls-files", "--others", "--exclude-standard", "-z", "--", ".")
        return {f for f in (tracked + new).decode("utf-8", "replace").split("\0") if f}
    except (OSError, subprocess.SubprocessError):
        return None


def mutations(tree, source):
    """Only return the operator location, never project source."""
    swaps = {ast.GtE: (">=", ">"), ast.Gt: (">", ">="), ast.LtE: ("<=", "<"),
             ast.Lt: ("<", "<="), ast.Eq: ("==", "!="), ast.NotEq: ("!=", "=="),
             ast.Add: ("+", "-"), ast.Sub: ("-", "+"), ast.Mult: ("*", "+")}
    starts = [0]
    raw = source.encode("utf-8")
    for line in raw.splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    results = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            left, op, right = node.left, node.ops[0], node.comparators[0]
        elif isinstance(node, ast.BinOp):
            left, op, right = node.left, node.op, node.right
        else:
            continue
        if type(op) not in swaps or left.end_lineno != right.lineno:
            continue
        old, new = swaps[type(op)]
        begin = starts[left.end_lineno - 1] + left.end_col_offset
        end = starts[right.lineno - 1] + right.col_offset
        token = raw[begin:end]
        if token.strip() != old.encode():
            continue
        offset = begin + token.index(old.encode())
        limit = right.value if isinstance(right, ast.Constant) and type(right.value) in (int, float) else None
        results.append(dict(line=left.end_lineno, offset=offset, old=old, new=new,
                            boundary=limit if limit is not None and abs(limit) <= 10**9 else None))
    return sorted(results, key=lambda x: x["offset"])


def main(req):
    root = Path(req["root"]).resolve()
    files, unreadable, tests, sources = {}, [], set(), []
    truncated = False
    total = 0
    for folder, dirs, names in os.walk(root):
        def local(p):
            return not p.is_symlink() and (not hasattr(p, "is_junction") or not p.is_junction()) and root in p.resolve().parents
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in SKIP and local(Path(folder, d)))
        for name in sorted(names):
            p = Path(folder, name)
            if not name.endswith(".py") or not local(p) or not p.is_file():
                continue
            if len(files) >= 2000 or total > 24 * 1024 * 1024:
                truncated = True
                break
            file = p.relative_to(root).as_posix()
            files[file] = set()
            if is_test(file):
                tests.add(file)
            elif name not in CONFIG and not {"tests", "test"}.intersection(p.relative_to(root).parts):
                sources.append(file)
            try:
                if p.stat().st_size > 512 * 1024:
                    raise ValueError()
                data = p.read_bytes()
                total += len(data)
                tree = ast.parse(data)
                files[file] = set(imports(tree, file))
            except (ValueError, SyntaxError, OSError, RecursionError):
                unreadable.append(file)
        if truncated:
            break
    explicit = req.get("file")
    git = None if explicit else git_changes(root)
    changed = {explicit} if explicit else (git or set()) | set(req["edits"])
    changed = {f for f in changed if f.endswith(".py") or Path(f).name in CONFIG}
    if explicit and explicit not in files:
        raise ValueError("未找到指定的项目 Python 文件，或文件位于忽略的目录。")
    reverse = defaultdict(set)
    for file, names in files.items():
        for name in names:
            reverse[name].add(file)
    selected, seen, covered = {}, set(), set()
    queue = deque((f, [f]) for f in sorted(changed) if f in files) if len(changed) <= 100 else deque()
    while queue:
        file, chain = queue.popleft()
        if (file, chain[0]) in seen:
            continue
        seen.add((file, chain[0]))
        if file in tests:
            covered.add(chain[0])
            selected.setdefault(file, " → ".join(chain[-5:]))
            continue
        for user in sorted(reverse[module(file)]):
            queue.append((user, chain + [user]))
    for file in changed if len(changed) <= 100 else []:
        stem = Path(file).stem
        for test in sorted(tests):
            if Path(test).stem in {"test_" + stem, stem + "_test", "check_" + stem}:
                selected.setdefault(test, "与 " + file + " 同名")
                covered.add(file)
    for test in req.get("history", []):
        if test in tests:
            selected.setdefault(test, "关联旧失败")
    reason = ""
    if truncated:
        reason = "扫描超过上限，使用 pytest 默认收集"
    elif len(changed) > 100:
        reason = "改动超过 100 个文件"
    elif not changed:
        reason = "没有识别到 Python 改动"
    elif any(Path(f).name in CONFIG or f not in files or f.endswith("__init__.py") for f in changed):
        reason = "公共配置、包入口或删除操作可能影响整个项目"
    elif unreadable:
        reason = "有文件无法静态解析"
    elif not selected or changed - covered:
        reason = "部分改动缺少明确的测试依赖"
    if reason:
        selected = {f: "保守全量" for f in sorted(tests)}
    targets = [f for f in sorted(changed) if f in sources]
    if not targets and not explicit:
        targets = sorted(sources)
    variants = []
    if explicit and explicit in sources and explicit not in unreadable:
        body = (root / explicit).read_bytes().decode("utf-8-sig")
        variants = mutations(ast.parse(body), body)
    return dict(changed=sorted(changed), tests=[{"file": f, "reason": why} for f, why in sorted(selected.items())],
                totalTests=len(tests), targets=targets[:80], limited=len(targets) > 80, fallback=reason,
                defaultDiscovery=truncated or not tests, origin="指定文件" if explicit else
                ("Git + 会话" if git is not None else "会话"), variants=variants[:6], candidates=len(variants))


if __name__ == "__main__":
    try:
        print(json.dumps(main(json.load(sys.stdin))))
    except ValueError as err:
        print(json.dumps({"error": str(err)}))
