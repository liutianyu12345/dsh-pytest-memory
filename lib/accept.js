import { randomUUID } from 'node:crypto'
import { history, measurements, saveAcceptance } from './memory.js'
import { auditResults } from './regression.js'
import { fullSuite, testPython, worker } from './runner.js'
import { collectSources, MANIFEST, scan, scanText } from './scan.js'
import { initContract, readContract } from './contract.js'

const labels = { passed: '通过', review: '待确认', failed: '验收失败' }
const exitCodes = { passed: 0, review: 2, failed: 1 }

function combine(checks) {
  if (checks.some(item => item.status === 'failed')) return 'failed'
  return checks.length && checks.every(item => item.status === 'passed') ? 'passed' : 'review'
}

function finish(report, status) {
  return { ...report, status, verdict: labels[status], code: exitCodes[status] }
}

function assessSuite(result, report, p) {
  const { rows, ...summary } = result
  const failed = rows.filter(row => row.status === 'failed')
  report.suite = { ...summary, failures: failed.slice(0, 25).map(r => r.node) }
  if (failed.length || summary.failed || summary.collectionErrors || result.code === 1) {
    report.blocks.push('pytest 测试或收集失败')
  } else if (result.code !== 0 || !summary.passed) {
    report.pending.push(result.code === 5 ? 'pytest 未收集到测试' : 'pytest 未完成有效运行')
  }
  if (summary.skipped || summary.deselected || summary.unexpected || summary.limited) {
    report.pending.push('pytest 有跳过、未选中、意外通过或记录不完整的用例')
  }
  const saved = history(p)
  // A replay link from a prior session identifies the old replacement. Only
  // evidence from this suite can satisfy the current delivery check.
  const checks = saved.filter(row => row.example?.file).map(row => ({ ...row, verifiedBy: undefined }))
  auditResults(checks, rows)
  const verified = new Set(checks.filter(row => row.verifiedBy).map(row => row.node))
  const current = new Set(rows.filter(r => r.status === 'passed').map(r => r.node))
  const unresolved = saved.filter(row => row.status !== 'passed' ||
    (row.example?.file ? !verified.has(row.node) : !current.has(row.node)))
  report.regression = { total: saved.length, unresolved: unresolved.length, nodes: unresolved.slice(0, 20).map(r => r.node) }
  if (unresolved.length) report.pending.push('有 ' + unresolved.length + ' 条历史用例缺少本轮通过证据')
  return new Map(rows.map(r => [r.node, r.status]))
}

function stepName(step) {
  return step.call || step.wsgi + ' · ' + step.method
}

async function job(p, steps, signal, deadline) {
  const remaining = deadline - Date.now()
  const unverified = message => steps.map(step => ({ name: stepName(step), status: 'review', message }))
  if (remaining <= 0) return unverified('本轮执行时间已达上限')
  const timeout = AbortSignal.timeout(Math.min(remaining, 15000))
  const stop = signal ? AbortSignal.any([timeout, signal]) : timeout
  try {
    const output = await worker(testPython(p.root), 'accept.py', { steps }, p.root, stop)
    if (!Array.isArray(output) || output.length !== steps.length ||
        output.some(r => !['passed', 'review', 'failed'].includes(r?.status))) {
      return unverified('执行器返回的步骤记录不完整')
    }
    return output.map((r, i) => ({ ...r, name: stepName(steps[i]) }))
  } catch {
    signal?.throwIfAborted()
    return unverified(timeout.aborted ? '单项执行超时或达到总时限' : '执行器异常退出，请核对项目和解释器')
  }
}

async function evaluate(p, spec, testResults, report, signal) {
  const deadline = Date.now() + 90000
  for (const item of spec.requirements) {
    const evidence = []
    for (const node of item.tests || []) {
      const status = testResults.get(node) || 'review'
      evidence.push({ name: node, status, message: status === 'review' ? '本轮缺少该测试结果' : 'pytest' })
    }
    for (const [index, step] of (item.cases || []).entries()) {
      const [outcome] = await job(p, [step], signal, deadline)
      const name = (step.name || '用例 ' + (index + 1)) + ' · ' + outcome.name
      evidence.push({ ...outcome, name })
    }
    for (const flow of item.flows || []) {
      const steps = await job(p, flow.steps, signal, deadline)
      const status = combine(steps)
      report.flows.push({ id: item.id, name: flow.name, status, steps })
      evidence.push({ name: flow.name, status, message: '业务流程' })
    }
    if (!item.cases?.length && !item.flows?.length) {
      evidence.push({ name: '独立验收', status: 'review', message: '缺少按原始需求定义的用例或流程' })
    }
    report.requirements.push({ id: item.id, title: item.title, evidence, status: combine(evidence) })
  }
  for (const step of spec.performance) {
    const [outcome] = await job(p, [step], signal, deadline)
    report.performance.push({ ...outcome, name: step.name, maxMs: step.maxMs })
  }
  for (const item of [...report.requirements, ...report.performance]) {
    if (item.status === 'passed') continue
    const label = item.id ? '需求 ' + item.id : '性能 · ' + item.name
    if (item.status === 'failed') report.blocks.push(label + ' 未达标')
    else report.pending.push(label + ' 缺少有效证据')
  }
  if (!report.requirements.length) report.pending.push('缺少原始需求清单')
  if (!report.flows.length) report.pending.push('缺少多步业务流程')
  if (!report.performance.length) report.pending.push('缺少性能样本或耗时预算')
}

export async function accept(p, signal) {
  const started = Date.now()
  const report = { id: randomUUID(), at: new Date(started).toISOString(), blocks: [], pending: [],
    requirements: [], flows: [], performance: [] }
  saveAcceptance(p, finish({ ...report, pending: ['本次验收尚未完成'] }, 'review'))
  try {
    const scope = collectSources(p.root)
    report.digest = scope.digest
    let spec
    try { spec = readContract(p) }
    catch (err) { report.pending.push(err.message) }
    if (!spec && !report.pending.length) report.pending.push('缺少 ' + MANIFEST + '，可用 /pyfail accept init 创建')
    try {
      report.scan = await scan(p, signal, scope)
      const { counts, failed, issues } = report.scan
      if (failed) report.blocks.push('静态检查发现 ' + failed + ' 项阻塞问题')
      if (issues.length || counts.quality + counts.security + counts.scope > failed) {
        report.pending.push('静态检查有待复核项或未覆盖的文件')
      }
    } catch {
      signal?.throwIfAborted()
      report.pending.push('静态检查未完成，请核对 Python 解释器')
    }
    let results = new Map()
    try {
      const suite = await fullSuite(p, signal)
      results = assessSuite(suite, report, p)
    } catch {
      signal?.throwIfAborted()
      report.pending.push('完整 pytest 未完成，请检查解释器、pytest 安装和运行时限')
    }
    if (spec) await evaluate(p, spec, results, report, signal)
    const end = collectSources(p.root)
    if (scope.digest !== end.digest || end.issues.length) {
      report.pending.push('运行期间项目发生变化或扫描不完整，需核对后重测')
    }
    signal?.throwIfAborted()
  } catch {
    report.pending.push(signal?.aborted ? '本轮已取消' : '验收中断，无法确认全部结果')
  }
  report.ms = Date.now() - started
  const result = finish(report, report.blocks.length ? 'failed' : report.pending.length ? 'review' : 'passed')
  if (!saveAcceptance(p, result, report.id)) {
    return finish({ ...result, pending: [...result.pending, '已有更新的验收任务，请查看最新结果'] },
      result.status === 'failed' ? 'failed' : 'review')
  }
  return result
}

export function latestAcceptance(p, report = measurements(p).acceptance) {
  if (!report?.digest) return report
  const scope = collectSources(p.root)
  const pending = []
  if (report.invalidated) pending.push('上次验收后发现新的失败记录，请重新验收。')
  if (scope.digest !== report.digest) pending.push('上次验收后源码、测试或配置已变化，请重测。')
  if (scope.issues.length && report.status === 'passed') pending.push('当前扫描不完整，请核实检查范围。')
  if (!pending.length) return report
  return finish({ ...report, stale: true, pending: [...pending, ...report.pending] }, 'review')
}

export function acceptanceText(report) {
  if (!report) return '暂无交付验收报告。请核对 pyfail.accept.json 后运行 /pyfail accept。'
  const done = items => items.filter(item => item.status === 'passed').length + '/' + items.length
  const lines = ['交付验收 · ' + report.verdict + (report.stale ? '（历史快照）' : '') + ' · ' + report.at,
    '需求 ' + done(report.requirements) + ' 通过 · 流程 ' + done(report.flows) + ' 通过 · 性能 ' + done(report.performance) + ' 达标']
  if (report.suite) {
    const s = report.suite
    lines.push('pytest 全量收集 · ' + s.passed + ' 通过 · ' + s.failed + ' 失败 · ' + s.skipped + ' 跳过 · ' +
      s.deselected + ' 未选中 · ' + s.unexpected + ' 意外通过')
    lines.push(...s.failures.map(node => '  失败 · ' + node))
  }
  if (report.regression) {
    const r = report.regression
    lines.push('历史复测 · ' + (r.total - r.unresolved) + '/' + r.total + ' 已验证', ...r.nodes.map(n => '  待核验 · ' + n))
  }
  for (const block of report.blocks) lines.push('阻塞 · ' + block)
  for (const note of report.pending) lines.push('待确认 · ' + note)
  for (const item of report.requirements) {
    lines.push('[' + labels[item.status] + '] ' + item.id + ' · ' + item.title)
    for (const check of item.evidence) lines.push('  ' + check.name + ' · ' + labels[check.status] + ' · ' + check.message)
  }
  for (const flow of report.flows) {
    lines.push('流程 ' + flow.id + ' · ' + flow.name)
    flow.steps.forEach((step, i) => lines.push('  ' + (i + 1) + '. ' + step.name + ' · ' + step.message))
  }
  for (const perf of report.performance) {
    const timing = perf.p95Ms == null ? '无有效样本' : 'P95 ' + perf.p95Ms.toFixed(4) + ' ms'
    lines.push('性能 · ' + perf.name + ' · ' + timing + ' · 预算 ' + perf.maxMs + ' ms · ' + perf.message)
  }
  if (report.scan) lines.push(scanText(report.scan))
  return lines.join('\n')
}

export async function acceptanceCommand(p, action, signal) {
  if (action === 'init') return { text: await initContract(p), code: 0 }
  if (action === 'scan') {
    const data = await scan(p, signal)
    const code = data.failed ? 1 : data.issues.length || data.findings.length ? 2 : 0
    return { text: scanText(data), code, data }
  }
  if (action && action !== 'show') throw new Error('请使用 /pyfail accept [init | scan | show]')
  const data = action === 'show' ? latestAcceptance(p) : await accept(p, signal)
  return { text: acceptanceText(data), code: data?.code ?? 2, data }
}
