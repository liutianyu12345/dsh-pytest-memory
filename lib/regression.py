"""Match simple pytest assertions to collected node IDs without importing tests."""
import ast
import json
import re
import sys


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        prefix = dotted(node.value)
        if prefix:
            return prefix + "." + node.attr


def bindings(tree):
    # Dynamic module setup, global assignments and star imports can change
    # the identity of the function or the meaning of a generated parameter ID.
    names = {}
    for stmt in tree.body:
        if isinstance(stmt, ast.Import):
            pairs = [(a.asname or a.name.split(".")[0],
                      a.name if a.asname else a.name.split(".")[0]) for a in stmt.names]
        elif isinstance(stmt, ast.ImportFrom) and not stmt.level and stmt.module:
            pairs = [(a.asname or a.name, stmt.module + "." + a.name) for a in stmt.names]
        elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            pairs = [(stmt.name, None)]
        elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant):
            continue
        else:
            return {}
        for name, source in pairs:
            if name in names or name == "*":
                return {}
            names[name] = source
    return names


def qualify(node, names):
    name = dotted(node)
    if name:
        prefix, _, suffix = name.partition(".")
        if names.get(prefix):
            return ".".join(filter(None, (names[prefix], suffix)))


def literal(node, params):
    if isinstance(node, ast.Name) and node.id in params:
        return params[node.id]
    value = ast.literal_eval(node)
    if type(value) not in (int, float, bool, type(None)):
        raise ValueError("Unsupported literal")
    text = ast.unparse(node)
    if not re.fullmatch(r"-?(?:0|[1-9]\d{0,8})(?:\.\d{1,8})?|True|False|None", text):
        # A small decimal can unparse in scientific notation. Express it as
        # a decimal only when the conversion keeps precisely the same value.
        if type(value) is not float or not (-1e-4 < value < 1e-4):
            raise ValueError("Unsupported literal")
        text = format(value, ".8f").rstrip("0")
        if float(text) != value:
            raise ValueError("Unsupported precision")
    return text


def parameters(fn, names, wanted):
    args = fn.args
    arguments = args.posonlyargs + args.args
    if args.kwonlyargs or args.vararg or args.kwarg or args.defaults:
        return {}
    if not fn.decorator_list and not arguments:
        return {fn.name: {}} if fn.name in wanted else {}
    if len(fn.decorator_list) != 1:
        return {}
    mark = fn.decorator_list[0]
    if not (isinstance(mark, ast.Call) and qualify(mark.func, names) == "pytest.mark.parametrize"
            and not mark.keywords and len(mark.args) == 2):
        return {}
    raw, values = mark.args
    label = ast.literal_eval(raw)
    labels = [v.strip() for v in label.split(",") if v.strip()] if isinstance(label, str) else label
    if (not isinstance(labels, (tuple, list)) or not labels or len(labels) != len(arguments)
            or any(not isinstance(v, str) or not v.isidentifier() for v in labels)
            or len(set(labels)) != len(labels) or set(labels) != {arg.arg for arg in arguments}
            or not isinstance(values, (ast.Tuple, ast.List)) or len(values.elts) > 500):
        return {}
    seen, matches, allowed = set(), {}, []
    duplicate = False
    for row in values.elts:
        fields = [row] if len(labels) == 1 else row.elts if isinstance(row, (ast.Tuple, ast.List)) else []
        if len(fields) != len(labels):
            return {}
        texts = [literal(field, {}) for field in fields]
        allowed.append(texts)
        param_id = "-".join(str(ast.literal_eval(field)) for field in fields)
        if param_id in seen:
            duplicate = True
        seen.add(param_id)
        node = f"{fn.name}[{param_id}]"
        if node in wanted:
            matches[node] = dict(zip(labels, texts))
    # The structured runner supplies the actual callspec, so even an overridden
    # pytest ID cannot make the wrong value look like it ran.
    if duplicate:
        matches.clear()  # pytest adds suffixes to duplicate IDs
    def value_key(text):
        value = ast.literal_eval(text)
        return type(value), repr(value)

    by_value = {tuple(map(value_key, row)): row for row in allowed}
    for node, supplied in wanted.items():
        if supplied is None or not node.startswith(fn.name + "["):
            continue
        matches.pop(node, None)
        if set(supplied) == set(labels):
            row = by_value.get(tuple(value_key(supplied[label]) for label in labels))
            if row:
                matches[node] = dict(zip(labels, row))
    return matches


def assertions(entry):
    tree = ast.parse(entry["source"])
    names = bindings(tree)
    wanted = {row["name"]: row.get("params") for row in entry["nodes"]}
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef) or not any(
                n == fn.name or n.startswith(fn.name + "[") for n in wanted):
            continue
        body = fn.body[1:] if ast.get_docstring(fn) is not None else fn.body
        if len(body) != 1 or not isinstance(body[0], ast.Assert):
            continue
        comparison = body[0].test
        if not (isinstance(comparison, ast.Compare) and len(comparison.ops) == 1
                and isinstance(comparison.ops[0], (ast.Eq, ast.Is))):
            continue
        call = comparison.left
        if not isinstance(call, ast.Call) or call.keywords or len(call.args) > 6:
            continue
        name = dotted(call.func)
        qualified = qualify(call.func, names)
        if not qualified or "." not in qualified:
            continue
        module, func = qualified.rsplit(".", 1)
        try:
            rows = parameters(fn, names, wanted)
            if name.split(".")[0] in {arg.arg for arg in fn.args.posonlyargs + fn.args.args}:
                continue
            for node, params in rows.items():
                expected = literal(comparison.comparators[0], params)
                is_check = isinstance(comparison.ops[0], ast.Is)
                if is_check and expected not in ("True", "False", "None"):
                    continue
                yield dict(node=entry["file"] + "::" + node, module=module,
                           args=[literal(arg, params) for arg in call.args],
                           expected=expected, fn=func, lexical=name.rsplit(".", 1)[-1],
                           op="is" if is_check else "==", line=body[0].lineno)
        except (ValueError, SyntaxError, TypeError, RecursionError):
            continue


if __name__ == "__main__":
    result = []
    for entry in json.load(sys.stdin):
        try:
            result.extend(assertions(entry))
        except (ValueError, SyntaxError, RecursionError):
            continue
    print(json.dumps(result))
