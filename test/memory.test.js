import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { history, remember, forget, importCache, report } from '../lib/memory.js'
import { parsePytest } from '../lib/pytest.js'
import { fixture, output } from './fixture.js'

test('跨会话合并失败，同名其他项目无记录，成功用例不创建库', t => {
  const f = fixture(t), a = f.session(), b = f.session('b')
  const ok = parsePytest('PASSED test_x.py::test_x')
  remember(a, ok)
  assert.ok(!existsSync(a.db))
  remember(a, parsePytest(output))
  assert.match(report(history(b)), /含其他会话/)
  assert.deepEqual(history(f.session('b', f.other)), [])
  remember(b, parsePytest('FAILED tests/test_metrics.py::test_clip - ValueError: secret=abc'))
  const [row] = history(a, 'clip')
  assert.equal(row.count, 2)
  assert.equal(row.error, 'ValueError')
  assert.equal(row.example.expected, '0')
  assert.equal(row.otherSession, true)
  assert.equal(readFileSync(a.db).includes('secret=abc'), false)
  assert.equal(readFileSync(a.db).includes('def test_clip'), false)
})

test('局部通过不会误标。确切通过保留历史，再失败重新打开', t => {
  const f = fixture(t), a = f.session(), b = f.session('b')
  remember(a, parsePytest(output))
  remember(b, parsePytest('tests/test_y.py::test_ok PASSED [100%]\n1 passed'))
  assert.equal(history(b)[0].status, 'failed')
  remember(b, parsePytest('PASSED tests/test_metrics.py::test_clip'))
  assert.equal(history(b)[0].status, 'passed')
  assert.equal(history(b)[0].count, 1)
  remember(b, parsePytest(output))
  assert.equal(history(b)[0].status, 'failed')
  assert.equal(history(b)[0].count, 2)
  assert.throws(() => forget(a, 'bad'))
  assert.equal(forget(b, history(b)[0].id), 1)
  assert.deepEqual(history(a), [])
})

test('缓存导入幂等，未观测失败次数标为 0，不覆盖较新的实测结果', t => {
  const f = fixture(t), p = f.session()
  f.write('.pytest_cache/v/cache/lastfailed', JSON.stringify({
    'tests/test_metrics.py::test_clip': true, 'test_ok.py::test_skip': false, '../secret.py': true,
  }))
  assert.equal(importCache(p), 1)
  assert.equal(importCache(p), 0)
  assert.equal(history(p)[0].status, 'imported')
  assert.equal(history(p)[0].count, 0)
  remember(p, parsePytest(output))
  assert.equal(history(p)[0].count, 1)
  remember(p, parsePytest('PASSED tests/test_metrics.py::test_clip'))
  assert.equal(importCache(p), 0)
  assert.equal(history(p)[0].status, 'passed')
})
