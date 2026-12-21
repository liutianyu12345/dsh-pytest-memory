import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { unlinkSync } from 'node:fs'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import Skills from '@deepseek-ai/dsh-skill'
import Commands from '@deepseek-ai/dsh-commands'
import * as Plugin from '../index.js'
import { fixture, output } from '../test/fixture.js'
import { testPython } from '../lib/runner.js'
import { history } from '../lib/memory.js'

async function mount(t, f) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  // Only the session state, working directory and shell/edit bodies are fixtures.
  // The registry, argument validation, result dispatch and prompt assembly are DSH.
  ctx.provide('sessionProjections', { async register() {
    return { stateOf: () => ({ sections: [], complete: false, needsRebuild: false }) }
  } })
  ctx.provide('workingDirectory', { get: session => session.cwd })
  for (const plugin of [SystemPrompt, Tools, Native, Skills, Commands]) await ctx.plugin(plugin)
  const fiber = ctx.plugin(Plugin)
  await fiber
  const paths = ['pytest_generate', 'pytest_plan', 'pytest_recall', 'pytest_review']
  assert.deepEqual(ctx.tools.getAll().map(t => t.name).sort(), paths)
  const register = (name, properties, value, schema = { type: 'string' }) => {
    ctx.tools.register({
      name, description: 'Fixture ' + name,
      parameters: { type: 'object', properties, additionalProperties: false },
      output: { schema, render: (_, output) => [{ type: 'text', text: output.stdout?.text ?? output }] },
      async execute(args) { return typeof value === 'function' ? value(args) : value },
    })
  }
  register('bash', { command: { type: 'string' } }, output)
  register('edit', { file_path: { type: 'string' } }, 'OK')
  register('pwsh', { command: { type: 'string' } }, () => {
    const result = spawnSync(testPython(f.root), ['-B', '-m', 'pytest', '-v', '--color=no', '-p', 'no:cacheprovider'],
      { cwd: f.root, encoding: 'utf8', timeout: 10000, env: { ...process.env, PYTEST_DISABLE_PLUGIN_AUTOLOAD: '1' } })
    if (result.error) throw result.error
    return { kind: 'foreground', exitCode: result.status, cwd: f.root, stdout: { text: result.stdout } }
  }, { type: 'object', additionalProperties: true, properties: {} })
  let count = 0
  const agent = (id, cwd = f.root) => ({ session: { id, cwd } })
  const call = async (agent, name, args = {}) => {
    const response = await ctx.tools.execute({
      agent, calls: [{ id: 'call' + ++count, type: 'tool-call', name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
    })
    const { result } = response.results[0]
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.value
  }
  return { ctx, fiber, agent, call }
}

test('Harness 原生注册 → shell 结果 → 跨会话召回 → 修改提醒 → 草稿 → 卸载', async t => {
  const f = fixture(t)
  const oldHome = process.env.PYTEST_MEMORY_HOME
  process.env.PYTEST_MEMORY_HOME = f.dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.PYTEST_MEMORY_HOME
    else process.env.PYTEST_MEMORY_HOME = oldHome
  })
  f.write('metrics.py', 'def clip(x):\n    if x < 0:\n        return 0\n    return x\n')
  const { ctx, fiber, agent, call } = await mount(t, f)
  const a = agent('A'), b = agent('B'), c = agent('C', f.other)
  const cmd = ctx.commands.find(b, 'pyfail')
  assert.ok(cmd)
  assert.ok((await ctx.skills.list()).some(s => s.name === 'pytest-regression'))
  assert.ok((await ctx.skills.list()).some(s => s.name === 'pytest-acceptance'))
  await call(a, 'bash', { command: 'python -m pytest -v' })
  assert.match(await call(b, 'pytest_recall'), /含其他会话/)
  assert.match(await call(c, 'pytest_recall'), /没有匹配/)
  assert.match((await cmd.handler({ agent: b, rawInput: ' clip' })).text, /test_clip/)
  const preview = await cmd.handler({ agent: b, rawInput: ' draft metrics.py::clip' })
  assert.match(preview.text, /subject\.clip\(-7\) == 0/)
  assert.equal(preview.kind, 'success')
  await call(b, 'edit', { file_path: 'metrics.py' })
  const prompt = async who => JSON.stringify((await ctx.systemPrompt.assemble({
    session: who.session, agent: who, scope: who,
  })).sections)
  assert.match(await prompt(b), /pytest_generate/)
  assert.match(await prompt(b), /历史风险/)
  assert.match(await call(b, 'pytest_review', { kind: 'warnings' }), /clip/)
  assert.match(await call(b, 'pytest_plan'), /metrics\.py/)
  assert.match((await cmd.handler({ agent: b, rawInput: ' panel' })).text, /PYTEST_MEMORY_PANEL_V2/)
  assert.match((await cmd.handler({ agent: b, rawInput: ' diagnose' })).text, /断言不符/)
  assert.doesNotMatch(await prompt(b), /test_clip|metrics\.py/)
  assert.doesNotMatch(await prompt(a), /pytest_generate/)
  const draft = await call(b, 'pytest_generate')
  assert.match(draft, /subject\.clip\(-7\) == 0/)
  assert.doesNotMatch(await prompt(b), /pytest_generate/)
  await fiber.dispose()
  assert.equal(ctx.tools.get('pytest_recall'), undefined)
  assert.equal(ctx.commands.find(b, 'pyfail'), undefined)
  assert.equal((await ctx.skills.list()).some(s => s.name === 'pytest-regression'), false)
})

test('Harness 可在本地显式验收，另一个会话与面板可读结果', async t => {
  const f = fixture(t)
  const oldHome = process.env.PYTEST_MEMORY_HOME
  process.env.PYTEST_MEMORY_HOME = f.dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.PYTEST_MEMORY_HOME
    else process.env.PYTEST_MEMORY_HOME = oldHome
  })
  f.write('calc.py', 'def plus(x): return x + 1')
  f.write('test_calc.py', 'from calc import plus\ndef test_positive(): assert plus(2) == 3')
  const { ctx, agent, call } = await mount(t, f)
  const a = agent('operator'), b = agent('reviewer')
  const cmd = ctx.commands.find(a, 'pyfail')
  const command = async rawInput => (await cmd.handler({ agent: a, rawInput })).text
  assert.match(await command('accept init'), /已创建/)
  assert.match(await command('accept scan'), /已扫描 2 个/)
  f.write('pyfail.accept.json', JSON.stringify({
    version: 1, requirements: [{ id: 'R1', title: '连续加一', flows: [{ name: '两步计算', steps: [
      { call: 'calc:plus', args: [3], save: 'n' },
      { call: 'calc:plus', args: [{ $ref: 'n' }], equals: 5 },
    ] }] }],
    performance: [{ name: '加一', call: 'calc:plus', args: [3], equals: 4, maxMs: 50 }],
  }))
  assert.match(await command('accept'), /交付验收 · 通过/)
  assert.match(await command('accept show'), /需求 1\/1/)
  assert.match(await call(b, 'pytest_review', { kind: 'acceptance' }), /两步计算/)
  assert.match(await command('panel'), /"verdict":"通过"/)
  assert.match(await call(agent('other', f.other), 'pytest_review', { kind: 'acceptance' }), /暂无交付/)
})

test('真实 pytest 跨会话核验原始输入，改名后关联，排除同名实现和跳过场景', async t => {
  const f = fixture(t)
  const original = 'test_experiment.py'
  const target = 'scores.py'
  const oldSource = 'def normalize_score(score):\n    return score\n'
  const fixed = 'def normalize_score(score):\n    if score < 0:\n        return 0\n    return score\n'
  const replacement = `import pytest
import scores as subject

@pytest.mark.parametrize("score", [-1, -731, -10000])
def test_normalize_score_clamps_negative_to_zero(score):
    assert subject.normalize_score(score) == 0
`
  const file = 'tests/test_scores_regression.py'
  const oldHome = process.env.PYTEST_MEMORY_HOME
  process.env.PYTEST_MEMORY_HOME = f.dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.PYTEST_MEMORY_HOME
    else process.env.PYTEST_MEMORY_HOME = oldHome
  })
  f.write(target, oldSource)
  f.write(original, 'import scores as subject\n\ndef test_lower():\n    assert subject.normalize_score(-731) == 0\n')
  const { agent, call } = await mount(t, f)
  const a = agent('old'), b = agent('repair'), c = agent('other', f.other)
  const pytest = who => call(who, 'pwsh', { command: 'python -m pytest -v' })
  const review = who => call(who, 'pytest_review', { kind: 'regression' })
  const entry = () => history(f.session('check')).find(r => r.node === original + '::test_lower')
  await pytest(a)
  assert.deepEqual(entry().example, { fn: 'normalize_score', args: ['-731'], expected: '0', file: target })
  unlinkSync(path.join(f.root, original))
  f.write(target, fixed)
  assert.match(await call(b, 'pytest_generate', { file: target }), /逐条回归核验清单[\s\S]+-731/)
  assert.match(await review(b), /未验证/)
  assert.match(await review(c), /没有待核验/)
  f.write(file, replacement.replace('-731, ', ''))
  assert.equal((await pytest(b)).exitCode, 0)
  assert.match(await review(b), /未验证/)
  assert.equal(entry().status, 'failed')
  f.write(original, 'import scores as subject\n\ndef test_lower():\n    assert subject.normalize_score(-1) == 0\n')
  assert.equal((await pytest(b)).exitCode, 0)
  assert.equal(entry().status, 'failed')
  unlinkSync(path.join(f.root, original))
  f.write(file, replacement.replace('import scores as subject', 'import other as subject'))
  f.write('other.py', fixed)
  await pytest(b)
  assert.match(await review(b), /未验证/)
  assert.equal(entry().status, 'failed')
  f.write(file, replacement.replace('[-1, -731, -10000]', '[-1, pytest.param(-731, marks=pytest.mark.skip), -10000]'))
  assert.equal((await pytest(b)).exitCode, 0)
  assert.match(await review(b), /未验证/)
  assert.equal(entry().status, 'failed')
  f.write(file, replacement)
  assert.equal((await pytest(b)).exitCode, 0)
  const newNode = file + '::test_normalize_score_clamps_negative_to_zero[-731]'
  assert.match(await review(b), /已验证 · tests\/.+\[-731\]/)
  assert.equal(entry().status, 'passed')
  assert.equal(entry().verifiedBy, newNode)
  assert.ok(history(f.session('check', f.other)).length === 0)
  f.write(target, oldSource)
  assert.equal((await pytest(b)).exitCode, 1)
  assert.match(await review(b), /未验证/)
  assert.equal(entry().status, 'failed')
  assert.equal(entry().verifiedBy, undefined)
})
