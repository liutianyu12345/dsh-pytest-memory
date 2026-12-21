import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { project } from './lib/project.js'
import { history, report } from './lib/memory.js'
import { warnings, warningText, diagnostics } from './lib/advice.js'
import { impact, planText, run, runText } from './lib/runner.js'
import { html, snapshot } from './lib/panel.js'
import { generate, renderPlan } from './lib/generate.js'
import { acceptanceCommand } from './lib/accept.js'

async function main() {
  const [command, file] = process.argv.slice(2)
  const p = project(process.cwd(), randomUUID())
  if (command === 'accept') {
    const args = process.argv.slice(3).filter(arg => arg !== '--json')
    if (args.length > 1) throw new Error('用法 · accept [init | scan | show] [--json]')
    const result = await acceptanceCommand(p, args[0])
    console.log(process.argv.includes('--json') ? JSON.stringify(result.data ?? result) : result.text)
    process.exitCode = result.code
  }
  else if (command === 'plan') console.log(planText(await impact(p, { file })))
  else if (['run','cover','mutate'].includes(command)) {
    const r = await run(p, command, { file })
    console.log(runText(r))
    process.exitCode = r.code || (r.mutation?.blocked ? 2 : 0)
  } else if (command === 'panel') {
    const dest = path.join(p.root, 'pyfail-report-' + Date.now() + '.html')
    await writeFile(dest, html(snapshot(p, file ? warnings(p, file) : [])), { flag: 'wx', mode: 0o600 })
    console.log(dest)
  } else if (command === 'warn' && file) console.log(warningText(warnings(p, file)))
  else if (command === 'diagnose') console.log(diagnostics(history(p, file)))
  else if (command === 'history') console.log(report(history(p, file)))
  else if (command === 'draft' && file) console.log(renderPlan(await generate(p, { file }), { preview: true }))
  else {
    console.log('在可信项目根目录执行 node <插件路径>/cli.js plan|run|cover|mutate|panel|history|warn|diagnose|draft [文件.py]')
    console.log('交付验收 · node <插件路径>/cli.js accept [init | scan | show] [--json]')
    if (command !== 'help') process.exitCode = 2
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 2 })
