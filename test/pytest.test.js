import test from 'node:test'
import assert from 'node:assert/strict'
import { exampleFrom, parsePytest, observedRun, safeNodeId } from '../lib/pytest.js'
import { fixture, output } from './fixture.js'

test('合并 -v 进度、摘要与 traceback，保留直接断言', () => {
  const rows = parsePytest(output.replaceAll('\n', '\r\n'))
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], {
    node: 'tests/test_metrics.py::test_clip', error: 'AssertionError', status: 'failed',
    example: { fn: 'clip', args: ['-7'], expected: '0' },
  })
  assert.equal(rows[1].status, 'passed')
})

test('只提取真正失败的断言，保留大量通过用例之后的失败', () => {
  const withContext = output.replace('>       assert', '        assert clip(1) == 1\n>       assert')
  assert.deepEqual(parsePytest(withContext)[0].example.args, ['-7'])
  const long = Array.from({ length: 550 }, (_, i) => 'PASSED tests/test_large.py::test_' + i).join('\n')
  const rows = parsePytest(long + '\n' + output)
  assert.equal(rows.length, 500)
  assert.equal(rows.find(r => r.node.endsWith('::test_clip')).status, 'failed')
})

test('兼容 ANSI、Windows、带空格的参数、收集错误和 teardown 错误', () => {
  const text = '\x1b[31mFAILED tests\\test_x.py::TestX::test_run[a - b] - ValueError: private\x1b[0m\n'
    + 'ERROR tests/test_setup.py - ModuleNotFoundError: private\n'
    + 'tests/test_y.py::test_done PASSED [ 50%]\nERROR tests/test_y.py::test_done - TypeError: bad teardown'
  const rows = parsePytest(text)
  assert.deepEqual(rows.map(r => r.error), ['ValueError', 'ModuleNotFoundError', 'TypeError'])
  assert.equal(rows[0].node, 'tests/test_x.py::TestX::test_run[a - b]')
  assert.ok(!JSON.stringify(rows).includes('private'))
  assert.equal(rows[2].status, 'failed')
})

test('不存任意表达式或敏感参数，拒绝越界路径', () => {
  const text = output.replace('clip(-7)', 'clip(open("password.txt").read())')
  assert.equal(parsePytest(text)[0].example, undefined)
  assert.match(safeNodeId('test_x.py::test_env[secret=abc]'), /\[#[0-9a-f]{10}\]$/)
  for (const node of ['../outside.py::x', '/root/x.py::x', 'C:\\x.py::x', 'test.py::x\nbad']) {
    assert.equal(safeNodeId(node), undefined)
  }
  assert.deepEqual(parsePytest('SKIPPED tests/test_a.py::test_a - reason\nXFAIL tests/test_a.py::test_b'), [])
})

test('长短 traceback 都能提取模块前缀断言，拒绝动态调用和敏感字面量', () => {
  const qualified = output.replace('clip(-7)', 'pkg.metrics.clip(-731)')
  const expected = { fn: 'clip', args: ['-731'], expected: '0' }
  assert.deepEqual(parsePytest(qualified)[0].example, expected)
  const short = qualified.replace('    def test_clip():\n>       ', 'tests/test_metrics.py:5: in test_clip\n    ')
  assert.deepEqual(parsePytest(short)[0].example, expected)
  assert.deepEqual(exampleFrom('assert subject.check() is False'), { fn: 'check', args: [], expected: 'False', op: 'is' })
  for (const line of ['assert subject().clip(-731) == 0', 'assert subject.clip(value=-731) == 0',
    'assert subject.clip("private") == 0', 'assert subject.clip(-731) == 0 or True']) {
    assert.equal(exampleFrom(line), undefined)
  }
})

test('识别真实前台 PowerShell / bash 和持久会话，跳过远程、超时及无关命令', t => {
  const f = fixture(t), p = f.session()
  const exec = { name: 'pwsh', arguments: { command: '& "C:\\Program Files\\python.exe" -m pytest -v' } }
  const value = { kind: 'foreground', exitCode: 1, cwd: f.root, stdout: { text: output } }
  assert.equal(observedRun(p, exec, { isError: false, value }).length, 2)
  assert.equal(observedRun(p, { name: 'bash', arguments: { command: 'uv run pytest -v' } }, { value: output }).length, 2)
  assert.equal(observedRun(p, { name: 'terminal_send', arguments: { text: 'pytest' } }, { content: [{ type: 'text', text: output }] }).length, 2)
  assert.deepEqual(observedRun(p, { ...exec, host: { id: 'remote' } }, { value }), [])
  assert.deepEqual(observedRun(p, exec, { value: { ...value, timedOut: true } }), [])
  assert.deepEqual(observedRun(p, exec, { value: { ...value, kind: 'promoted' } }), [])
  assert.deepEqual(observedRun(p, { ...exec, arguments: { command: 'cat output.log' } }, { value }), [])
  assert.throws(() => observedRun(p, exec, { value: { ...value, cwd: f.other } }), /项目/)
})
