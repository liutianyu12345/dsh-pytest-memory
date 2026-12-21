import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises'
import { project } from '../lib/project.js'
import { run, runText, impact, planText } from '../lib/runner.js'
import { history } from '../lib/memory.js'
import { warnings, warningText } from '../lib/advice.js'
import { html, snapshot } from '../lib/panel.js'
import { generate } from '../lib/generate.js'

process.env.PYTEST_DISABLE_PLUGIN_AUTOLOAD = '1'
const base = await realpath(tmpdir())
const temp = await mkdtemp(path.join(base, 'pyfail-quality-'))
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const root = path.join(temp, '评分实验')
const write = (name, text) => writeFile(path.join(root, name), text)
const code = `def grade(score):
    if score < 0:
        raise ValueError("negative")
    if score >= 90:
        return 3
    if score >= 60:
        return 2
    return 1


def mean(values):
    if not values:
        return 0
    return sum(values) / len(values)


def weighted(value):
    return value * 2
`
const tests = `from scores import grade, mean, weighted

def test_distinction():
    assert grade(95) == 3

def test_pass():
    assert grade(60) == 2

def test_below_pass():
    assert grade(55) == 1

def test_empty_group():
    assert mean([]) == 0

def test_average():
    assert mean([2, 4, 6]) == 4
`
try {
  await mkdir(root)
  await mkdir(dist, { recursive: true })
  const a = project(root, 'early', path.join(temp, 'db'))
  const b = project(root, 'later', path.join(temp, 'db'))
  await write('test_scores.py', tests)
  await write('test_io.py', 'def test_independent():\n    assert True\n')
  await write('scores.py', code.replace('score >= 90', 'score > 99').replace('score >= 60','score > 60')
    .replace('    if not values:\n        return 0\n',''))
  const plan = await impact(a, { file: 'scores.py' })
  console.log(planText(plan))
  assert.equal(plan.tests.length, 1)
  const check = async (p, failures) => {
    const r = await run(p, 'cover', { file: 'scores.py' })
    assert.equal(r.failed, failures, runText(r))
    console.log(`${r.passed} 通过，${r.failed} 失败`)
  }
  await check(a, 3)
  await write('scores.py', code.replace('score >= 60','score > 60').replace('    if not values:\n        return 0\n',''))
  await check(a, 2)
  await write('scores.py', code.replace('score >= 60','score > 60'))
  await check(b, 1)
  await write('scores.py', code)
  await check(b, 0)
  await write('test_scores.py', tests + '\ndef test_scale():\n    assert weighted(4) == 8\n')
  const risks = warnings(b, 'scores.py')
  assert.ok(risks.length)
  console.log(warningText(risks))
  const mutated = await run(b, 'mutate', { file: 'scores.py' })
  assert.ok(mutated.mutation.variants.some(v => v.status === 'survived'))
  assert.ok(mutated.mutation.variants.some(v => v.status === 'killed'))
  assert.equal(await readFile(path.join(root,'scores.py'), 'utf8'), code)
  assert.equal(history(b).filter(r=>r.status==='failed').length, 0)
  console.log(runText(mutated))
  const output = path.join(dist, 'pytest-memory-report.html')
  await writeFile(output, html(snapshot(b, risks)))
  console.log(output)
  // Check generated expectations against this fixture's independent grade
  // contract before writing anything, and only inside the disposable lab.
  const draft = await generate(b, { file: 'scores.py' })
  for (const [argument, expected] of [[0, 1], [90, 3]]) {
    assert.ok(draft.cases.some(c => c.fn === 'grade' && c.origin === 'mutation'
      && c.args[0] === String(argument) && c.expected === String(expected)))
  }
  await write('test_scores_supplement.py', draft.code)
  const after = await run(b, 'mutate', { file: 'scores.py' })
  assert.equal(after.mutation.variants.length, 4)
  assert.ok(after.mutation.variants.every(v => v.status === 'killed'), runText(after))
  assert.equal(await readFile(path.join(root,'scores.py'), 'utf8'), code)
  console.log('补测后\n' + runText(after))
  await writeFile(path.join(dist, 'pytest-memory-after.html'), html(snapshot(b, risks)))
} finally {
  if (path.dirname(await realpath(temp)) === base && path.basename(temp).startsWith('pyfail-quality-')) {
    await rm(temp, { recursive: true, force: true, maxRetries: 2 })
  }
}
