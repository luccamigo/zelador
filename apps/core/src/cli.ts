// CLI administrativa, para usar de dentro do container:
//   docker exec -it capataz-core-1 capataz help
// Roda as MESMAS operações do painel (mesma política, mesma auditoria), como o ator "cli".
// Quem consegue rodar `docker exec` no servidor já é root nele; a CLI não abre nenhum poder novo.
import { ALL_HOSTS, OP_NAMES, Password } from '@capataz/shared'
import { readFileSync } from 'node:fs'
import { createDeps } from './bootstrap.js'
import { loadConfig } from './config.js'
import { ApiFailure } from './errors.js'
import { snapshotDb } from './backup.js'
import { caFingerprint, createPairingCode, ownCaPem, revokeAllNodeTokens } from './nodes/node.js'
import { approveAndExecute, executeOp, type ExecDeps } from './ops/execute.js'
import { listUsers, updateUser } from './auth/users.js'
import { recordAudit } from './audit.js'
import type { Actor } from './ops/policy.js'

const HELP = `capataz: CLI administrativa do Capataz

  capataz stacks                               lista stacks gerenciados
  capataz stacks candidates                    projetos que podem virar stack
  capataz stacks import <projeto> [--yes] [--compose-stdin]
  capataz stacks plan <stack>                  o que um "up" faria agora (dry-run)
  capataz stacks remote                        chave pública e situação da cópia no remoto
  capataz stacks push                          envia o repo de stacks para o remoto agora
  capataz op <operação> ['<json>'] [--yes]     executa qualquer operação do catálogo
  capataz ops                                  lista as operações
  capataz pair                                 código para parear este servidor com um painel (10 min)
  capataz backup                               cópia consistente do banco em /data/backups/capataz.db
  capataz pair revoke                          desconecta todos os painéis pareados
  capataz usuarios                             lista os usuários (nome, papel, último acesso)
  capataz usuario senha <nome>                 define uma senha nova (esqueceu a senha); pede no terminal, sem mostrar
                                               use com: docker exec -it capataz-core-1 capataz usuario senha <nome>

  --yes            aprova a confirmação na hora (mostra antes o que vai acontecer)
  --compose-stdin  lê o compose da entrada padrão (para arquivos fora das pastas montadas)
`

const actor: Actor = { userId: 0, username: 'cli', bindings: [{ hostId: ALL_HOSTS, role: 'admin' }], channel: 'system' }

async function runOp(deps: ExecDeps, name: string, input: unknown, yes: boolean) {
  const outcome = await executeOp(deps, actor, name, input)
  if (outcome.status === 'done') return outcome.result
  const c = outcome.confirmation
  console.error(`\nConfirmação necessária: ${c.title}${c.target ? ` · ${c.target}` : ''}`)
  for (const line of c.summary) console.error(`  ${line}`)
  if (!yes) {
    console.error(`\nNada foi feito. Rode de novo com --yes para aprovar.`)
    process.exitCode = 2
    return null
  }
  console.error('Aprovado com --yes.\n')
  return approveAndExecute(deps, actor, c.id, c.typeToConfirm)
}

/** Lê do terminal sem eco. Só com TTY: a senha nunca vai em argumento (histórico do shell, ps). */
function askHidden(prompt: string): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) return Promise.reject(new ApiFailure('invalid_input', 'precisa de terminal: docker exec -it capataz-core-1 capataz usuario senha <nome>'))
  process.stdout.write(prompt)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let buf = ''
    const done = () => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stdout.write('\n')
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(), resolve(buf)
        if (ch === '\u0003' || ch === '\u0004') return done(), reject(new Error('cancelado; nada mudou'))
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1)
        else buf += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function main() {
  const args = process.argv.slice(2)
  const yes = args.includes('--yes')
  const fromStdin = args.includes('--compose-stdin')
  const [cmd, sub, arg] = args.filter((a) => !a.startsWith('--'))
  if (!cmd || cmd === 'help') return console.log(HELP)
  if (cmd === 'ops') return console.log(OP_NAMES.join('\n'))

  const config = loadConfig()
  const deps = createDeps(config)
  const print = (v: unknown) => v !== null && console.log(JSON.stringify(v, null, 2))

  if (cmd === 'backup') return console.log(`Banco copiado para ${snapshotDb(deps.db, config.dataDir)}`)
  if (cmd === 'pair') {
    if (sub === 'revoke') return console.log(`${revokeAllNodeTokens(deps.db)} painel(is) desconectado(s).`)
    const fingerprint = caFingerprint(await ownCaPem(config.tlsCaUrl))
    if (!fingerprint) console.error('Aviso: sem CAPATAZ_TLS_CA_URL, o pareamento só funciona por HTTP (desenvolvimento).')
    const code = createPairingCode(deps.db, fingerprint)
    console.log(`Código de pareamento: ${code}`)
    console.log('Vale por 10 minutos, uma vez. No painel: Servidores → Adicionar, com a URL deste servidor e este código.')
    if (fingerprint) console.log(`CA deste servidor: ${fingerprint}`)
    return
  }
  if (cmd === 'stacks') {
    if (!sub) return print(await runOp(deps, 'stacks.list', {}, yes))
    if (sub === 'candidates') return print(await runOp(deps, 'stacks.import_candidates', {}, yes))
    if (sub === 'plan' && arg) {
      if (!deps.stacks) throw new ApiFailure('conflict', 'stacks desligados (CAPATAZ_STACKS_DIR)')
      return console.log(await deps.stacks.plan(arg))
    }
    if (sub === 'remote' || sub === 'push') {
      if (!deps.stacksRemote) throw new ApiFailure('conflict', 'defina CAPATAZ_STACKS_REMOTE (ex.: git@github.com:voce/stacks.git)')
      if (sub === 'push') return print(await deps.stacksRemote.sync())
      console.log(`Remoto: ${deps.stacksRemote.url}`)
      console.log(`Chave pública (cadastre no GitHub como deploy key COM escrita):\n${await deps.stacksRemote.publicKey()}`)
      return print(deps.stacksRemote.state())
    }
    if (sub === 'import' && arg) {
      const compose = fromStdin ? readFileSync(0, 'utf8') : undefined
      return print(await runOp(deps, 'stack.import', { project: arg, compose }, yes))
    }
  }
  if (cmd === 'usuarios') {
    for (const u of listUsers(deps.db)) {
      const last = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('pt-BR', { timeZone: config.timeZone }) : 'nunca'
      console.log(`${u.username.padEnd(20)} ${u.roles.map((r) => r.role).join(',').padEnd(10)} último acesso: ${last}`)
    }
    return
  }
  if (cmd === 'usuario' && sub === 'senha' && arg) {
    // Recuperação de acesso: quem roda docker exec no servidor já é root nele, então não é poder novo.
    const user = listUsers(deps.db).find((u) => u.username === arg)
    if (!user) throw new ApiFailure('not_found', `usuário ${arg} não existe (veja: capataz usuarios)`)
    const first = await askHidden(`Senha nova para ${user.username} (mín. 12 caracteres): `)
    const ok = Password.safeParse(first)
    if (!ok.success) throw new ApiFailure('invalid_input', ok.error.issues[0]?.message ?? 'senha inválida')
    if ((await askHidden('Repita a senha nova: ')) !== first) throw new ApiFailure('invalid_input', 'as senhas não são iguais; nada mudou')
    await updateUser(deps.db, user.id, { password: first })
    recordAudit(deps.db, { hostId: deps.host.id, userId: 0, username: 'cli', channel: 'system', operation: 'user.password_reset', target: user.username, decision: 'allow' })
    console.log(`Senha de ${user.username} trocada. As sessões abertas e os tokens de API dele foram encerrados.`)
    return
  }
  if (cmd === 'op' && sub) return print(await runOp(deps, sub, arg ? JSON.parse(arg) : {}, yes))

  console.error(HELP)
  process.exitCode = 1
}

main().catch((err) => {
  console.error(`erro: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
