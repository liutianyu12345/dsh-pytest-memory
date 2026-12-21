import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fixture, output } from './fixture.js'
import { impact, run, runText } from '../lib/runner.js'
import { diagnose, warnings, qualityHints } from '../lib/advice.js'
import { generate } from '../lib/generate.js'
import { history, measurements, remember } from '../lib/memory.js'
import { parsePytest } from '../lib/pytest.js'
import { html, snapshot } from '../lib/panel.js'

process.env.PYTEST_DISABLE_PLUGIN_AUTOLOAD = '1'
const file = 'gate.py'
const code = 'def allowed(age):\n    if age >= 18:\n        return True\n    return False\n\ndef untouched(n):\n    return n\n'
const tests = 'from gate import allowed\n\ndef test_adult():\n    assert allowed(25) is True\n'

test('Git 暂存区、未暂存、新文件、传递导入和保守回退', async t => {
  const f = fixture(t), p = f.session()
  const git = (...args) => execFileSync('git', args, { cwd: f.root, windowsHide: true, stdio: 'pipe' })
  git('init', '-q')
  f.write('src/lib/base.py', 'def number(): return 1')
  f.write('src/lib/service.py', 'from .base import number')
  f.write('tests/test_api.py', 'from lib.service import number\ndef test_value(): assert number() == 1')
  f.write('tests/test_other.py', 'def test_other(): pass')
  git('add', '.')
  git('-c', 'user.name=Local test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
  f.write('src/lib/base.py', 'def number(): return 2')
  for (const staged of [false, true]) {
    if (staged) git('add', 'src/lib/base.py')
    const plan = await impact(p)
    assert.match(plan.origin,/Git/)
    assert.deepEqual(plan.tests.map(test => test.file), ['tests/test_api.py'])
    assert.match(plan.tests[0].reason, /service\.py/)
  }
  f.write('tests/test_new.py', 'def test_added(): pass')
  assert.equal((await impact(p)).tests.length, 2)
  f.write('tests/conftest.py', '')
  assert.equal((await impact(p)).tests.length, 3)
  assert.match((await impact(p)).fallback, /公共配置/)
})

test('类型、阶段与异常位置区分环境、测试配置、实现及断言，预警可以跨模块触发', t => {
  const f = fixture(t)
  const location = { file: 'test_metrics.py', line: 8 }
  for (const [record, label] of [
    [{ error:'ModuleNotFoundError', phase:'collect' },'环境或依赖'],
    [{ error:'FixtureLookupError', phase:'setup' },'测试配置'],
    [{ error:'AssertionError', phase:'call' },'断言不符'],
    [{ error:'TypeError', location },'测试代码疑点'],
    [{ error:'ZeroDivisionError', location:{ file:'metrics.py', line:5 } },'实现疑点'],
  ]) assert.equal(diagnose(record).category, label)
  remember(f.session(), parsePytest('FAILED tests/test_old.py::test_x - ZeroDivisionError: private'))
  f.write('statistics.py','def mean(values):\n    return sum(values) / len(values)')
  const hits = warnings(f.session('B'), 'statistics.py')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].reason, '除数为零')
  f.write('different.py', 'def label(): return 0')
  assert.deepEqual(warnings(f.session('C'), 'different.py'), [])
})

test('真实覆盖测量识别首次调用、漏测函数、缺失分支和源码过期', async t => {
  const f = fixture(t), p = f.session()
  f.write(file, code)
  f.write('test_gate.py', tests)
  f.write('test_unrelated.py', 'def test_ignore(): assert False')
  const result = await run(p, 'cover', { file })
  assert.equal(result.passed, 1, runText(result))
  assert.equal(result.failed, 0)
  assert.equal(result.coverage.edges, 1)
  assert.equal(result.coverage.branches, 2)
  const [c] = result.coverage.files
  assert.ok(c.missing.includes(4))
  assert.deepEqual(c.branchGaps, [2])
  assert.deepEqual(c.uncalled.map(item => item.name), ['untouched'])
  assert.match(qualityHints(p, file, code).join(), /分支/)
  const supplement = await generate(p, { file })
  assert.match(supplement.code, /subject\.allowed\(17\) is False/)
  assert.ok(supplement.cases.some(c => c.origin === 'coverage'))
  const before = snapshot(p)
  assert.equal(before.coverage.files[0].stale, false)
  f.write(file, code + '\n')
  assert.equal(snapshot(p).coverage.files[0].stale, true)
  assert.match(qualityHints(p, file, code + '\n').join(), /已更新/)
})

test('变异只在副本执行，补齐等号边界后可识别，变异失败不污染记忆', async t => {
  const f = fixture(t), p = f.session()
  f.write(file, code)
  f.write('test_gate.py', tests)
  const first = await run(p, 'mutate', { file })
  assert.equal(first.mutation.variants[0].status, 'survived', runText(first))
  assert.match(runText(first), /等于 18/)
  const draft = await generate(p,{file})
  assert.match(draft.gaps.join(''), /未被测试识别/)
  assert.ok(draft.cases.some(c => c.origin === 'mutation' && c.args[0] === '18'))
  f.write('test_gate.py', tests + '\ndef test_boundary():\n    assert allowed(18) is True\n')
  const second = await run(p, 'mutate', { file })
  assert.equal(second.mutation.variants[0].status, 'killed', runText(second))
  assert.equal(readFileSync(path.join(f.root,file),'utf8'),code)
  assert.equal(history(p).length,0)
  assert.equal(measurements(p).runs.length,2)
})

test('红色基线阻止变异，真实错误进入另一会话并记录修复', async t => {
  const f = fixture(t), p = f.session()
  f.write(file, code)
  f.write('test_gate.py', tests.replace('25','15'))
  const bad = await run(p,'mutate',{ file })
  assert.ok(bad.mutation.blocked)
  assert.equal(bad.mutation.variants.length, 0)
  assert.equal(history(p).length, 0)
  await run(p, 'run', { file })
  const next = f.session('next'), [row] = history(next)
  assert.ok(row.otherSession)
  assert.equal(row.phase, 'call')
  assert.equal(row.error, 'AssertionError')
  assert.equal(row.location.file,'test_gate.py')
  f.write(file, code.replace('>= 18', '>= 15'))
  await run(next,'run',{ file })
  assert.equal(measurements(next).runs[0].fixed, 1)
  assert.equal(history(next)[0].status,'passed')
})

test('拒绝超出项目路径，HTML 导出隔离标签且空状态不伪造指标', async t => {
  const f = fixture(t), p = f.session()
  await assert.rejects(impact(p,{ file:'../other/evil.py' }), /相对路径/)
  await assert.rejects(run(p,'mutate',{}),/指定变异目标/)
  const data = snapshot(p)
  assert.deepEqual(data.runs, [])
  assert.equal(data.coverage,null)
  const attack = '</script><script>alert(1)</script>'
  data.project = attack
  assert.ok(!html(data).includes(attack))
  remember(p, parsePytest(output))
  assert.equal(snapshot(p).rows.length,1)
})
