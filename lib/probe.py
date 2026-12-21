"""Run one explicit pytest request. Return bounded, structured observations."""
import contextlib
import dis
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import types

try:
    import pytest
except ImportError:
    print('PYMEM_JSON:{"error":"测试解释器缺少 pytest。请配置 PYTEST_MEMORY_TEST_PYTHON。"}')
    sys.exit(0)

ROOT = Path.cwd()
sys.path[:0] = [str(ROOT), str(ROOT / "src")]
MARK = "PYMEM_JSON:"


class Probe:
    """CPython line and conditional-edge coverage, scoped to explicit files."""
    def __init__(self, targets):
        self.stats = {}
        self.lookup = {}
        self.cache = {}
        self.names = set()
        self.observations = {}
        self.totals = {"passed": 0, "failed": 0, "skipped": 0}
        self.collection_errors = 0
        self.deselected = 0
        self.unexpected = 0
        self.outcomes = {}
        self.parameters = {}
        for file in targets:
            p = (ROOT / file).resolve()
            if ROOT not in p.parents or not p.is_file() or p.stat().st_size > 512 * 1024:
                continue
            data = p.read_bytes()
            try:
                code = compile(data, str(p), "exec", dont_inherit=True)
            except (SyntaxError, ValueError):
                continue
            info = dict(file=file, digest=hashlib.sha256(data).hexdigest(), lines=set(), hit=set(),
                        edges={}, functions={}, called=set(), executed=False)
            self.stats[file] = info
            self.names.add(os.path.normcase(p.name))
            self.lookup[os.path.normcase(str(p))] = info
            self.catalog(code, info)

    def catalog(self, code, info):
        # Map each conditional jump to both destinations. Offsets are local
        # to a code object, including comprehensions and nested functions.
        key = (code.co_firstlineno, getattr(code, "co_qualname", code.co_name))
        if code.co_flags & 1 and not code.co_name.startswith("<"):
            info["functions"][key] = code.co_name
        line = code.co_firstlineno
        ops = list(dis.get_instructions(code))
        for i, op in enumerate(ops):
            # 3.13+ uses a boolean starts_line and a separate line_number.
            line = getattr(op, "line_number", None) or (
                op.starts_line if type(op.starts_line) is int else None) or line
            if line > 0 and op.opname not in ("RESUME", "CACHE", "COPY_FREE_VARS", "MAKE_CELL",
                                              "RETURN_GENERATOR", "EXTENDED_ARG"):
                if op.starts_line or (getattr(op, "positions", None) and op.positions.lineno):
                    info["lines"].add(line)
            if ("JUMP" in op.opname and "_IF_" in op.opname or op.opname == "FOR_ITER") and i + 1 < len(ops):
                info["edges"][(key, op.offset)] = [line, op.argval, ops[i + 1].offset, set()]
        for child in code.co_consts:
            if isinstance(child, types.CodeType):
                self.catalog(child, info)

    def target(self, code):
        filename = code.co_filename
        if filename not in self.cache:
            info = None
            if os.path.normcase(os.path.basename(filename)) in self.names:
                info = self.lookup.get(os.path.normcase(os.path.realpath(filename)))
            self.cache[filename] = info
        return self.cache[filename]

    @contextlib.contextmanager
    def monitor(self):
        # CPython 3.12+ can report both destinations directly, including the
        # very first call, without enabling instruction tracing for all code.
        m = getattr(sys, "monitoring", None)
        tid = next((i for i in (1, 3, 4) if m and m.get_tool(i) is None), None)
        if tid is None:
            sys.settrace(self.trace)
            try:
                yield
            finally:
                sys.settrace(None)
            return

        def enter(code, offset):
            info = self.target(code)
            if info is not None:
                info["executed"] = True
                info["called"].add((code.co_firstlineno, code.co_qualname))
            return m.DISABLE

        def line(code, lineno):
            info = self.target(code)
            if info is not None:
                info["hit"].add(lineno)
            return m.DISABLE

        def branch(code, offset, destination):
            info = self.target(code)
            if info is None:
                return m.DISABLE
            edge = info["edges"].get(((code.co_firstlineno, code.co_qualname), offset))
            if edge is not None:
                edge[3].add(destination)

        events = m.events
        callbacks = {events.PY_START: enter, events.LINE: line}
        if hasattr(events, "BRANCH_LEFT"):
            callbacks.update({events.BRANCH_LEFT: branch, events.BRANCH_RIGHT: branch})
        else:
            callbacks[events.BRANCH] = branch
        m.use_tool_id(tid, "pytest-memory")
        try:
            for event, fn in callbacks.items():
                m.register_callback(tid, event, fn)
            m.set_events(tid, sum(callbacks))
            yield
        finally:
            m.set_events(tid, 0)
            for event in callbacks:
                m.register_callback(tid, event, None)
            m.free_tool_id(tid)

    def trace(self, frame, event, arg):
        if event != "call":
            return
        code = frame.f_code
        info = self.target(code)
        if info is None:
            return
        info["executed"] = True
        key = (code.co_firstlineno, getattr(code, "co_qualname", code.co_name))
        info["called"].add(key)
        frame.f_trace_opcodes = bool(info["edges"])
        pending = None

        def local(fr, ev, value):
            nonlocal pending
            if ev == "line":
                info["hit"].add(fr.f_lineno)
            if ev == "opcode":
                if pending is not None and fr.f_lasti in pending[1:3]:
                    pending[3].add(fr.f_lasti)
                pending = info["edges"].get((key, fr.f_lasti))
            return local
        return local

    def coverage(self):
        result = []
        for info in self.stats.values():
            missing = sorted(info["lines"] - info["hit"])
            branches = list(info["edges"].values())
            gaps = sorted({b[0] for b in branches if len(b[3]) < 2})
            funcs = info["functions"]
            missed = [{"line": k[0], "name": k[1][:100]} for k in funcs if k not in info["called"]]
            result.append(dict(file=info["file"], digest=info["digest"], executed=info["executed"],
                               lines=len(info["lines"]), hit=len(info["lines"]) - len(missing),
                               branches=2 * len(branches), edges=sum(len(b[3]) for b in branches),
                               functions=len(funcs), calls=len(funcs) - len(missed), missing=missing[:100],
                               branchGaps=gaps[:60], uncalled=missed[:30]))
        return result

    @pytest.hookimpl(hookwrapper=True)
    def pytest_runtest_makereport(self, item, call):
        report = (yield).get_result()
        if report.passed and hasattr(report, "wasxfail"):
            self.unexpected += 1
        if call.when == "call" and getattr(item, "callspec", None):
            params = item.callspec.params
            if len(params) <= 10 and all(type(v) in (int, float, bool, type(None)) for v in params.values()):
                # Unsupported values still produce an empty mapping, so the
                # inspector does not fall back to guessing from a node ID.
                try:
                    values = {k: repr(v) for k, v in params.items()}
                    self.parameters[report.nodeid] = values if all(len(v) <= 30 for v in values.values()) else {}
                except ValueError:
                    self.parameters[report.nodeid] = {}
            else:
                self.parameters[report.nodeid] = {}
        if report.failed:
            kind = call.excinfo.typename if call.excinfo else "Unknown"
            self.failure(report, kind, call.when)
        elif report.skipped and self.outcomes.get(report.nodeid) != "failed":
            self.outcomes[report.nodeid] = "skipped"
        elif report.passed and call.when == "call":
            self.outcomes[report.nodeid] = "passed"

    def pytest_collectreport(self, report):
        if report.failed:
            self.collection_errors += 1
            self.failure(report, "", "collect")
        elif report.skipped:
            self.outcomes[report.nodeid] = "skipped"

    def pytest_deselected(self, items):
        self.deselected += len(items)

    def failure(self, report, kind, phase):
        text = report.longreprtext[-8192:]
        if not kind:
            matches = re.findall(r"\b([a-zA-Z_]\w{0,48}(?:Error|Exception))\b", text)
            kind = matches[-1] if matches else "CollectionError"
        if re.search(r"fixture .+ not found", text):
            kind = "FixtureLookupError"
        crash = getattr(report.longrepr, "reprcrash", None)
        location = None
        if crash:
            try:
                filename = Path(crash.path).resolve().relative_to(ROOT)
                if filename.suffix == ".py":
                    location = {"file": filename.as_posix(), "line": int(crash.lineno)}
            except (ValueError, OSError):
                pass
        # Only send a narrow literal assertion, never the surrounding traceback.
        literal = re.search(
            r"^>[ \t]+(assert[ \t]+(?:[A-Za-z_]\w{0,64}\.){0,6}[A-Za-z_]\w{0,64}"
            r"\([-0-9., TrueFalsNon]{0,100}\)[ \t]*(?:==|is)[ \t]*[-0-9.TrueFalsNon]{1,30})[ \t]*$",
            text, re.M)
        self.observations[report.nodeid] = dict(error=kind, phase=phase, location=location,
                                                assertion=literal[1] if literal else None)
        self.outcomes[report.nodeid] = "failed"

    def result(self, code):
        rows = []
        for node, status in sorted(self.outcomes.items(), key=lambda it: it[1] != "failed"):
            self.totals[status] += 1
            if status != "skipped" and len(rows) < 2000:
                rows.append(dict(node=node, status=status, params=self.parameters.get(node),
                                 **self.observations.get(node, {})))
        return dict(code=int(code), totals=self.totals, rows=rows, coverage=self.coverage(),
                    collectionErrors=self.collection_errors, limited=len(self.outcomes) > 2000,
                    deselected=self.deselected, unexpected=self.unexpected)


def main(req):
    probe = Probe(req["targets"])
    args = ["-q", "--tb=long", "--color=no", "-p", "no:cacheprovider", "-o", "addopts="]
    if req["tests"]:
        args.extend("./" + path for path in req["tests"])
    # pytest retains structured node results through its hook API, not stdout.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        with contextlib.nullcontext() if req.get("acceptance") else probe.monitor():
            code = pytest.main(args, plugins=[probe])
    return probe.result(code)


if __name__ == "__main__":
    print(MARK + json.dumps(main(json.load(sys.stdin))))
