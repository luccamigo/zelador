import { posix } from 'node:path'
import { redactCompose } from '../redact.js'
import { listTemplates } from '../apps/templates.js'
import { listContainerDir, readContainerFile } from '../containers/fs.js'
import type { OpName, OpOutput, OpParsed, Permission, StackChangeResult } from '@capataz/shared'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import type { AppService } from '../apps/service.js'
import { parse as parseYaml } from 'yaml'
import { buildEnv, generateCompose } from '../apps/compose-gen.js'
import { analyzeCompose, dangers } from '../stacks/analyze.js'
import type { AlertService } from '../alerts/service.js'
import type { FileService } from '../files/service.js'
import type { StackService } from '../stacks/service.js'
import { validExtraPath, type SnapshotService } from '../snapshots/service.js'
import type { AutoUpdater } from '../updates/auto.js'
import type { DiskService } from '../disk/service.js'
import type { RouteService } from '../routes/service.js'
import { HOST_ROOT_ID, hostPath, isCritical, type HostFs } from '../files/host.js'
import type { Actor } from './policy.js'
import type { Diag } from '../bootstrap.js'
import { DOCKER_PACKAGES, DOCKER_UNITS, isCriticalUnit, isLifeline, type OsService } from '../os/service.js'

export type OpContext = {
  host: HostAdapter
  stacks: StackService | null
  apps: AppService | null
  files: FileService | null
  alerts: AlertService | null
  snapshots: SnapshotService | null
  auto?: AutoUpdater | null
  disk?: DiskService | null
  routes?: RouteService | null
  /** Raiz "Servidor (/)" do explorador (só Admin, nunca o agente). */
  hostFs?: HostFs | null
  /** Sistema operacional e serviços do servidor (mesma chave da raiz: CAPATAZ_HOST_ROOT). */
  os?: OsService | null
  /** Processos, rede, diagnóstico e linha do tempo (mesma chave: CAPATAZ_HOST_ROOT). */
  diag?: Diag | null
  /** IP do Tailscale (para descrever o bind das portas na confirmação). */
  tailscaleIp: string | null
  actor: Actor
  permissions: Permission[]
}

/**
 * Atualização com rede de proteção: aplica, espera os containers ficarem de pé e saudáveis
 * e, se não ficarem, volta sozinho para as imagens e o compose de antes.
 */
export async function guardedUpdate(
  ctx: OpContext,
  name: string,
  snapshot: boolean,
  reason: string,
  apply: () => Promise<{ result: StackChangeResult; before: string }>,
) {
  const stacks = stacksOf(ctx)
  // Cópia dos dados antes: se a versão nova migrar o banco e não subir, os dados voltam junto.
  const snap = snapshot && ctx.snapshots ? await ctx.snapshots.createForUpdate(name, reason, ctx.actor.username) : null
  const { result, before } = await apply()
  const health = await stacks.waitHealthy(name)
  if (health.ok) {
    ctx.alerts?.recheckSoon()
    return snap ? { ...result, output: `${result.output}\n[capataz] dados copiados antes (cópia ${snap.id})`.trim() } : result
  }
  const back = await stacks.rollback(name, before, ctx.actor.username).then(
    () => 'Voltei sozinho para a versão anterior',
    (err: Error) => `A volta automática falhou (${err.message}): use Voltar no histórico do stack`,
  )
  const data = snap
    ? await ctx.snapshots!.restore(name, snap.id, snap).then(
        () => ' e os dados de antes da atualização.',
        (err: Error) => `, mas a restauração dos dados falhou (${err.message}): restaure a cópia ${snap.id} pelo painel.`,
      )
    : '.'
  throw new ApiFailure('conflict', `${name} não ficou saudável depois da atualização (${health.reason}). ${back}${data}`)
}

/** "registry:5000/app:1" → "registry:5000/app" (a tag é o que vem depois do último ":" após a última "/"). */
const repoOf = (ref: string) => {
  const at = ref.lastIndexOf(':')
  return at > ref.lastIndexOf('/') ? ref.slice(0, at) : ref
}

const diskOf = (ctx: OpContext) => {
  if (!ctx.disk) throw new ApiFailure('conflict', 'assistente de espaço desligado neste processo')
  return ctx.disk
}

const snapshotsOf = (ctx: OpContext) => {
  if (!ctx.snapshots) throw new ApiFailure('conflict', 'cópias de dados desligadas (CAPATAZ_SNAPSHOT_DIR)')
  return ctx.snapshots
}

const remoteOf = (ctx: OpContext) => {
  const r = ctx.alerts?.remote()
  if (!r) throw new ApiFailure('conflict', 'repositório remoto de stacks não configurado (CAPATAZ_STACKS_REMOTE)')
  return r
}

type Handlers = { [N in OpName]: (ctx: OpContext, input: OpParsed<N>) => Promise<OpOutput<N>> }

const ok = { ok: true } as const

export function stacksOf(ctx: OpContext): StackService {
  if (!ctx.stacks) throw new ApiFailure('conflict', 'stacks desligados neste servidor (defina CAPATAZ_STACKS_DIR)')
  return ctx.stacks
}

export function appsOf(ctx: OpContext): AppService {
  if (!ctx.apps) throw new ApiFailure('conflict', 'deploy pelo painel desligado neste servidor (defina CAPATAZ_STACKS_DIR)')
  return ctx.apps
}

const deploymentId = (id: string) => ({ deploymentId: id })

/** A raiz do servidor é poder de root: só Admin, pela UI (ou pela CLI), nunca pelo agente. */
export function hostFsOf(ctx: OpContext): HostFs {
  if (!ctx.hostFs) throw new ApiFailure('conflict', 'a raiz do servidor está desligada (CAPATAZ_HOST_ROOT)')
  if (ctx.actor.channel === 'mcp') throw new ApiFailure('forbidden', 'o agente não acessa a raiz do servidor')
  if (!ctx.permissions.includes('system.write')) throw new ApiFailure('forbidden', 'só Admin acessa a raiz do servidor')
  return ctx.hostFs
}
const isHost = (root: string) => root === HOST_ROOT_ID

export function diagOf(ctx: OpContext): Diag {
  if (!ctx.diag) throw new ApiFailure('conflict', 'as ferramentas do servidor estão desligadas (CAPATAZ_HOST_ROOT)')
  return ctx.diag
}

export function osOf(ctx: OpContext): OsService {
  if (!ctx.os) throw new ApiFailure('conflict', 'o acesso ao sistema do servidor está desligado (CAPATAZ_HOST_ROOT)')
  return ctx.os
}

export function filesOf(ctx: OpContext): FileService {
  if (!ctx.files) throw new ApiFailure('conflict', 'explorador desligado neste servidor (defina CAPATAZ_FILE_ROOTS)')
  return ctx.files
}

/** Implementação de cada operação do catálogo `OPS`. Política, confirmação e auditoria ficam em execute.ts. */
export const handlers: Handlers = {
  'host.info': ({ host }) => host.info(),
  'containers.list': ({ host }, { all }) => host.listContainers(all),
  'container.inspect': ({ host }, { ref }) => host.inspect(ref),
  'container.stats': ({ host }, { ref }) => host.stats(ref),
  'container.logs': async ({ host }, { ref, tail }) => ({ text: await host.logs(ref, tail) }),
  'container.start': async ({ host }, { ref }) => (await host.start(ref), ok),
  'container.stop': async ({ host }, { ref }) => (await host.stop(ref), ok),
  'container.restart': async ({ host }, { ref }) => (await host.restart(ref), ok),
  'images.list': ({ host }) => host.listImages(),
  'volumes.list': ({ host }) => host.listVolumes(),
  'networks.list': ({ host }) => host.listNetworks(),

  'stacks.list': (ctx) => stacksOf(ctx).list(),
  // O agente recebe o compose sempre mascarado (a UI de quem edita precisa do texto real).
  'stack.read': (ctx, { name }) => stacksOf(ctx).read(name, ctx.permissions.includes('stacks.write') && ctx.actor.channel !== 'mcp'),
  'stack.check': (ctx, { name, compose }) => stacksOf(ctx).check(name, compose),
  'stack.save': (ctx, { name, compose, message, apply }) =>
    stacksOf(ctx).save(name, compose, message, apply, ctx.actor.username),
  'stack.up': (ctx, { name }) => stacksOf(ctx).up(name),
  'stack.update_images': (ctx, { name, snapshot }) =>
    guardedUpdate(ctx, name, snapshot, 'antes de atualizar as imagens', () => stacksOf(ctx).updateImagesTracked(name, ctx.actor.username)),
  'stack.set_image': async (ctx, { name, service, image, snapshot }) => {
    await stacksOf(ctx).checkSetImage(name, service, image) // erro de entrada antes de copiar dados
    return guardedUpdate(ctx, name, snapshot, `antes de ${service} → ${image}`, () => stacksOf(ctx).setImage(name, service, image, ctx.actor.username))
  },
  'stack.set_auto_update': async (ctx, { name, mode }) => {
    const label = { off: 'desliga', build: 'só build nova da mesma tag', minor: 'build nova e versão menor' }[mode]
    await stacksOf(ctx).updateSettings(name, { autoUpdate: mode }, ctx.actor.username, `Atualização automática de ${name}: ${label}`)
    return ok
  },
  'updates.auto': async (ctx) => {
    const stacks = stacksOf(ctx)
    const list = await stacks.list()
    const modes = await Promise.all(list.map(async (s) => ({ name: s.name, mode: (await stacks.settings(s.name)).autoUpdate ?? 'off' })))
    const cfg = ctx.auto?.config()
    return { enabled: Boolean(ctx.auto), hour: cfg?.hour ?? 4, timeZone: cfg?.timeZone ?? 'America/Sao_Paulo', stacks: modes, report: ctx.auto?.report() ?? null }
  },
  'updates.auto_run': async (ctx) => {
    if (!ctx.auto) throw new ApiFailure('conflict', 'atualização automática desligada neste processo')
    return ctx.auto.run()
  },
  'stack.snapshot_plan': (ctx, { name }) => snapshotsOf(ctx).plan(name),
  'stack.snapshots': (ctx, { name }) => snapshotsOf(ctx).list(name),
  'stack.snapshot_create': (ctx, { name }) => snapshotsOf(ctx).create(name, 'manual', ctx.actor.username),
  'stack.snapshot_restore': (ctx, { name, id }) => snapshotsOf(ctx).restore(name, id),
  'stack.snapshot_delete': async (ctx, { name, id }) => (await snapshotsOf(ctx).remove(name, id), ok),
  'stack.snapshot_include': async (ctx, { name, paths }) => {
    const bad = paths.find((p) => !validExtraPath(p))
    if (bad) throw new ApiFailure('invalid_input', `${bad} não pode entrar na cópia (pasta do sistema ou caminho inválido)`)
    await stacksOf(ctx).updateSettings(name, { snapshotInclude: paths }, ctx.actor.username, `Pastas extras na cópia de ${name}: ${paths.join(', ') || 'nenhuma'}`)
    return ok
  },
  'stack.rollback': (ctx, { name, commit }) => stacksOf(ctx).rollback(name, commit, ctx.actor.username),
  'stacks.import_candidates': (ctx) => stacksOf(ctx).candidates(),
  'stack.import': (ctx, { project, compose }) => stacksOf(ctx).import(project, compose, ctx.actor.username),

  'apps.list': (ctx) => appsOf(ctx).list(),
  'app.read': async (ctx, { name }) => {
    const app = await appsOf(ctx).read(name)
    const raw = ctx.permissions.includes('stacks.write') && ctx.actor.channel !== 'mcp'
    return !raw && app.spec.source.type === 'compose' ? { ...app, spec: { ...app.spec, source: { ...app.spec.source, compose: redactCompose(app.spec.source.compose) } } } : app
  },
  'app.preview': (ctx, { spec }) => appsOf(ctx).preview(spec),
  'app.create': async (ctx, { spec }) =>
    deploymentId(await appsOf(ctx).create(spec, ctx.actor.username, ctx.actor.userId || null)),
  'app.deploy': async (ctx, { name }) => deploymentId(await appsOf(ctx).redeploy(name, ctx.actor.username)),
  'app.set_auto_deploy': async (ctx, { name, enabled }) => (await appsOf(ctx).setAutoDeploy(name, enabled, ctx.actor.username), ok),
  'app.update_env': async (ctx, { name, env }) => deploymentId(await appsOf(ctx).updateEnv(name, env, ctx.actor.username)),
  'app.remove': async (ctx, { name, removeData }) => (await appsOf(ctx).remove(name, removeData, ctx.actor.username), ok),
  'app.deploy_key': async (ctx, { name }) => ({ publicKey: await appsOf(ctx).deployKey(name) }),
  'deployment.log': (ctx, { id, offset }) => appsOf(ctx).log(id, offset),

  'files.roots': async (ctx) => {
    const declared = ctx.files ? ctx.files.roots(ctx.permissions) : []
    const host = ctx.hostFs && ctx.actor.channel !== 'mcp' && ctx.permissions.includes('system.write')
    return host ? [...declared, { id: HOST_ROOT_ID, label: 'Servidor (/)', path: '/', mode: 'admin' as const, writable: true }] : declared
  },
  'files.list': (ctx, { root, path }) => (isHost(root) ? hostFsOf(ctx).list(path) : filesOf(ctx).list(root, path)),
  'files.read': (ctx, { root, path }) => (isHost(root) ? hostFsOf(ctx).read(path) : filesOf(ctx).read(root, path)),
  'files.write': (ctx, { root, path, content, etag }) =>
    isHost(root) ? hostFsOf(ctx).write(path, content, etag) : filesOf(ctx).write(root, path, content, etag, ctx.permissions, ctx.actor.username),
  'files.mkdir': async (ctx, { root, path }) =>
    (isHost(root) ? await hostFsOf(ctx).mkdir(path) : await filesOf(ctx).mkdir(root, path, ctx.permissions), ok),
  'files.move': async (ctx, { root, from, to }) =>
    (isHost(root) ? await hostFsOf(ctx).move(from, to, false) : await filesOf(ctx).move(root, from, to, ctx.permissions, ctx.actor.username), ok),
  'files.copy': async (ctx, { root, from, to }) =>
    (isHost(root) ? await hostFsOf(ctx).move(from, to, true) : await filesOf(ctx).move(root, from, to, ctx.permissions, ctx.actor.username, true), ok),
  'files.trash': (ctx, { root, paths }) =>
    isHost(root) ? hostFsOf(ctx).remove(paths) : filesOf(ctx).trash(root, paths, ctx.permissions, ctx.actor.username),
  'files.trash_list': async (ctx, { root }) => (isHost(root) ? [] : filesOf(ctx).trashList(root)),
  'files.restore': async (ctx, { id }) => (await filesOf(ctx).restore(id, ctx.permissions, ctx.actor.username), ok),
  'files.trash_empty': (ctx, { root }) => {
    if (isHost(root)) throw new ApiFailure('invalid_input', 'na raiz do servidor não há lixeira: excluir apaga de vez')
    return filesOf(ctx).emptyTrash(root)
  },

  'alerts.list': async (ctx) => {
    if (!ctx.alerts) throw new ApiFailure('conflict', 'alertas desligados neste processo')
    return ctx.alerts.fullInfo()
  },
  'images.check_updates': async (ctx) => {
    if (!ctx.alerts) throw new ApiFailure('conflict', 'alertas desligados neste processo')
    const result = await ctx.alerts.checkImageUpdates()
    await ctx.alerts.evaluate() // a lista de alertas já sai atualizada
    return result
  },
  'stacks.remote_key': async (ctx) => ({ publicKey: await remoteOf(ctx).publicKey() }),
  'stacks.remote_sync': (ctx) => remoteOf(ctx).sync(),
  'alerts.test': async (ctx) => {
    if (!ctx.alerts) throw new ApiFailure('conflict', 'alertas desligados neste processo')
    return ctx.alerts.test()
  },

  'apps.templates': async (ctx) => listTemplates(ctx.tailscaleIp),
  'container.fs_list': ({ host }, { ref, path }) => listContainerDir(host, ref, path),
  'container.fs_read': ({ host }, { ref, path }) => readContainerFile(host, ref, path),
  'routes.list': async (ctx) => ({
    enabled: Boolean(ctx.routes),
    domain: ctx.routes?.cfg.domain ?? null,
    caUrl: '/.well-known/capataz-ca.pem',
    routes: ctx.routes ? await ctx.routes.list() : [],
  }),
  'stack.set_routes': (ctx, { name, routes }) => {
    if (!ctx.routes) throw new ApiFailure('conflict', 'endereços HTTPS desligados (CAPATAZ_APPS_DOMAIN / pasta do Caddy)')
    return ctx.routes.set(name, routes, ctx.actor.username)
  },
  'os.status': (ctx, { refresh }) => osOf(ctx).status(refresh ?? false),
  'os.check_updates': (ctx) => osOf(ctx).checkUpdates(),
  'os.upgrade': (ctx) => osOf(ctx).upgrade(ctx.actor.username),
  'os.job_log': (ctx, { lines }) => osOf(ctx).jobLog(lines ?? 300),
  'os.reboot': (ctx) => osOf(ctx).reboot(),
  'services.list': async (ctx) => ({ services: await osOf(ctx).services() }),
  'service.logs': (ctx, { unit, lines }) => osOf(ctx).serviceLogs(unit, lines ?? 200),
  'service.action': (ctx, { unit, action }) => osOf(ctx).serviceAction(unit, action),
  'procs.list': (ctx) => diagOf(ctx).procs.list(ctx.permissions.includes('system.write')),
  'proc.kill': (ctx, { pid, start, signal }) => diagOf(ctx).procs.kill(pid, start, signal),
  'net.status': (ctx) => diagOf(ctx).net.status(),
  'net.test': (ctx, { kind, target, port }) => diagOf(ctx).net.test(kind, target, port),
  'diag.run': (ctx) => diagOf(ctx).diagnosis.run(),
  'os.cleanup': (ctx, { kind }) => osOf(ctx).cleanup(kind),
  'timeline.list': (ctx, { hours }) => diagOf(ctx).timeline.list(hours, { audit: ctx.permissions.includes('audit.read.all') }),
  'disk.report': (ctx) => diskOf(ctx).report(),
  'disk.scan': (ctx) => diskOf(ctx).scan(),
  'image.remove': async (ctx, { id }) => (await diskOf(ctx).removeImage(id), ok),
  'volume.remove': async (ctx, { name }) => (await diskOf(ctx).removeVolume(name), ok),
  'build_cache.prune': ({ host }) => host.pruneBuildCache(),
  'images.prune': ({ host }) => host.pruneImages(),
  'container.remove': async ({ host }, { ref }) => (await host.removeContainer(ref), ok),
}

const fmtBytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.round(n / 1e3)} KB`

/**
 * Descrição estruturada do que uma ação confirmável vai fazer. É isto que aparece na tela de confirmação:
 * texto montado pelo core a partir do estado real, nunca o que um LLM escreveu.
 * Devolve null quando a operação não precisa de confirmação para esta entrada.
 */
export async function describeConfirmation(
  ctx: OpContext,
  name: OpName,
  input: Record<string, unknown>,
  targetName: string | null,
): Promise<{ summary: string[]; typeToConfirm: string; adminOnly?: boolean } | null> {
  switch (name) {
    case 'files.trash':
    case 'files.write':
    case 'files.mkdir':
    case 'files.move':
    case 'files.copy': {
      if (!isHost(String(input.root))) return null
      hostFsOf(ctx) // só Admin, nunca o agente: recusa antes de criar a confirmação
      if (name === 'files.trash') {
        const paths = (input.paths as string[]).map(hostPath)
        return {
          summary: [
            `APAGAR DE VEZ no servidor (não há lixeira aqui): ${paths.length} item(ns).`,
            ...paths.slice(0, 10).map((p) => `• ${p}`),
            ...(paths.some(isCritical) ? ['Inclui pastas do sistema: o servidor pode deixar de funcionar.'] : []),
          ],
          typeToConfirm: posix.basename(paths[0] ?? '') || 'apagar',
          adminOnly: true,
        }
      }
      const targets = name === 'files.move' || name === 'files.copy' ? [String(input.from), String(input.to)] : [String(input.path)]
      const critical = targets.map(hostPath).filter(isCritical)
      if (!critical.length && !(name === 'files.move' && isCritical(hostPath(String(input.from))))) return null
      const verb = { 'files.write': 'Salvar', 'files.mkdir': 'Criar a pasta', 'files.move': 'Mover', 'files.copy': 'Copiar' }[name]
      return {
        summary: [
          `${verb} em pasta do sistema do servidor: ${targets.map(hostPath).join(' → ')}.`,
          'Isso mexe no sistema, no Docker ou no acesso ao servidor. Confira antes: um erro aqui pode deixar o servidor sem subir.',
        ],
        typeToConfirm: posix.basename(hostPath(targets.at(-1)!)) || 'confirmar',
        adminOnly: true,
      }
    }
    case 'files.trash_empty': {
      const t = filesOf(ctx).trashSummary(String(input.root))
      return {
        summary: [`Apagar de vez ${t.count} item(ns) da lixeira de ${t.label} (${fmtBytes(t.bytes)}).`, 'Depois disso, só o backup tem cópia.'],
        typeToConfirm: 'esvaziar',
      }
    }
    case 'os.upgrade': {
      await osOf(ctx).assertIdle() // recusa antes de pedir a confirmação
      const s = await osOf(ctx).status(true)
      const docker = s.packages.filter((p) => DOCKER_PACKAGES.test(p.name)).map((p) => p.name)
      return {
        summary: [
          `Instalar ${s.packages.length} atualização(ões) do sistema em ${s.hostname}${s.securityCount ? `, ${s.securityCount} de segurança` : ''} (apt upgrade).`,
          'Só instala e acrescenta pacotes, não remove nada; configurações locais ficam como estão.',
          ...(docker.length
            ? [`Inclui o Docker (${docker.join(', ')}): ele reinicia no meio, TODOS os apps param por alguns segundos e o painel cai até voltar.`]
            : []),
          'Roda no servidor, fora do Docker: continua mesmo se o painel cair. Acompanhe pela tela Sistema operacional.',
          ...(s.packages.some((p) => /^linux-(image|generic|headers)/.test(p.name)) ? ['Tem kernel novo: depois será preciso reiniciar o servidor.'] : []),
        ],
        typeToConfirm: s.hostname || 'atualizar',
        adminOnly: true,
      }
    }
    case 'proc.kill': {
      const pid = Number(input.pid)
      const p = await diagOf(ctx).procs.one(pid)
      if (!p || p.start !== Number(input.start)) throw new ApiFailure('conflict', `o processo ${pid} já terminou (ou o número agora é de outro programa)`)
      if (p.protected) throw new ApiFailure('forbidden', `${p.name} (${pid}) mantém o servidor, o acesso ou o painel no ar: encerrar pelo painel não é permitido`)
      const owner = { container: `do container ${p.owner.name}`, service: `do serviço ${p.owner.name}`, kernel: 'do kernel', other: '' }[p.owner.kind]
      return {
        summary: [
          `${input.signal === 'KILL' ? 'MATAR na hora' : 'Pedir para encerrar'} o processo ${p.name} (pid ${pid}) ${owner}, usuário ${p.user}.`,
          ...(p.args ? [`Comando: ${p.args.slice(0, 200)}`] : []),
          input.signal === 'KILL'
            ? 'KILL não deixa o programa salvar nada: use só se o pedido normal não funcionou.'
            : 'O programa recebe o pedido (TERM) e pode salvar o que está fazendo antes de sair.',
          ...(p.owner.kind === 'container' ? ['Se o container tiver reinício automático, ele volta sozinho.'] : []),
          ...(p.owner.kind === 'service' ? ['Se o serviço tiver reinício automático, o systemd sobe de novo.'] : []),
        ],
        typeToConfirm: p.name,
        adminOnly: true,
      }
    }
    case 'os.cleanup': {
      const sizes = await osOf(ctx).cleanupSizes()
      return {
        summary:
          input.kind === 'journal'
            ? [`Apagar os logs antigos do sistema, mantendo os 500 MB mais recentes (hoje ocupam ${sizes.journal}).`, 'Logs mais velhos que isso deixam de aparecer na linha do tempo e no log dos serviços.']
            : [`Apagar os pacotes já baixados pelo apt (${fmtBytes(sizes.aptBytes)}).`, 'Nada instalado muda; reinstalar um pacote só baixa de novo.'],
        typeToConfirm: 'limpar',
        adminOnly: true,
      }
    }
    case 'os.reboot': {
      await osOf(ctx).assertIdle()
      const s = await osOf(ctx).status()
      return {
        summary: [
          `REINICIAR o servidor ${s.hostname} (em 15 s).`,
          'Todos os apps, o painel e o acesso remoto caem até o servidor voltar (normalmente 1 a 3 minutos).',
          'Se o servidor não voltar sozinho, só com acesso físico a ele.',
          ...(s.rebootRequired ? [`O sistema pediu o reinício${s.rebootPackages.length ? ` (${s.rebootPackages.slice(0, 5).join(', ')})` : ''}.`] : []),
        ],
        typeToConfirm: s.hostname || 'reiniciar',
        adminOnly: true,
      }
    }
    case 'service.action': {
      const unit = String(input.unit)
      const action = String(input.action)
      osOf(ctx)
      if ((action === 'stop' || action === 'disable') && isLifeline(unit)) return null // o handler recusa com a explicação
      const critical = isCriticalUnit(unit)
      // Pelo painel, serviço comum não pede confirmação; o agente sempre pede a um Admin.
      if (!critical && ctx.actor.channel !== 'mcp') return null
      const verb = { start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar', enable: 'Ligar no boot', disable: 'Desligar do boot' }[action] ?? action
      return {
        summary: [
          `${verb}: ${unit} no servidor.`,
          ...(DOCKER_UNITS.has(unit) && action !== 'enable'
            ? ['Isso reinicia o Docker: TODOS os apps e o painel caem por alguns segundos.']
            : critical
              ? ['É um serviço do sistema (rede, acesso, Docker ou o próprio systemd): um erro aqui pode tirar o servidor do ar.']
              : []),
        ],
        typeToConfirm: unit.replace(/\.service$/, ''),
        adminOnly: true,
      }
    }
    case 'container.remove':
      return {
        summary: [`Remover o container ${targetName} (parado).`, 'Volumes anônimos dele continuam no disco.'],
        typeToConfirm: targetName ?? String(input.ref),
      }
    case 'images.prune': {
      const dangling = (await ctx.host.listImages()).filter((i) => i.tags.length === 0 && i.containers === 0)
      const size = dangling.reduce((s, i) => s + i.sizeBytes, 0)
      return {
        summary: [
          `Remover ${dangling.length} imagem(ns) sem tag e sem uso (até ${fmtBytes(size)}).`,
          'Imagens antigas guardadas para rollback de stacks também saem: depois disso, o rollback volta o compose mas não a imagem.',
        ],
        typeToConfirm: 'limpar',
      }
    }
    case 'stack.snapshot_restore': {
      const snap = (await snapshotsOf(ctx).list(String(input.name))).find((s) => s.id === input.id)
      return {
        summary: [
          `Parar ${input.name}, APAGAR o conteúdo atual de ${snap?.items.length ?? '?'} pasta(s)/volume(s) e colocar no lugar a cópia de ${snap ? new Date(snap.createdAt).toLocaleString('pt-BR') : input.id}.`,
          ...(snap?.items.map((i) => `· ${i.source} → ${i.destination}`) ?? []),
          'O que foi gravado depois da cópia se perde. Depois, o stack sobe de novo.',
        ],
        typeToConfirm: String(input.name),
      }
    }
    case 'image.remove': {
      const r = await diskOf(ctx).report()
      const img = r.images.find((i) => i.id === input.id)
      return {
        summary: [
          `Remover a imagem ${img?.tags.join(', ') || String(input.id).slice(7, 19)} (${fmtBytes(img?.sizeBytes ?? 0)}).`,
          ...(img?.rollbackFor.length
            ? [`Ela é o ponto de volta de ${img.rollbackFor.join(', ')}: depois disso, voltar a versão desses stacks só pelo compose (a imagem antiga terá de ser baixada de novo, se ainda existir no registry).`]
            : ['Nenhum container usa e nenhum stack guarda como ponto de volta.']),
        ],
        typeToConfirm: img?.tags[0] ? repoOf(img.tags[0]) : 'remover',
      }
    }
    case 'volume.remove': {
      const r = await diskOf(ctx).report()
      const v = r.volumes.find((x) => x.name === input.name)
      return {
        summary: [
          `Apagar o volume ${input.name}${v?.sizeBytes ? ` (${fmtBytes(v.sizeBytes)})` : ''} e TODOS os dados dentro dele.`,
          v?.stack ? `Era do stack ${v.stack}.` : 'Não pertence a nenhum stack conhecido.',
          'Não tem volta pelo painel: só o backup (se o volume estava nele).',
        ],
        typeToConfirm: String(input.name),
      }
    }
    case 'build_cache.prune': {
      const r = await diskOf(ctx).report()
      return {
        summary: [
          `Apagar o cache de build (${fmtBytes(r.buildCacheReclaimableBytes ?? 0)} livres de ${fmtBytes(r.buildCacheBytes ?? 0)}).`,
          'Só camadas intermediárias de builds: imagens, containers e volumes não são tocados. O próximo build demora mais.',
        ],
        typeToConfirm: 'limpar',
      }
    }
    case 'stack.snapshot_delete':
      return { summary: [`Apagar a cópia ${input.id} dos dados de ${input.name}.`], typeToConfirm: String(input.name) }
    case 'stack.rollback': {
      const stack = String(input.name)
      const commit = String(input.commit)
      const c = (await stacksOf(ctx).git.log(stack, 500)).find((x) => x.hash.startsWith(commit))
      const now = new Set(await stacksOf(ctx).currentDangers(stack))
      const back = (await stacksOf(ctx).dangersAt(stack, commit)).filter((d) => !now.has(d))
      return {
        summary: [
          `Voltar o compose de ${stack} para ${commit.slice(0, 7)}${c ? ` ("${c.message}", ${c.author})` : ''}.`,
          'Se a versão tiver imagens registradas, as tags voltam para elas.',
          'Containers que mudarem são recriados (docker compose up -d).',
          ...(back.length ? ['Voltam itens que dão poder sobre o servidor (só Admin aprova):', ...back.map((d) => `• ${d}`)] : []),
        ],
        typeToConfirm: stack,
        adminOnly: back.length > 0,
      }
    }
    case 'stack.import': {
      const project = String(input.project)
      const cand = (await stacksOf(ctx).candidates()).find((c) => c.project === project)
      if (!cand) return null
      const found = await stacksOf(ctx).importDangers(cand, input.compose ? String(input.compose) : undefined)
      return {
        adminOnly: found.length > 0,
        summary: [
          cand.kind === 'in-place'
            ? `Versionar ${cand.composeFile} no git, sem mover nada.`
            : `Copiar ${cand.composeFile} para ${cand.targetDir}/compose.yaml e versionar no git.`,
          `Projeto compose: ${cand.project} · base dos caminhos: ${cand.projectDirectory}.`,
          'Nenhum container é parado ou recriado pelo import.',
          ...(cand.note ? [cand.note] : []),
          ...(found.length ? ['Este projeto tem itens que dão poder sobre o servidor (só Admin aprova):', ...found.map((d) => `• ${d}`)] : []),
        ],
        typeToConfirm: project,
      }
    }
    case 'app.create': {
      const spec = input.spec as Parameters<AppService['preview']>[0]
      const image = spec.source.type === 'image' ? spec.source.image : `capataz-${spec.name}:proximo-build`
      // Analisa o compose RESOLVIDO, com o .env que o app vai ter (variáveis e merge keys aplicados).
      const env = buildEnv(spec.env ?? [], new Map()).content
      const found = await stacksOf(ctx).dangersOfNew(spec.name, generateCompose(spec, image, ctx.tailscaleIp), env)
      if (!found.length) return null
      return {
        summary: [`Criar o app ${spec.name} com itens que dão poder sobre o servidor ou expõem portas (só Admin aprova):`, ...found.map((d) => `• ${d}`)],
        typeToConfirm: spec.name,
        adminOnly: true,
      }
    }
    case 'app.remove': {
      const app = String(input.name)
      return {
        summary: [
          `Parar e remover os containers de ${app} (docker compose down) e tirar o app do painel.`,
          input.removeData
            ? 'APAGAR os dados: volumes e a pasta do app. Não tem volta pelo painel; a única cópia é o backup.'
            : 'Os dados ficam: volumes e a pasta ./data continuam no disco.',
        ],
        typeToConfirm: app,
      }
    }
    case 'stack.set_image':
    case 'stack.update_images': {
      // Trocar a imagem de um serviço que já tem poder sobre o host (docker.sock, privileged…) é dar esse poder
      // a outro código: pede um Admin. Os demais seguem direto.
      const stack = String(input.name)
      const svc = name === 'stack.set_image' ? String(input.service) : null
      const found = (await stacksOf(ctx).currentDangers(stack)).filter((d) => !svc || d.startsWith(`${svc}: `) || d.startsWith('-: '))
      if (!found.length) return null
      return {
        summary: [
          name === 'stack.set_image' ? `Trocar a imagem de ${svc} em ${stack} para ${input.image}.` : `Baixar imagens novas de ${stack} e recriar.`,
          'O serviço tem poder sobre o servidor; a imagem nova recebe esse poder (só Admin aprova):',
          ...found.map((d) => `• ${d}`),
        ],
        typeToConfirm: stack,
        adminOnly: true,
      }
    }
    case 'stack.save': {
      const check = await stacksOf(ctx).check(String(input.name), String(input.compose))
      if (!check.introducedDangers.length) return null
      return {
        summary: [
          `Salvar${input.apply === false ? '' : ' e aplicar'} o compose de ${input.name} com itens que dão poder sobre o servidor (só Admin aprova):`,
          ...check.introducedDangers.map((d) => `• ${d}`),
        ],
        typeToConfirm: String(input.name),
        adminOnly: true,
      }
    }
    default:
      return null
  }
}
