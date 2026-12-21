import path from 'node:path'
import { hash, readProjectFile } from './project.js'
import { history, measurements } from './memory.js'

const categories = [
  [/ModuleNotFoundError|ImportError|DistributionNotFound|PermissionError|ConnectionError|TimeoutError|OSError|FileNotFoundError/,
    '环境或依赖', '核对测试解释器、依赖版本、工作目录和外部资源，先复现环境再改代码。'],
  [/FixtureLookupError|ScopeMismatch|ParameterSet|PytestUnhandled|CollectionError/,
    '测试配置', '检查 conftest.py、fixture 名称及作用域、参数化声明和插件是否加载。'],
  [/AssertionError|断言失败|未抛出|^Failed$/,
    '断言不符', '先用需求或独立样例核对预期，再对照实际返回值。仅凭断言失败无法确定是实现还是测试有误。'],
]
const riskPatterns = [
  [/ZeroDivisionError/, /\/(?![/*])|%/, '除数为零', '用空集合和零分母检查返回值或预期异常。'],
  [/IndexError/, /\[\s*-?\d+\s*\]/, '索引越界', '增加空序列、单元素和恰好越界的输入。'],
  [/KeyError/, /\[[^\]\n]+\]/, '键缺失', '检查缺少必填字段和空映射的情况。'],
  [/AttributeError|TypeError/, /\.\w+\(|\bNone\b/, '空值或类型不符', '覆盖 None、错误类型和有效对象。'],
  [/ValueError/, /\b(?:int|float|parse|strptime)\s*\(/, '输入格式', '检查空字符串、非法格式和有效边界。'],
  [/OverflowError/, /\*\*|\bexp\(/, '数值溢出', '覆盖极大数、极小数及精度边界。'],
]

export function diagnose(row) {
  const at = row.location
  const evidence = [({ collect: '收集', setup: '准备', call: '执行', teardown: '清理' })[row.phase],
    at && at.file + ':' + at.line, row.error].filter(Boolean).join(' · ')
  const result = (category, action) => ({ category, action, evidence })
  if (row.error === 'pytest 缓存') return result('证据不足', '缓存只提供用例名，请复测获取失败阶段和异常。')
  if (categories[0][0].test(row.error)) return result(...categories[0].slice(1))
  if (['setup', 'teardown'].includes(row.phase)) return result('测试配置', '优先排查 fixture 的准备或清理步骤，检查资源生命周期和共享状态。')
  if (row.phase === 'collect') return result('收集失败', '检查模块可导入性、装饰器、语法和测试发现规则。')
  for (const [pattern, category, action] of categories.slice(1)) {
    if (pattern.test(row.error)) return result(category, action)
  }
  const pattern = riskPatterns.find(([kind]) => kind.test(row.error))
  if (at?.file && /(^|\/)(?:tests?\/|test_|check_|conftest\.py)|_test\.py$/i.test(at.file)) {
    return result('测试代码疑点', '最近的异常位置在测试侧。核对输入准备、模拟对象及调用签名，再单独复现。')
  }
  if (at?.file || pattern) return result('实现疑点', pattern?.[3] || '在异常行检查参数约束和分支条件，先补最小复现用例。')
  return result('证据不足', '使用 /pyfail run 取得结构化失败阶段和代码位置。')
}

export function diagnostics(rows) {
  return rows.slice(0, 16).map(r => {
    const d = diagnose(r)
    return `[${d.category}] ${r.node}${r.status === 'passed' ? '（已通过）' : ''}\n${d.evidence}\n${d.action}`
  }).join('\n\n') || '未找到需要诊断的失败记录。'
}

export function relevant(rows, file, symbols) {
  const stem = path.posix.basename(file, '.py')
  const hits = []
  for (const row of rows) {
    if (row.example?.file && row.example.file !== file) continue
    const [testPath, ...parts] = row.node.split('::')
    const testStem = path.posix.basename(testPath, '.py').replace(/^(test|check)_/, '').replace(/_test$/, '')
    const testName = (parts.at(-1) || '').split('[')[0]
    const fn = symbols.find(name => row.example?.fn === name)
    const nameMatch = symbols.find(name => ('_' + testName + '_').includes('_' + name + '_'))
    const sameModule = stem !== '__init__' && (testStem === stem || path.posix.basename(path.posix.dirname(testPath)) === stem)
    const exact = row.location?.file === file
    const score = (exact ? 20 : 0) + (fn ? 12 : 0) + (nameMatch ? 7 : 0) + (sameModule ? 5 : 0)
    if (score) hits.push({ ...row, score, reason: exact ? '历史异常位于此文件' : fn ? '断言调用 ' + fn : nameMatch ? '用例名包含 ' + nameMatch : '测试模块同名' })
  }
  return hits.sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed')
    || b.score - a.score || b.lastFailed.localeCompare(a.lastFailed)).slice(0, 12)
}

export function warnings(project, file, lines, rows = history(project)) {
  const source = readProjectFile(project.root, file)
  const scope = lines ? source.split('\n').slice(Math.max(0, lines[0] - 1), lines[1]).join('\n') : source
  const symbols = [...source.matchAll(/^\s*(?:async\s+)?def\s+(\w+)\s*\(/gm)].map(m => m[1])
  const local = new Map(relevant(rows, file, symbols).map(row => [row.id, row]))
  const hits = []
  for (const row of rows) {
    const risk = riskPatterns.find(([err, usage]) => err.test(row.error) && usage.test(scope))
    const match = local.get(row.id)
    if (!risk && !match) continue
    hits.push({ node: row.node, file, id: row.id, error: row.error, count: row.count, status: row.status,
      reason: risk?.[2] || match.reason, action: risk?.[3] || diagnose(row).action,
      score: (match?.score || 0) + (risk ? 15 : 0) + (row.status === 'failed' ? 3 : 0) })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 8)
}

export function warningText(rows) {
  return rows.map(r => `${r.file} · ${r.reason}（历史 ${r.error}，观测 ${r.count} 次）\n${r.node} · ${r.action}`).join('\n\n')
    || '暂未发现与改动匹配的历史风险。'
}

export function guidance(p, file, source) {
  const { coverage, mutation } = measurements(p)
  const data = coverage?.files.find(f => f.file === file)
  const mut = mutation?.file === file ? mutation : null
  const digest = hash(source)
  const hints = [], probes = []
  if (data && data.digest === digest) {
    for (const line of data.branchGaps) probes.push({ line, origin: 'coverage' })
    if (data.missing.length) hints.push('未执行行 ' + data.missing.join('、'))
    if (data.branchGaps.length) hints.push('未覆盖的分支位于 ' + data.branchGaps.join('、') + ' 行，请覆盖条件两侧。')
    if (data.uncalled.length) hints.push('尚未调用 ' + data.uncalled.map(f => f.name).join('、'))
  }
  if (mut && mut.digest === digest) {
    for (const v of mut.variants.filter(v => v.status === 'survived')) {
      hints.push(`第 ${v.line} 行 ${v.old} → ${v.new} 未被测试识别。${v.hint}`)
      if (v.boundary != null) probes.unshift({ line: v.line, origin: 'mutation' })
    }
  }
  if ([data, mut].some(v => v && v.digest !== digest)) hints.push('上次测量后代码已更新，请重新运行覆盖率或变异测试。')
  return { hints, probes }
}

export function qualityHints(p, file, source) {
  return guidance(p, file, source).hints
}
