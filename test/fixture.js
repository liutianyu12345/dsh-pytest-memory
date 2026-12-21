import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { project } from '../lib/project.js'

export function fixture(t) {
  const base = realpathSync.native(tmpdir())
  const folder = mkdtempSync(path.join(base, 'pyfail-test-'))
  const root = path.join(folder, 'project'), other = path.join(folder, 'other')
  const dir = path.join(folder, 'data')
  mkdirSync(root)
  mkdirSync(other)
  t.after(() => {
    if (path.dirname(realpathSync.native(folder)) === base && path.basename(folder).startsWith('pyfail-test-')) {
      rmSync(folder, { recursive: true, force: true })
    }
  })
  return {
    root, other, dir,
    session: (id = 'a', cwd = root) => project(cwd, id, dir),
    write(file, data) {
      const dest = path.join(root, file)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    },
  }
}

export const output = `tests/test_metrics.py::test_clip FAILED                      [ 50%]
tests/test_other.py::test_ok PASSED                     [100%]
=========================== FAILURES ============================
__________________________ test_clip ____________________________

    def test_clip():
>       assert clip(-7) == 0
E       assert -7 == 0

tests/test_metrics.py:5: AssertionError
==================== short test summary info ====================
FAILED tests/test_metrics.py::test_clip - assert -7 == 0
=================== 1 failed, 1 passed in 0.07s =================`
