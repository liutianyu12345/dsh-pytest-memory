// Run each session in a separate Node process so shared JS state cannot pass
// the experiment. Only the demo's own temporary directory is written.
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'

const script = fileURLToPath(import.meta.url)
const description = `"""分数低于 0 时归零，大于 100 时拒绝。

    >>> normalize_score(85)
    85
    """`
const broken = `def normalize_score(score: int) -> int:
    ${description}
    return score
`
const fixed = `def normalize_score(score: int) -> int:
    ${description}
    if score < 0:
        return 0
    if score > 100:
        raise ValueError("invalid score")
    return score
`
const oldTest = `from scores import normalize_score


def test_below_zero():
    assert normalize_score(-7) == 0
`

function testInterpreter() {
  const configured = process.env.PYTEST_MEMORY_TEST_PYTHON || process.env.PYTEST_MEMORY_PYTHON
  if (configured || process.platform !== 'win32') return configured
  // Conda can have a valid Python even when its pytest.exe launcher is stale.
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || !existsSync(path.join(dir, 'pytest.exe'))) continue
    for (const python of [path.join(dir, 'python.exe'), path.resolve(dir, '../python.exe')]) {
      if (existsSync(python)) return python
    }
  }
}

function pytest(root, ...args) {
  const python = testInterpreter()
  const bin = python || (process.platform === 'win32' ? 'pytest.exe' : 'pytest')
  const command = [...(python ? ['-m', 'pytest'] : []), '--color=no', '-v', ...args]
  const r = spawnSync(bin, command, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20000,
    env: { ...process.env, PYTEST_ADDOPTS: '', PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1', PYTHONIOENCODING: 'utf-8',
      PYTHONPATH: root, PYTHONDONTWRITEBYTECODE: '1' },
  })
  if (r.error) throw new Error('找不到可用的 pytest，请将 PYTEST_MEMORY_TEST_PYTHON 设为装有 pytest 的 Python 绝对路径。' + r.error.message)
  return { code: r.status, output: r.stdout + '\n' + r.stderr }
}

// Minimal model-free adapter for the public Harness plugin contract. The
// integration suite also dispatches through the official Cordis tool registry.
async function session(mode, folder) {
  const cwd = path.join(folder, 'lab')
  const tools = new Map()
  let listener
  let prompt
  const agent = { session: { id: mode } }
  apply({
    tools: { register(def) { tools.set(def.name, def) } },
    workingDirectory: { get: () => cwd },
    systemPrompt: { section(def) { prompt = def.text } },
    on(name, fn) { if (name === 'tools/result') listener = fn },
    inject() {}, logger: { warn: console.warn },
  })
  const call = (tool, args = {}) => tools.get(tool).execute(args, { agent, signal: new AbortController().signal })
  const record = r => listener({ name: 'pwsh', agent, arguments: { command: 'python -m pytest -v' } },
    { isError: false, value: { kind: 'foreground', cwd, exitCode: r.code, stdout: { text: r.output } } })
  const source = path.join(cwd, 'scores.py')
  if (mode === 'A') {
    mkdirSync(path.join(cwd, 'tests'), { recursive: true })
    writeFileSync(source, broken)
    writeFileSync(path.join(cwd, 'tests', 'test_experiment.py'), oldTest)
    const red = pytest(cwd, 'tests/test_experiment.py')
    assert.equal(red.code, 1, red.output)
    record(red)
    const recap = await call('pytest_recall')
    assert.match(recap, /normalize_score\(-7\) == 0/, red.output + recap)
    console.log('会话 A  ·  原始实验出现失败\n' + recap)
    return
  }

  const recalled = await call('pytest_recall')
  assert.match(recalled, /含其他会话/)
  console.log('\n会话 B  ·  重启进程后找回旧例\n' + recalled)
  writeFileSync(source, fixed)
  listener({ name: 'edit', arguments: { file_path: 'scores.py' }, agent },
    { isError: false, value: { path: source, before: broken, after: fixed } })
  assert.match(prompt({ agent }), /pytest_generate/)
  const draft = await call('pytest_generate')
  const code = draft.split('未写入、未运行的 pytest 草稿\n')[1]?.split('\n\n下一步')[0]
  assert.ok(code && code.includes('subject.normalize_score(-7) == 0'), draft)
  assert.match(code, /pytest\.raises\(ValueError\)/)
  assert.match(code, /subject\.normalize_score\(85\) == 85/)
  console.log('\n基于历史输入、文档示例与新边界生成的草稿\n\n' + code)
  const target = 'tests/test_scores_regression.py'
  writeFileSync(path.join(cwd, target), code)
  // Validate the new suite against both versions, not just the fixed one.
  writeFileSync(source, broken)
  const replay = pytest(cwd, target)
  assert.equal(replay.code, 1, replay.output)
  assert.match(replay.output, /FAILED .*::test_normalize_score_history_1/)
  console.log('旧版本回放  ·  ' + replay.output.match(/\d+ failed[^\r\n=]*/)?.[0].trim())
  writeFileSync(source, fixed)
  const green = pytest(cwd, 'tests')
  assert.equal(green.code, 0, green.output)
  record(green)
  const final = await call('pytest_recall')
  assert.match(final, /已通过/)
  console.log('修复后复测  ·  ' + green.output.match(/\d+ passed/)?.[0] + '\n\n' + final)
}

if (process.argv[2] === '--child') {
  await session(process.argv[3], process.argv[4])
} else {
  const base = realpathSync.native(tmpdir())
  const temp = mkdtempSync(path.join(base, 'pytest-memory-demo-'))
  try {
    for (const mode of ['A', 'B']) {
      const child = spawnSync(process.execPath, ['--no-warnings', script, '--child', mode, temp], {
        stdio: 'inherit', windowsHide: true, timeout: 75000,
        env: { ...process.env, PYTEST_MEMORY_HOME: path.join(temp, 'memory') },
      })
      if (child.error) throw child.error
      if (child.status !== 0) { process.exitCode = child.status || 1; break }
    }
  } finally {
    if (existsSync(temp) && path.dirname(realpathSync.native(temp)) === base && path.basename(temp).startsWith('pytest-memory-demo-')) {
      rmSync(temp, { recursive: true, force: true })
    }
  }
}
