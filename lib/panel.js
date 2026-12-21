import { readFileSync } from 'node:fs'
import path from 'node:path'
import { history, measurements } from './memory.js'
import { diagnose, warnings } from './advice.js'
import { hash, readProjectFile } from './project.js'
import { latestAcceptance } from './accept.js'

export function snapshot(p, alerts = []) {
  const rows = history(p)
  const { runs, coverage, mutation, acceptance } = measurements(p)
  if (!alerts.length && coverage && rows.length) {
    alerts = coverage.files.slice(0, 12).flatMap(f => {
      try { return warnings(p, f.file, undefined, rows) } catch { return [] }
    })
  }
  const stale = item => {
    try { return hash(readProjectFile(p.root, item.file, 512 * 1024)) !== item.digest }
    catch { return true }
  }
  const counts = { total: rows.length, failed: rows.filter(r => r.status === 'failed').length,
    fixed: rows.filter(r => r.status === 'passed').length }
  return {
    project: path.basename(p.root), time: new Date().toISOString(), counts,
    acceptance: latestAcceptance(p, acceptance),
    rows: rows.slice(0, 100).map(r => ({ id: r.id, node: r.node, status: r.status, error: r.error, count: r.count,
      at: r.lastSeen, other: r.otherSession, verifiedBy: r.verifiedBy, ...diagnose(r) })),
    runs: runs.slice(0, 16).reverse(), alerts: alerts.slice(0, 20),
    coverage: coverage && { ...coverage, files: coverage.files.map(f => ({ ...f, stale: stale(f) })) },
    mutation: mutation && { ...mutation, stale: stale(mutation) },
  }
}

export function panelText(data) {
  const { failed, fixed } = data.counts
  return `回归簿 · ${data.project} · 上次失败 ${failed} · 已复测通过 ${fixed}\nPYTEST_MEMORY_PANEL_V2\n` + JSON.stringify(data)
}

export function html(data) {
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const safe = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<title>回归簿 · pytest 测试报告</title>
<style>body{margin:0;background:#f3f5f6}main{max-width:1110px;margin:34px auto;padding:0 24px}@media(prefers-color-scheme:dark){body{background:#10191f}}@media(max-width:660px){main{margin:8px auto;padding:0 6px}}@media print{body{background:white}main{margin:0;padding:0}}</style></head>
<body><main id="pyfail-panel"></main><script type="application/json" id="pyfail-data">${safe}</script>
<script>${client}</script></body></html>`
}
