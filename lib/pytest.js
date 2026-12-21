import path from 'node:path'
import { realpathSync } from 'node:fs'
import { hash, relative, slash } from './project.js'

const MAX_OUTPUT = 512 * 1024
const MAX_RESULTS = 500
const SENSITIVE = /password|passwd|secret|bearer|token|credential|api[_-]?key|https?:\/\/|[\w.+-]+@[\w.-]+\.\w+|[A-Za-z0-9_-]{32,}/i

// Keep parametrization identity, but don't retain obvious secrets in an id.
export function safeNodeId(raw, prefix = '') {
  const id = slash(raw.trim()).replace(/^\.\//, '')
  const sep = id.indexOf('::')
  const file = sep < 0 ? id : id.slice(0, sep)
  if (!file.endsWith('.py') || file.startsWith('/') || file.includes(':')
    || file.split('/').some(v => !v || v === '..') || /[\x00-\x1f\x7f]/.test(id) || file.length > 260) return
  const tail = id.slice(file.length)
  if (tail && !/^(?:::[\p{L}\p{N}_.-]+)+(?:\[.*\])?$/u.test(tail)) return
  const clean = tail.replace(/\[(.*)\]$/, (all, params) =>
    params.length > 80 || SENSITIVE.test(params) ? '[#' + hash(params).slice(0, 10) + ']' : all)
  if (clean.length > 300) return
  return (prefix ? prefix + '/' : '') + file + clean
}

function errorKind(reason) {
  const type = reason.match(/\b([A-Za-z_]\w{0,48}(?:Error|Exception|Warning|Failure)|Failed)\b/)
  if (/DID NOT RAISE/.test(reason)) return '未抛出 ' + (type?.[1] === 'Failed' ? reason.match(/\b\w+Error\b/)?.[0] || '异常' : type?.[1] || '异常')
  if (type) return type[1]
  return /\bassert\b/i.test(reason) ? 'AssertionError' : ''
}

// Never save the full console, arbitrary Python text, string arguments or traceback.
// Only a small literal comparison can become a reproducible input/expected pair.
const LITERAL = /^(?:-?(?:0|[1-9]\d{0,8})(?:\.\d{1,8})?|True|False|None)$/
export function exampleFrom(line) {
  const m = line.match(/^\s*>?\s*assert\s+((?:[A-Za-z_]\w{0,64}\.){0,6}[A-Za-z_]\w{0,64})\(([^()]{0,100})\)\s*(==|\bis\b)\s*(\S+)\s*$/)
  if (!m || !LITERAL.test(m[4]) || (m[3] === 'is' && !['True', 'False', 'None'].includes(m[4]))) return
  const args = m[2].trim() ? m[2].trim().replace(/,$/, '').split(',').map(x => x.trim()) : []
  if (args.length > 6 || !args.every(x => LITERAL.test(x))) return
  return { fn: m[1].split('.').at(-1), args, expected: m[4], ...(m[3] === 'is' && { op: 'is' }) }
}

function literalKey(value) {
  if (!LITERAL.test(value)) return
  if (!/^-?\d/.test(value)) return value
  if (!value.includes('.')) return String(Number(value))
  const n = Number(value)
  return ['float', Object.is(n, -0) ? '-0' : String(n)]
}

export function exampleKey(example) {
  if (!example || !Array.isArray(example.args) || example.args.length > 6) return
  const values = [...example.args, example.expected].map(literalKey)
  if (values.includes(undefined)) return
  return JSON.stringify([example.file || '', example.fn, example.op || '==', values])
}

// Identity checks such as "is True" also satisfy the corresponding equality
// assertion. The reverse could let a test returning 1 count as "is True".
export function observedExampleKeys(example, status = 'passed') {
  if (!example?.file) return []
  const keys = [exampleKey(example)]
  if (status === 'passed' && example.op === 'is') keys.push(exampleKey({ ...example, op: '==' }))
  return keys.filter(Boolean)
}

function evidence(lines) {
  const blocks = []
  let block
  for (const line of lines) {
    const header = line.match(/^_{3,}\s+(.+?)\s+_{3,}$/)
    if (header) {
      block = { title: header[1] }
      blocks.push(block)
    }
    if (!block) continue
    if (/^={3,}/.test(line)) { block = undefined; continue }
    // In a long traceback only the ">" line failed. Prior assertions shown
    // as source context may have passed, so they are not evidence.
    if (/^\s*>\s*/.test(line)) block.example = exampleFrom(line)
    else if (block.short && /^\s+assert /.test(line)) block.example = exampleFrom(line)
    block.short = /\.py:\d+: in /.test(line)
    const frame = line.match(/^(.+?\.py):(\d+):\s*(\w+Error|in .*?)\s*$/)
    if (frame) {
      block.file = slash(frame[1])
      block.line = Number(frame[2])
      if (!block.short) block.kind = frame[3]
    }
  }
  return blocks
}

// Match both verbose progress and the short summary, once per node per run.
export function parsePytest(text, prefix = '') {
  const out = new Map()
  const lines = text.slice(-MAX_OUTPUT).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n|\r/)
  const blocks = evidence(lines)
  for (let line of lines) {
    if (line.length > 4096) continue
    line = line.trim().replace(/\s+\[\s*\d+%\]\s*$/, '')
    const summary = line.match(/^(FAILED|ERROR|PASSED)\s+(.+?\.py(?:::[\p{L}\p{N}_.:-]+(?:\[.*\])?)?)(?:\s+-\s+(.*))?$/u)
    const progress = !summary && line.match(/^(.+?\.py::\S.*?)(?:\s+)(FAILED|ERROR|PASSED)$/)
    if (!summary && !progress) continue
    const [status, raw, reason] = summary ? summary.slice(1) : [progress[2], progress[1], '']
    const node = safeNodeId(raw, prefix)
    if (!node) continue
    if (status === 'PASSED') {
      if (out.size < MAX_RESULTS && !out.has(node)) out.set(node, { node, status: 'passed' })
      continue
    }
    // A long list of green tests should not crowd failures out of the summary.
    if (out.size >= MAX_RESULTS && !out.has(node)) {
      const pass = [...out.values()].find(r => r.status === 'passed')
      if (!pass) continue
      out.delete(pass.node)
    }
    const label = raw.split('::').slice(1).join('.')
    const matches = blocks.filter(b => b.title === label && (!b.file || slash(raw).split('::')[0] === b.file))
    const block = matches.length === 1 ? matches[0] : null
    const previous = out.get(node)
    const error = errorKind(reason || '') || block?.kind || previous?.error || (status === 'ERROR' ? '运行错误' : '断言失败')
    const example = block?.example || previous?.example
    const location = (!example && status === 'FAILED' && error === 'AssertionError' && block?.line &&
      block.file === slash(raw).split('::')[0]) ? { file: node.split('::')[0], line: block.line } : previous?.location
    out.set(node, {
      node, status: 'failed',
      error, example, ...(location && { location, phase: 'call' }),
    })
  }
  return [...out.values()]
}

export function observedRun(project, exec, result) {
  if (exec.host || result.isError || !['pwsh', 'bash', 'terminal_send'].includes(exec.name)) return []
  const command = exec.arguments?.command ?? exec.arguments?.text ?? ''
  if (!/(?:^|[\s/\\'"])(?:py\.test|pytest)(?:\.exe)?(?=$|[\s'";&|])/i.test(command)) return []
  const value = result.value
  if (value?.kind && value.kind !== 'foreground') return []
  if (value?.timedOut || value?.aborted || value?.sandbox?.denied) return []
  const cwd = value?.cwd || exec.arguments?.workdir || project.root
  const folder = realpathSync.native(path.resolve(project.root, cwd))
  const prefix = relative(project.root, folder)
  const output = typeof value === 'string' ? value
    : [value?.stdout?.text, value?.stderr?.text, value?.output?.text, value?.text].filter(Boolean).join('\n')
      || result.content?.filter(x => x.type === 'text').map(x => x.text).join('\n')
  if (!output) return []
  const rootdir = output.match(/^rootdir:\s+(.+?)\s*$/m)?.[1]
  const base = rootdir && path.isAbsolute(rootdir) ? relative(project.root, realpathSync.native(rootdir)) : prefix
  return parsePytest(output, base)
}
