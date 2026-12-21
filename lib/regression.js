import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { findPython } from './generate.js'
import { isImplementation, readProjectFile } from './project.js'
import { exampleKey, observedExampleKeys } from './pytest.js'

const worker = fileURLToPath(new URL('./regression.py', import.meta.url))

function resolveModule(root, module) {
  if (!/^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(module)) return
  const stem = module.replaceAll('.', '/')
  const locations = [stem + '.py', stem + '/__init__.py', 'src/' + stem + '.py', 'src/' + stem + '/__init__.py']
  const hits = locations.filter(file => {
    if (!isImplementation(file)) return false
    try { readProjectFile(root, file); return true } catch { return false }
  })
  return hits.length === 1 ? hits[0] : undefined
}

export function inspectResults(p, records, { includePasses = false, stableOutput = false } = {}) {
  const byFile = new Map()
  const rows = new Map(records.map(row => [row.node, row]))
  // Failures establish the input and module even before there is any history.
  const candidates = [...records.filter(row => row.status === 'failed'), ...records.filter(row => row.status === 'passed')]
  for (const row of candidates) {
    const structuredFailure = row.phase === 'call' && row.error === 'AssertionError'
    if (row.status === 'passed' ? !includePasses || !stableOutput : !row.example && !structuredFailure) continue
    const [file, name, extra] = row.node.split('::')
    if (!name || extra || (row.phase && row.phase !== 'call')) continue
    if (name.includes('[') && !row.params) {
      // conftest.py can change how a parameter ID maps to input values.
      let folder = path.dirname(path.join(p.root, file))
      let custom = false
      while (folder === p.root || folder.startsWith(p.root + path.sep)) {
        if (existsSync(path.join(folder, 'conftest.py'))) { custom = true; break }
        if (folder === p.root) break
        folder = path.dirname(folder)
      }
      if (custom || !stableOutput) continue
    }
    if (!byFile.has(file)) byFile.set(file, [])
    byFile.get(file).push({ name, ...(row.params && { params: row.params }) })
  }
  const files = []
  let bytes = 0
  for (const [file, nodes] of byFile) {
    try {
      const source = readProjectFile(p.root, file, 96 * 1024)
      bytes += Buffer.byteLength(source)
      if (files.length === 32 || bytes > 384 * 1024) break
      files.push({ file, nodes, source })
    } catch { /* A deleted or out-of-scope file cannot establish equivalence. */ }
  }
  if (!files.length) return
  let samples
  try {
    samples = JSON.parse(execFileSync(findPython(p.root), ['-I', '-S', '-B', '-X', 'utf8', worker], {
      input: JSON.stringify(files), encoding: 'utf8', cwd: path.dirname(worker),
      windowsHide: true, timeout: 3500, maxBuffer: 512 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
    }))
  } catch { return } // Withhold equivalence when static evidence is unavailable.
  const modules = new Map()
  for (const { node, module, lexical, line, ...sample } of samples) {
    if (!modules.has(module)) modules.set(module, resolveModule(p.root, module))
    const file = modules.get(module)
    if (!file) continue
    const row = rows.get(node)
    if (!row) continue
    const test = { fn: sample.fn, args: sample.args, expected: sample.expected, file,
      ...(sample.op === 'is' && { op: 'is' }) }
    if (row.status === 'passed') row.example = test
    else if (row.example ? exampleKey(row.example) === exampleKey({ ...test, file: undefined, fn: lexical }) :
      row.location?.line === line && row.location?.file === node.split('::')[0]) {
      row.example = test
    }
  }
}

export function auditResults(checks, records) {
  const passing = new Map(), failing = new Set()
  for (const row of records) {
    for (const key of observedExampleKeys(row.example, row.status)) {
      if (row.status === 'passed') passing.set(key, row.node)
      if (row.status === 'failed') failing.add(key)
    }
  }
  const outcomes = new Map(records.map(row => [row.node, row.status]))
  for (const check of checks) {
    const key = exampleKey(check.example)
    if (failing.has(key) || outcomes.get(check.node) === 'failed') check.verifiedBy = undefined
    else if (passing.has(key)) check.verifiedBy = passing.get(key)
    else if (outcomes.has(check.verifiedBy)) check.verifiedBy = undefined
  }
}

export function auditText(checks) {
  if (!checks.length) return '本会话没有待核验的字面量历史断言。先用 pytest_generate 生成用例。'
  return checks.map(({ id, node, example, verifiedBy }) => {
    const assertion = `${example.fn}(${example.args.join(', ')}) ${example.op || '=='} ${example.expected}`
    const state = verifiedBy ? '已验证 · ' + verifiedBy :
      '未验证 · 请核对原始输入、预期和实际通过的 pytest 用例'
    return `[${id}] ${node}\n${assertion} · ${state}`
  }).join('\n\n')
}
