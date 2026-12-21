import path from 'node:path'
import { readdirSync } from 'node:fs'
import { hash, isImplementation, readProjectFile } from './project.js'
import { worker } from './runner.js'
import { findPython } from './generate.js'

export const MANIFEST = 'pyfail.accept.json'
const excluded = new Set(['venv', 'env', '__pycache__', 'site-packages', 'node_modules', 'build', 'dist', 'vendor'])
const inputs = new Set([MANIFEST, 'pyproject.toml', 'setup.cfg', 'pytest.ini', 'tox.ini', 'requirements.txt', 'uv.lock', 'poetry.lock'])

// Use identical boundaries for the initial scan and for later stale-report checks.
export function collectSources(root) {
  const files = [], signatures = [], issues = []
  let bytes = 0, dirs = 0, limited = false
  function issue(file, message) {
    if (issues.length < 10) issues.push({ file, message })
  }
  function visit(folder) {
    if (++dirs > 4000) { limited = true; return }
    let children
    try {
      children = readdirSync(path.join(root, folder), { withFileTypes: true })
    } catch { issue(folder || '.', '目录不可读'); return }
    for (const entry of children) {
      if (limited) return
      const name = entry.name
      const file = folder ? folder + '/' + name : name
      if (name.startsWith('.') || excluded.has(name)) continue
      if (entry.isSymbolicLink()) { issue(file, '链接已跳过'); continue }
      if (entry.isDirectory()) { visit(file); continue }
      if (!name.endsWith('.py') && !inputs.has(name)) continue
      if (signatures.length >= 2000) { limited = true; return }
      try {
        const source = readProjectFile(root, file, 512 * 1024)
        bytes += Buffer.byteLength(source)
        if (bytes > 24 * 1024 * 1024) { limited = true; return }
        signatures.push(JSON.stringify([file, hash(source)]))
        if (name.endsWith('.py')) {
          if (source.includes('\uFFFD')) issue(file, '请核实源文件的 UTF-8 编码')
          files.push({ file, source, implementation: isImplementation(file) })
        }
      } catch { issue(file, '文件超限或无法安全读取') }
    }
  }
  visit('')
  if (limited) issue('.', '文件数量或体积超过扫描上限')
  if (!files.some(file => file.implementation)) issue('.', '没有发现可检查的 Python 实现文件')
  return { files, issues, digest: hash(signatures.sort().join('\n')) }
}

export async function scan(p, signal, scope = collectSources(p.root)) {
  const data = await worker(findPython(p.root), 'scan.py', scope.files, p.root, signal)
  return { ...data, issues: scope.issues, digest: scope.digest }
}

export function scanText(data) {
  const total = Object.values(data.counts).reduce((a, b) => a + b, 0)
  const lines = ['静态检查 · 已扫描 ' + data.scanned + ' 个 Python 文件 · 实现疑点 ' + data.counts.quality +
    ' · 安全提示 ' + data.counts.security + ' · 解析问题 ' + data.counts.scope]
  for (const issue of data.issues) lines.push(issue.file + ' · ' + issue.message)
  for (const item of data.findings.slice(0, 30)) {
    lines.push(item.file + ':' + item.line + ' [' + item.rule + '] ' + item.message)
  }
  if (total > 30) lines.push('另有 ' + (total - 30) + ' 条，请分批处理后复查。')
  return lines.join('\n')
}
