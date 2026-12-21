import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPython } from './generate.js'
import { history, remember } from './memory.js'
import { hash, isImplementation, readProjectFile, relative, slash } from './project.js'
import { exampleFrom, safeNodeId } from './pytest.js'
import { inspectResults } from './regression.js'
import { diagnostics, relevant } from './advice.js'

const library = path.dirname(fileURLToPath(import.meta.url))
const SKIP = new Set(['node_modules', 'venv', 'env', 'site-packages', 'dist', 'build', '__pycache__', 'vendor'])

export function testPython(root) {
  const override = process.env.PYTEST_MEMORY_TEST_PYTHON
  if (override) {
    if (!path.isAbsolute(override)) throw new Error('请把 PYTEST_MEMORY_TEST_PYTHON 设为解释器绝对路径。')
    return override
  }
  const win = process.platform === 'win32'
  for (const env of [path.join(root, '.venv'), process.env.VIRTUAL_ENV, process.env.CONDA_PREFIX]) {
    if (!env || !path.isAbsolute(env)) continue
    const file = path.join(env, win ? 'Scripts/python.exe' : 'bin/python')
    if (existsSync(file)) return file
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || !existsSync(path.join(dir, win ? 'pytest.exe' : 'pytest'))) continue
    const choices = win ? ['python.exe', '../python.exe'] : ['python3', 'python']
    for (const name of choices) {
      const file = path.resolve(dir, name)
      if (existsSync(file)) return file
    }
  }
  return findPython(root)
}

export function worker(bin, name, input, cwd, signal) {
  const inspect = name === 'impact.py' || name === 'scan.py'
  const env = { ...process.env, PYTEST_ADDOPTS: '', PYTEST_PLUGINS: '' }
  return new Promise((resolve, reject) => {
    const args = ['-I', '-B', '-X', 'utf8', ...(inspect ? ['-S'] : []), path.join(library, name)]
    const child = execFile(bin, args, {
      cwd, env, signal, timeout: inspect ? 20000 : 60000, windowsHide: true, maxBuffer: 3 * 1024 * 1024,
    }, (err, out) => {
      if (signal?.aborted) return reject(signal.reason)
      if (err) return reject(new Error(err.killed ? '测试进程超时，结果无效。' : '无法运行 ' + name + '，请检查 Python 环境。'))
      try {
        const data = JSON.parse(inspect ? out : out.split('PYMEM_JSON:').at(-1))
        if (data.error) return reject(new Error(data.error))
        resolve(data)
      } catch { reject(new Error('运行器未返回有效结果，请检查解释器和项目配置。')) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(JSON.stringify(input))
  })
}

// Use pytest's own discovery, including testpaths and custom collectors. The
// incremental import graph and its fallback file list do not constrain delivery.
export async function fullSuite(p, signal) {
  const start = Date.now()
  const data = await worker(testPython(p.root), 'probe.py', {
    targets: [], tests: [], acceptance: true,
  }, p.root, signal)
  const rows = outcomes(data)
  const prior = history(p)
  inspectResults(p, rows, { includePasses: prior.some(r => r.example), stableOutput: [0, 1].includes(data.code) })
  for (const row of rows) delete row.params
  const summary = { ...data.totals, code: data.code, action: 'accept', ms: Date.now() - start,
    mode: 'full', limited: data.limited || rows.length !== data.totals.passed + data.totals.failed,
    deselected: data.deselected, unexpected: data.unexpected, collectionErrors: data.collectionErrors }
  remember(p, rows, new Date().toISOString(), summary)
  return { ...summary, rows }
}

export async function impact(p, { file, edits = [], signal } = {}) {
  const old = history(p)
  const linked = new Set()
  if (file) {
    if (!file.endsWith('.py')) throw new Error('仅支持项目内的 .py 文件。')
    readProjectFile(p.root, file)
    file = relative(p.root, path.resolve(p.root, file))
  }
  for (const target of file ? [file] : edits) {
    if (!isImplementation(target)) continue
    try {
      const source = readProjectFile(p.root, target)
      const names = [...source.matchAll(/^\s*(?:async\s+)?def\s+(\w+)\s*\(/gm)].map(m => m[1])
      for (const row of relevant(old, target, names)) linked.add(row.node.split('::')[0])
    } catch { /* deleted files trigger full discovery */ }
  }
  return worker(findPython(p.root), 'impact.py', { root: p.root, file, edits, history: [...linked] }, library, signal)
}

export function planText(plan) {
  return [
    `${plan.origin} · ${plan.fallback ? '全量' : '增量'}选测 · ${plan.tests.length} / ${plan.totalTests} 个测试文件`,
    '改动范围 ' + (plan.changed.slice(0, 25).join('、') || '未发现改动'),
    plan.fallback && '回退原因 · ' + plan.fallback,
    ...plan.tests.slice(0, 30).map(t => `${t.file}  ·  ${t.reason}`),
    plan.defaultDiscovery && '将使用 pytest 默认发现规则。', plan.limited && '本次覆盖率只测量前 80 个实现文件。',
  ].filter(Boolean).join('\n')
}

function probe(bin, root, plan, signal) {
  return worker(bin, 'probe.py', {
    targets: plan.targets, tests: plan.defaultDiscovery ? [] : plan.tests.map(t => t.file),
  }, root, signal)
}

function outcomes(data) {
  const records = []
  for (const row of data.rows) {
    const node = safeNodeId(row.node)
    if (!node) continue
    if (row.status === 'passed') records.push({ node, status: 'passed', params: row.params })
    else records.push({ node, status: 'failed', phase: row.phase, location: row.location,
      error: /^[a-zA-Z_]\w{0,64}$/.test(row.error) ? row.error : '运行错误',
      example: row.assertion ? exampleFrom(row.assertion) : undefined, params: row.params })
  }
  return records
}

function totals(files) {
  const sum = k => files.reduce((acc, item) => acc + item[k], 0)
  return Object.fromEntries(['lines', 'hit', 'branches', 'edges', 'functions', 'calls'].map(k => [k, sum(k)]))
}

export function coverageText(data) {
  if (!data?.files?.length) return '本次没有可测量的实现文件。'
  const { hit, lines, edges, branches, calls, functions } = data
  const ratio = (a, b) => b ? `${a}/${b}（${Math.round(100 * a / b)}%）` : '无可测项'
  const text = [`行 ${ratio(hit, lines)} · 分支 ${ratio(edges, branches)} · 函数 ${ratio(calls, functions)}`]
  for (const f of data.files.slice(0, 24)) {
    const gaps = [
      f.missing.length && '漏测行 ' + f.missing.join(', '),
      f.branchGaps.length && '分支缺口 ' + f.branchGaps.join(', '),
      f.uncalled.length && '未调用 ' + f.uncalled.map(m => m.name + '@' + m.line).join(', '),
    ].filter(Boolean)
    text.push(f.file + ' · ' + (gaps.join(' · ') || '当前范围已覆盖'))
  }
  return text.join('\n')
}

function classify(code) {
  return ['通过', '存在失败', '收集中断', 'pytest 内部错误', '参数或环境错误', '未收集到测试'][code] || '结果无效'
}

function record(p, data, plan, action, start, mutation) {
  const rows = outcomes(data)
  inspectResults(p, rows, { includePasses: history(p).some(r => r.example), stableOutput: [0, 1].includes(data.code) })
  for (const row of rows) delete row.params
  const coverage = { files: data.coverage, ...totals(data.coverage) }
  const summary = { ...data.totals, code: data.code, action, ms: Date.now() - start, selected: plan.tests.length,
    available: plan.totalTests, mode: plan.fallback ? 'full' : 'incremental', limited: data.limited, coverage, mutation }
  remember(p, rows, new Date().toISOString(), summary)
  return { ...summary, rows, plan }
}

// Files are copied individually, without links, vcs metadata, virtualenvs or dotenv files.
// A copy protects source files from mutation. It is not an OS-level sandbox.
async function copyWorkspace(root, target, signal) {
  let total = 0, num = 0
  async function visit(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      signal?.throwIfAborted()
      if (item.isSymbolicLink() || SKIP.has(item.name) || item.name.startsWith('.') ||
          /\.(?:pem|key|pfx|sqlite|pyc)$/i.test(item.name)) continue
      const src = path.join(folder, item.name)
      if (src === target) continue
      const rel = relative(root, src)
      if (relative(root, await realpath(src)) !== rel) continue
      const dest = path.join(target, rel)
      if (item.isDirectory()) {
        await mkdir(dest)
        await visit(src)
      } else if (item.isFile()) {
        total += (await stat(src)).size
        if (++num > 5000 || total > 96 * 1024 * 1024) throw new Error('项目副本超过 5000 文件或 96 MiB，请改用较小的工作目录。')
        await copyFile(src, dest)
      }
    }
  }
  await visit(root)
}

async function trial(p, file, digest, bin, plan, variant, signal) {
  const base = realpathSync.native(tmpdir())
  const temp = await mkdtemp(path.join(base, 'pyfail-mutant-'))
  try {
    await copyWorkspace(p.root, temp, signal)
    const actual = path.join(temp, file)
    const bytes = await readFile(actual)
    if (hash(bytes) !== digest) throw new Error('目标文件发生变化，已停止变异测试。')
    if (variant) {
      const start = variant.offset + (bytes.subarray(0, 3).toString() === '\uFEFF' ? 3 : 0)
      const end = start + variant.old.length
      if (bytes.subarray(start, end).toString() !== variant.old) throw new Error('变异位置已失效。')
      await writeFile(actual, Buffer.concat([bytes.subarray(0, start), Buffer.from(variant.new), bytes.subarray(end)]))
    }
    return await probe(bin, temp, plan, signal)
  } finally {
    if (path.dirname(await realpath(temp)) === base && path.basename(temp).startsWith('pyfail-mutant-')) {
      await rm(temp, { recursive: true, force: true, maxRetries: 2 })
    }
  }
}

async function mutate(p, file, bin, plan, start, signal) {
  if (!isImplementation(file) || !plan.targets.includes(file)) throw new Error('变异测试需要指定 Python 实现文件。')
  const digest = hash(await readFile(path.join(p.root, file)))
  const base = await trial(p, file, digest, bin, plan, null, signal)
  const result = { file, digest, candidates: plan.candidates, variants: [], blocked: '' }
  if (base.code !== 0 || !base.totals.passed) result.blocked = '基线未通过或没有通过的用例，未执行变异。'
  else if (!base.coverage[0]?.executed) result.blocked = '没有执行到副本中的目标模块，无法验证变异。'
  else if (!plan.variants.length) result.blocked = '当前文件没有支持的比较或算术运算符。'
  else {
    const ids = r => r.rows.map(x => x.node).sort().join('\n')
    for (const v of plan.variants) {
      signal?.throwIfAborted()
      const hint = v.boundary != null && /[<>]/.test(v.old)
        ? `请检查恰好等于 ${v.boundary} 的输入，并依据需求确定预期。` : '补充能区分这两种运算的输入与独立断言。'
      let status = 'invalid', reason = ''
      try {
        const data = await trial(p, file, digest, bin, plan, v, signal)
        if (!data.coverage[0]?.executed || base.limited || data.limited || ids(base) !== ids(data)
            || data.rows.some(r => r.status === 'failed' && r.phase !== 'call')) reason = '收集、环境或执行范围改变'
        else if (data.code === 1 && data.rows.some(r => r.status === 'failed')) status = 'killed'
        else if (data.code === 0 && data.totals.passed === base.totals.passed) status = 'survived'
        else reason = '执行异常'
      } catch (err) {
        signal?.throwIfAborted()
        reason = err.message.includes('超时') ? '超时' : '副本运行失败'
      }
      result.variants.push({ ...v, status, hint, reason })
    }
  }
  // Missing fixtures and files in a copy are not failures of the real checkout.
  // Keep the baseline summary but never alter a real case's status from a copy.
  const recorded = record(p, { ...base, rows: [] }, plan, 'mutate', start, result)
  recorded.rows = outcomes(base).map(({ params, ...row }) => row)
  return recorded
}

export async function run(p, action, { file, edits, signal } = {}) {
  if (!['run', 'cover', 'mutate'].includes(action)) throw new Error('未知运行方式。')
  if (action === 'mutate' && !file) throw new Error('请使用 /pyfail mutate 文件.py 指定变异目标。')
  const start = Date.now(), bin = testPython(p.root)
  const plan = await impact(p, { file, edits, signal })
  if (action === 'mutate') return mutate(p, slash(path.normalize(file)), bin, plan, start, signal)
  const data = await probe(bin, p.root, plan, signal)
  return record(p, data, plan, action, start)
}

export function runText(r) {
  const failures = r.rows.filter(row => row.status === 'failed')
  const output = [planText(r.plan), `基线${classify(r.code)} · ${r.passed} 通过 · ${r.failed} 失败 · ${r.skipped} 跳过`,
    failures.length && diagnostics(failures), coverageText(r.coverage)]
  if (r.mutation) {
    const { blocked, variants, candidates } = r.mutation
    const killed = variants.filter(v => v.status === 'killed').length
    const valid = variants.filter(v => v.status !== 'invalid').length
    output.push(blocked || `变异检测 ${killed}/${valid} · 执行 ${variants.length}/${candidates} 个候选 · 无效 ${variants.length - valid}`)
    for (const v of variants) {
      const state = { killed: '已识别', survived: '未识别', invalid: '无效' }[v.status]
      output.push(`L${v.line} · ${v.old} → ${v.new} · ${state} ${v.status === 'survived' ? v.hint : v.reason}`)
    }
  }
  return output.filter(Boolean).join('\n\n')
}
