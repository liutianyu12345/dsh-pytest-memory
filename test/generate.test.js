import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { generate, renderPlan } from '../lib/generate.js'
import { remember } from '../lib/memory.js'
import { parsePytest } from '../lib/pytest.js'
import { fixture, output } from './fixture.js'

const code = `def helper(x):
    if x > 10:
        return 10
    return x


def clip(x: int):
    """Limit at zero.

    >>> clip(6)
    6
    """
    if x < 0:
        return 0
    if x > 100:
        raise ValueError()
    return x
`

test('按变更行选函数，用历史重建输入、文档提供正常值、守卫给出边界', async t => {
  const f = fixture(t)
  const file = 'src/research/metrics.py'
  f.write(file, code)
  remember(f.session(), parsePytest(output + '\nFAILED test_network.py::test_retry - TimeoutError'))
  const plan = await generate(f.session('b'), { file, lines: [13, 16] })
  assert.deepEqual(plan.functions, ['clip'], JSON.stringify(plan.warnings))
  assert.deepEqual(plan.cases.map(c => c.origin), ['history', 'doc', 'guard', 'guard'])
  assert.equal(plan.matches.length, 1)
  assert.equal(plan.matches[0].id, plan.cases[0].ref)
  assert.match(plan.code, /import research\.metrics as subject/)
  assert.match(plan.code, /subject\.clip\(-7\) == 0/)
  assert.match(plan.code, /pytest\.raises\(ValueError\)/)
  assert.ok(!plan.code.includes('helper'))
  assert.ok(!existsSync(path.join(f.root, plan.testFile)))
  assert.match(renderPlan(plan), /含其他会话/)
})

test('预期冲突不输出矛盾测试，接口变化不照搬旧参数', async t => {
  const f = fixture(t), p = f.session()
  remember(p, parsePytest(output))
  f.write('metrics.py', code.replace('clip(6)\n    6', 'clip(-7)\n    1'))
  const conflict = await generate(p, { file: 'metrics.py', symbol: 'clip' })
  assert.match(conflict.warnings.join(), /预期冲突/)
  assert.ok(!conflict.code.includes('clip(-7)'))
  f.write('metrics.py', 'def clip(x, required):\n    return x + required\n')
  const changed = await generate(p, { file: 'metrics.py' })
  assert.equal(changed.code, '')
  assert.equal(changed.matches.length, 1)
})

test('静态分析不会执行顶层代码、doctest 或不可信表达式', async t => {
  const f = fixture(t), p = f.session()
  const marker = path.join(f.root, 'marker')
  const danger = 'open(' + JSON.stringify(marker) + ', "w")'
  f.write('metrics.py', `${danger}
def clip(x):
    """
    >>> clip(${danger})
    123
    """
    return x
`)
  const plan = await generate(p, { file: 'metrics.py' })
  assert.equal(plan.code, '')
  assert.ok(!existsSync(marker))
  assert.equal(plan.warnings.length, 0)
})

test('不读项目外、测试目录、非 Python、超限或链接到项目外的内容', async t => {
  const f = fixture(t), p = f.session()
  f.write('huge.py', ' '.repeat(200 * 1024))
  for (const file of ['../foo.py', 'foo.txt', 'tests/test_x.py', 'huge.py', path.join(f.root, 's.py')]) {
    await assert.rejects(generate(p, { file }))
  }
  try {
    symlinkSync(f.other, path.join(f.root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (err) {
    if (err.code === 'EPERM') return t.diagnostic('操作系统禁止创建测试链接，其余路径检查已执行。')
    throw err
  }
  f.write('alias/escape.py', 'def f(): pass')
  await assert.rejects(generate(p, { file: 'alias/escape.py' }), /项目/)
})

test('语法错误或复杂方法交由当前模型处理，取消会停止生成', async t => {
  const f = fixture(t), p = f.session()
  f.write('metrics.py', 'def broken(: pass')
  const broken = await generate(p, { file: 'metrics.py' })
  assert.match(broken.warnings[0], /解析失败/)
  f.write('metrics.py', 'class Metric:\n    async def score(self): pass\n')
  const method = await generate(p, { file: 'metrics.py' })
  assert.equal(method.code, '')
  assert.match(renderPlan(method), /根据源码/)
  await assert.rejects(generate(p, { file: 'metrics.py', signal: AbortSignal.abort() }), /abort/i)
})
