#!/usr/bin/env node
// `docker compose` falso para os testes: entende só o que o StackService usa.
//   [--dry-run] -p P -f FILE --project-directory DIR (config --format json | up -d | pull | down)
// Cada chamada é registrada em $FAKE_COMPOSE_LOG para o teste conferir.
import { appendFileSync, readFileSync } from 'node:fs'
import { parse } from 'yaml'

const args = process.argv.slice(2)
const get = (flag) => args[args.indexOf(flag) + 1]
const dryRun = args.includes('--dry-run')
const file = get('-f')
const project = get('-p')
const sub = args.find((a) => ['config', 'up', 'pull', 'down', 'stop', 'start'].includes(a))
if (process.env.FAKE_COMPOSE_LOG) appendFileSync(process.env.FAKE_COMPOSE_LOG, `${dryRun ? 'dry-run ' : ''}${sub} ${project}\n`)

if (sub === 'config') {
  let doc
  try {
    doc = parse(readFileSync(file, 'utf8'))
  } catch (err) {
    process.stderr.write(`yaml: ${err.message}\n`)
    process.exit(15)
  }
  if (!doc || typeof doc.services !== 'object') {
    process.stderr.write(`${file}: services must be a mapping\n`)
    process.exit(15)
  }
  process.stdout.write(JSON.stringify({ name: project, ...doc }))
} else if (sub === 'up') {
  process.stderr.write(`${dryRun ? 'DRY-RUN MODE - ' : ''}Container ${project}-app-1 Running\n`)
} else if (sub === 'stop' || sub === 'start') {
  process.stderr.write(`Container ${project}-app-1 ${sub === 'stop' ? 'Stopped' : 'Started'}\n`)
} else if (sub === 'down') {
  process.stderr.write(`Container ${project}-app-1 Removed${args.includes('--volumes') ? ' (volumes)' : ''}\n`)
} else if (sub === 'pull') {
  // Imagem que "não existe no registry": o teste põe a tag no compose e o pull falha.
  if (readFileSync(file, 'utf8').includes(':nao-existe')) {
    process.stderr.write('manifest unknown\n')
    process.exit(18)
  }
  process.stderr.write('app Pulled\n')
} else {
  process.stderr.write(`subcomando não suportado: ${args.join(' ')}\n`)
  process.exit(1)
}
