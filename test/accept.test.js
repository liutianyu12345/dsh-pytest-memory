import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixture.js'
import { accept, acceptanceCommand, acceptanceText, latestAcceptance } from '../lib/accept.js'
import { readContract, validateContract } from '../lib/contract.js'
import { remember, saveAcceptance } from '../lib/memory.js'
import { snapshot, html } from '../lib/panel.js'

process.env.PYTEST_DISABLE_PLUGIN_AUTOLOAD = '1'
const manifest = 'pyfail.accept.json'
const sample = file => readFileSync(new URL('../demo/acceptance/' + file, import.meta.url), 'utf8')
function example(t) {
  const f = fixture(t)
  for (const name of ['scores.py', 'test_scores.py', manifest]) f.write(name, sample(name))
  return f
}

test('验收抓住 pytest 全绿的错误边界，修复后通过，新增文件使快照过期', async t => {
  const f = example(t)
  const source = sample('scores.py')
  f.write('scores.py', source.replace('> 100', '> 101'))
  const broken = await accept(f.session())
  assert.equal(broken.suite.passed, 5)
  assert.equal(broken.code, 1, acceptanceText(broken))
  assert.equal(broken.requirements[0].status, 'failed')
  assert.match(acceptanceText(broken), /未抛出预期异常 ValueError/)
  assert.equal(broken.flows[0].status, 'passed')
  f.write('scores.py', source)
  assert.equal(latestAcceptance(f.session()).stale, true)
  const fixed = await accept(f.session('repair'))
  assert.equal(fixed.code, 0, acceptanceText(fixed))
  assert.equal(fixed.performance[0].samples, 20)
  assert.equal(fixed.flows[0].steps.length, 2)
  assert.equal(snapshot(f.session('other')).acceptance.status, 'passed')
  assert.equal(latestAcceptance(f.session('other', f.other)), null)
  remember(f.session(), [{ node: 'test_scores.py::test_flaky', error: 'AssertionError', status: 'failed' }])
  assert.match(acceptanceText(latestAcceptance(f.session())), /新的失败记录/)
  f.write('added.py', 'def audit(): pass')
  assert.equal(snapshot(f.session()).acceptance.status, 'review')
  const cli = fileURLToPath(new URL('../cli.js', import.meta.url))
  assert.throws(() => execFileSync(process.execPath, ['--no-warnings', cli, 'accept', 'show', '--json'],
    { cwd: f.root, env: { ...process.env, PYTEST_MEMORY_HOME: f.dir }, stdio: 'pipe' }),
  err => err.status === 2 && JSON.parse(err.stdout).stale)
})

test('独立验收执行真实的 WSGI 写入与读取，步骤失败后不运行下游', async t => {
  const f = example(t)
  f.write('service.py', [
    'import json',
    'saved = {}',
    'def app(env, start):',
    '    if env["REQUEST_METHOD"] == "POST":',
    '        saved.update(json.load(env["wsgi.input"]))',
    '        start("201 Created", [])',
    '        return [b"{}"]',
    '    start("200 OK", [])',
    '    return [json.dumps(saved).encode()]',
  ].join('\n'))
  const contract = JSON.parse(sample(manifest))
  const steps = [
    { wsgi: 'service:app', path: '/record', method: 'POST', json: { id: 4 }, status: 201 },
    { wsgi: 'service:app', path: '/record', method: 'GET', status: 200, equals: { id: 4 } },
  ]
  contract.requirements = [{ id: 'IO', title: '保存并取回', flows: [
    { name: '新增', steps }, { name: '错误状态码', steps: [{ ...steps[0], status: 200 }, steps[1]] },
  ] }]
  f.write(manifest, JSON.stringify(contract))
  const report = await accept(f.session())
  assert.equal(report.flows[0].status, 'passed', acceptanceText(report))
  assert.equal(report.flows[1].steps[0].status, 'failed')
  assert.equal(report.flows[1].steps[1].status, 'review')
  assert.equal(report.code, 1)
})

test('历史替代用例脱离本轮测试时，旧的通过记录不能为交付提供证据', async t => {
  const f = example(t), p = f.session()
  const assertion = { fn: 'normalize_score', args: ['-19'], expected: '0', file: 'scores.py' }
  remember(p, [{ node: 'test_old.py::test_lower', status: 'failed', error: 'AssertionError', example: assertion }])
  remember(p, [{ node: 'test_renamed.py::test_bound', status: 'passed', example: assertion }])
  const r = await accept(p)
  assert.equal(r.suite.passed, 5)
  assert.equal(r.code, 2, acceptanceText(r))
  assert.deepEqual(r.regression.nodes, ['test_old.py::test_lower'])
})

test('只扫描不执行，静态检查不泄露凭据，识别空实现、忽略异常、固定返回、模拟数据和不安全配置', async t => {
  const f = fixture(t)
  f.write('bad.py', [
    'raise RuntimeError("never import me")',
    'import requests as http',
    'password = "SAMPLE_PRIVATE_CONTENT"',
    '# TODO finish',
    'def empty_job(): ...',
    'def dummy(x): return 42',
    'def read(): return mock_data()',
    'def work():',
    '    try: run()',
    '    except Exception: pass',
    'http.get("local", verify=False)',
  ].join('\n'))
  const r = await acceptanceCommand(f.session(), 'scan')
  assert.equal(r.code, 1)
  for (const key of ['TLS', 'TODO', 'CREDENTIAL', 'EMPTY', 'SWALLOW', 'MOCK', 'FIXED']) {
    assert.ok(r.data.findings.some(row => row.rule === key), key)
  }
  assert.doesNotMatch(JSON.stringify(r), /SAMPLE_PRIVATE_CONTENT/)
  assert.match(r.text, /bad\.py:11/)
})

test('完整发现包含无关文件，耗时超标、缺失节点和跳过均能阻止放行', async t => {
  const f = example(t)
  const spec = JSON.parse(sample(manifest))
  spec.requirements[0].tests.push('test_missing.py::test_missing')
  spec.performance[0].maxMs = 1
  f.write('scores.py', 'import time\n' + sample('scores.py').replace('    if score >', '    time.sleep(0.005)\n    if score >'))
  f.write('test_extra.py', 'import pytest\n@pytest.mark.skip\ndef test_disabled(): pass\ndef test_other(): assert False')
  f.write(manifest, JSON.stringify(spec))
  const r = await accept(f.session())
  assert.equal(r.status, 'failed')
  assert.equal(r.suite.failed, 1)
  assert.equal(r.suite.skipped, 1)
  assert.equal(r.requirements[0].status, 'review')
  assert.equal(r.performance[0].status, 'failed')
  assert.ok(r.performance[0].p95Ms > 1)
})

test('无配置、空证据和格式错误不能得到通过，初始化保留已有配置', async t => {
  const f = fixture(t), p = f.session()
  assert.equal(readContract(p), null)
  f.write('api.py', 'def echo(a): return a')
  f.write('test_api.py', 'from api import echo\ndef test_echo(): assert echo(1) == 1')
  const bare = await accept(p)
  assert.equal(bare.code, 2)
  assert.match(acceptanceText(bare), /缺少 pyfail.accept.json/)
  await acceptanceCommand(p, 'init')
  assert.deepEqual(readContract(p).requirements, [])
  f.write(manifest, '{')
  assert.match((await acceptanceCommand(p, 'init')).text, /保留原件/)
  const malformed = await accept(p)
  assert.equal(malformed.code, 2)
  assert.match(acceptanceText(malformed), /有效的 JSON/)
  assert.throws(() => validateContract({ version: 1, requirements: [{ id: 'R1', title: 'a', cases: [
    { call: 'foo:f', equals: false, raises: 'ValueError' }] }] }), /raises/)
  assert.throws(() => validateContract({ version: 1, requirements: [{ id: 'R1', title: 'a', cases: [
    { call: '../m:f', equals: 1 }] }] }), /入口格式/)
  assert.throws(() => validateContract({ version: 1, requirements: [{ id: 'R1', title: 'a', cases: [
    { call: 'm:f', args: [{ $ref: 'later' }], equals: 1 }] }] }), /前序步骤/)
  assert.equal(saveAcceptance(p, bare, 'older-run'), false)
  assert.equal(latestAcceptance(p).id, malformed.id)
})

test('入口绑定错误不能冒充预期异常，布尔值不能冒充整数，外部函数不执行，HTML 转义标题', async t => {
  const f = example(t)
  const attack = '</script><script>alert(1)</script>'
  const spec = JSON.parse(sample(manifest))
  spec.requirements = [{ id: 'T', title: attack, cases: [
    { call: 'scores:normalize_score', args: [], raises: 'TypeError' },
    { call: 'scores:normalize_score', args: [1], equals: true },
    { call: 'os:getcwd', equals: 'anything' },
  ] }]
  f.write(manifest, JSON.stringify(spec))
  const r = await accept(f.session())
  assert.deepEqual(r.requirements[0].evidence.map(x => x.status), ['failed', 'failed', 'failed'])
  assert.ok(!html(snapshot(f.session())).includes(attack))
})
