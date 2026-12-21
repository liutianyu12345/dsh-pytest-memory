import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readProjectFile } from './project.js'
import { MANIFEST } from './scan.js'
import { safeNodeId } from './pytest.js'

const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,47}$/
const target = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*:[A-Za-z]\w*$/

function requireValue(ok, where, message) {
  if (!ok) throw new Error(MANIFEST + ' · ' + where + ' · ' + message)
}

function fields(item, allowed, where) {
  requireValue(isMap(item), where, '需要 JSON 对象')
  const unknown = Object.keys(item).find(key => !allowed.includes(key))
  requireValue(unknown === undefined, where, '存在未支持的字段，请核对配置格式')
}

function array(item, key, limit, where) {
  const list = has(item, key) ? item[key] : []
  requireValue(Array.isArray(list) && list.length <= limit, where, key + ' 需要数组，最多 ' + limit + ' 项')
  return list
}

function label(value, where) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= 120 && !/[\x00-\x1f]/.test(value),
    where, '名称或需求说明必须是 1 至 120 字的单行文本')
}

function validateData(value, names, where, depth = 0) {
  requireValue(depth <= 16, where, '参数嵌套过深')
  if (isMap(value) && has(value, '$ref')) {
    const ref = value.$ref
    requireValue(Object.keys(value).length === 1 && typeof ref === 'string' && ref.length <= 120 &&
      /^[A-Za-z]\w*(?:\.[\w-]+)*$/.test(ref) && names.has(ref.split('.')[0]), where, '只能引用已保存的前序步骤')
    return
  }
  if (typeof value === 'number') {
    requireValue(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)), where, '数字超出可精确表示的范围')
  }
  if (isMap(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) validateData(child, names, where, depth + 1)
  }
}

function validateStep(step, where, { names, last, timed } = {}) {
  const flow = Boolean(names)
  const http = flow && isMap(step) && has(step, 'wsgi')
  const keys = http ? ['wsgi', 'method', 'path', 'json', 'status', 'equals'] : ['call', 'args', 'kwargs', 'equals', 'raises']
  if (flow) keys.push('save')
  if (!flow) keys.push('name')
  if (timed) keys.push('maxMs')
  fields(step, keys, where)
  const entry = http ? step.wsgi : step.call
  requireValue(typeof entry === 'string' && entry.length <= 180 && target.test(entry), where, '入口格式为 module:function')
  if (http) {
    requireValue(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(step.method) && typeof step.path === 'string' &&
      /^\/(?!\/)[^\s\\#]*$/.test(step.path) && Number.isInteger(step.status) && step.status >= 100 && step.status < 600,
      where, 'WSGI 需要 method、本地路径 path 和预期状态码 status')
  } else {
    array(step, 'args', 64, where)
    requireValue(!has(step, 'kwargs') || isMap(step.kwargs), where, 'kwargs 需要对象')
    if (has(step, 'raises')) {
      requireValue(typeof step.raises === 'string' && identifier.test(step.raises) && !has(step, 'equals') &&
        !has(step, 'save') && !timed, where, 'raises 需要异常类名，不能和 equals、save 或性能测试组合')
    }
  }
  requireValue(http || has(step, 'equals') || has(step, 'raises') || (flow && !last && has(step, 'save')),
    where, '需要 equals 或 raises 作为独立验收依据')
  if (timed || has(step, 'name')) label(step.name, where)
  if (timed) {
    requireValue(Number.isFinite(step.maxMs) && step.maxMs > 0, where, '请给出正数 maxMs')
  }
  validateData(step, names || new Set(), where)
  if (has(step, 'save')) {
    requireValue(typeof step.save === 'string' && identifier.test(step.save) && !names.has(step.save),
      where, 'save 需要唯一的英文变量名')
    names.add(step.save)
  }
}

export function validateContract(data) {
  fields(data, ['version', 'requirements', 'performance'], '根节点')
  requireValue(data.version === 1, 'version', '支持版本 1')
  const requirements = array(data, 'requirements', 60, '根节点')
  const performance = array(data, 'performance', 10, '根节点')
  const ids = new Set()
  let jobs = performance.length
  for (const [index, item] of requirements.entries()) {
    const where = 'requirements[' + index + ']'
    fields(item, ['id', 'title', 'cases', 'tests', 'flows'], where)
    requireValue(typeof item.id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(item.id) &&
      !ids.has(item.id), where, 'id 需唯一且仅含字母、数字、点、下划线或短横线')
    ids.add(item.id)
    label(item.title, where)
    for (const node of array(item, 'tests', 30, where)) {
      requireValue(typeof node === 'string' && node.includes('::') && safeNodeId(node) === node,
        where, 'tests 需指定完整的项目相对 pytest 用例标识')
    }
    for (const [i, step] of array(item, 'cases', 30, where).entries()) {
      validateStep(step, item.id + '.cases[' + i + ']')
      jobs++
    }
    for (const [i, flow] of array(item, 'flows', 10, where).entries()) {
      const name = item.id + '.flows[' + i + ']'
      fields(flow, ['name', 'steps'], name)
      label(flow.name, name)
      const steps = array(flow, 'steps', 20, name)
      requireValue(steps.length >= 2, name, '业务流程至少需要两个步骤')
      const names = new Set()
      steps.forEach((step, j) => validateStep(step, name + '.steps[' + j + ']', { names, last: j === steps.length - 1 }))
      jobs++
    }
  }
  performance.forEach((step, i) => validateStep(step, 'performance[' + i + ']', { timed: true }))
  requireValue(jobs <= 120, '根节点', '独立用例、流程和性能项合计最多 120 项')
  return { requirements, performance }
}

export function readContract(p) {
  let raw
  try { raw = readProjectFile(p.root, MANIFEST, 128 * 1024) }
  catch (err) {
    if (err.code === 'ENOENT') return null
    throw new Error('无法读取 ' + MANIFEST + '，请确认它是项目内不超过 128 KiB 的普通文件。')
  }
  let parsed
  try { parsed = JSON.parse(raw) }
  catch { throw new Error(MANIFEST + ' 不是有效的 JSON，请检查引号与逗号。') }
  return validateContract(parsed)
}

export async function initContract(p) {
  const blank = { version: 1, requirements: [], performance: [] }
  try {
    await writeFile(path.join(p.root, MANIFEST), JSON.stringify(blank, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } catch (err) {
    if (err.code === 'EEXIST') return MANIFEST + ' 已存在，已保留原件。'
    throw err
  }
  return '已创建 ' + MANIFEST + '。请让 DeepSeek 按原始需求填写 requirements、flows 和 performance，再核对预期并运行 /pyfail accept。'
}
