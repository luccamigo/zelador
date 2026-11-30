import { SnapshotInfo, type SnapshotPlan } from '@capataz/shared'
import { posix } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import type { StackService } from '../stacks/service.js'

/** Imagem do auxiliar: só tar, gzip, du e find. Versão fixa. */
// Fixada pelo digest: uma tag local com o mesmo nome (criada por um build qualquer) não substitui o auxiliar.
export const TASK_IMAGE = 'busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec'
const KEEP = 3

/** Montagens que nunca são "dados do app". */
const SYSTEM = /^\/(etc|run|var\/run|dev|proc|sys|tmp)(\/|$)|docker\.sock$/

const under = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
const ID = /^[\w-]{6,64}$/
/** Pastas que nunca entram na cópia nem recebem restauração, nem por escolha do usuário. */
const NEVER = /^\/(|etc|run|var|usr|root|home|boot|bin|sbin|lib|lib64|opt|proc|sys|dev|tmp|srv|mnt|media)$|^\/(etc|run|var\/run|var\/lib\/docker|proc|sys|dev|boot|usr|bin|sbin|lib|lib64|root)(\/|$)/

/** Extras aceitas: caminho absoluto normal, fora das pastas do sistema e do topo do disco. */
export function validExtraPath(p: string) {
  const n = posix.normalize(p).replace(/\/+$/, '') || '/'
  if (!p.startsWith('/') || n !== p.replace(/\/+$/, '') || NEVER.test(n)) return false
  return true
}

/**
 * Cópia dos dados de um stack antes de atualizar (e restauração dela).
 * Entram: volumes nomeados e pastas do próprio stack (ou da base de caminhos), mais as que você incluir.
 * Ficam de fora mídia, downloads e montagens do sistema. O app fica parado durante a cópia, para o banco
 * sair consistente; um container auxiliar sem rede, como root, lê e grava (o core não é root).
 */
export class SnapshotService {
  constructor(
    private readonly host: HostAdapter,
    private readonly stacks: StackService,
    /** Pasta no host (montada no mesmo caminho no core). */
    readonly root: string,
    private readonly opts: { maxBytes?: number } = {},
  ) {}

  private dir(name: string) {
    return join(this.root, name)
  }

  async plan(name: string): Promise<SnapshotPlan> {
    const info = await this.stacks.info(name)
    const settings = await this.stacks.settings(name)
    const extra = settings.snapshotInclude ?? []
    // Só montagens com escrita: o que o app só lê não muda na atualização, e restaurar exigiria escrever nelas.
    const mounts = (await this.host.mounts()).filter((m) => m.stack === info.project && m.rw !== false)
    const seen = new Set<string>()
    const included: SnapshotPlan['included'] = []
    const excluded: SnapshotPlan['excluded'] = []
    for (const m of mounts) {
      if (seen.has(m.source)) continue
      seen.add(m.source)
      const base = { container: m.container, source: m.source, destination: m.destination, kind: m.type === 'volume' ? ('volume' as const) : ('bind' as const) }
      if (m.type !== 'volume' && (SYSTEM.test(m.source) || NEVER.test(m.source))) excluded.push({ ...base, why: 'sistema' })
      else if (m.type === 'volume' || under(m.source, info.dir) || under(m.source, info.projectDirectory) || extra.filter(validExtraPath).some((e) => under(m.source, e))) {
        included.push({ ...base, bytes: null })
      } else excluded.push({ ...base, why: 'fora do stack (mídia, downloads…): inclua se for dado do app' })
    }
    if (included.length) {
      const sizes = await this.du(included.map((i) => i.source))
      included.forEach((i, n) => (i.bytes = sizes[n] ?? null))
    }
    const totalBytes = included.reduce((t, i) => t + (i.bytes ?? 0), 0)
    const free = await statfs(this.root).then((s) => s.bavail * s.bsize, () => null)
    return { stack: name, included, excluded, totalBytes, freeBytes: free, maxBytes: this.opts.maxBytes ?? 20e9, extraPaths: extra }
  }

  private async du(sources: string[]): Promise<number[]> {
    const r = await this.host.runTask({
      image: TASK_IMAGE,
      cmd: ['sh', '-c', 'cd /data && for i in $(ls); do du -sk "$i"; done', 'du'],
      binds: sources.map((s, i) => `${s}:/data/${i}:ro`),
      timeoutMs: 5 * 60_000,
    })
    const out: number[] = []
    for (const line of r.output.split('\n')) {
      const m = /^(\d+)\s+(\d+)$/.exec(line.trim())
      if (m) out[Number(m[2])] = Number(m[1]) * 1024
    }
    return out
  }

  async list(name: string): Promise<SnapshotInfo[]> {
    const d = this.dir(name)
    if (!existsSync(d)) return []
    const out: SnapshotInfo[] = []
    for (const id of await readdir(d)) {
      if (!ID.test(id)) continue
      const m = await readFile(join(d, id, 'manifest.json'), 'utf8').catch(() => null)
      if (!m) continue
      // O manifesto é lido como dado não confiável: precisa bater com o esquema, a pasta e o stack.
      const parsed = SnapshotInfo.safeParse((() => { try { return JSON.parse(m) } catch { return null } })())
      if (parsed.success && parsed.data.id === id && parsed.data.stack === name) out.push(parsed.data)
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /** Antes de atualizar: copia se o stack tiver dados; sem dados (ex.: app sem volume), segue sem cópia. */
  async createForUpdate(name: string, reason: string, by: string): Promise<SnapshotInfo | null> {
    const plan = await this.plan(name)
    if (!plan.included.length) return null
    return this.create(name, reason, by, Date.now(), plan)
  }

  /** Para o stack, copia, sobe de novo (sempre), grava o manifesto e mantém só as 3 últimas. */
  async create(name: string, reason: string, by: string, now = Date.now(), planned?: SnapshotPlan): Promise<SnapshotInfo> {
    const plan = planned ?? (await this.plan(name))
    if (!plan.included.length) throw new ApiFailure('conflict', `${name} não tem dados para copiar (nenhum volume ou pasta do stack)`)
    if (plan.totalBytes > plan.maxBytes) {
      throw new ApiFailure('conflict', `os dados de ${name} somam ${gb(plan.totalBytes)}, acima do limite de ${gb(plan.maxBytes)} para a cópia antes de atualizar`)
    }
    if (plan.freeBytes !== null && plan.totalBytes * 1.1 > plan.freeBytes) {
      throw new ApiFailure('conflict', `sem espaço para copiar ${name}: precisa de ~${gb(plan.totalBytes)}, livre ${gb(plan.freeBytes)}`)
    }
    const id = `${new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}-${Math.random().toString(36).slice(2, 6)}`
    const dir = join(this.dir(name), id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await this.stacks.stopStack(name)
    let task: { code: number; output: string }
    try {
      task = await this.host.runTask({
        image: TASK_IMAGE,
        cmd: [
          'sh',
          '-c',
          // Dono root e 600: o core (uid do explorador) não lê o conteúdo; só o auxiliar, na restauração.
          'set -e; umask 077; n=$1; i=0; while [ "$i" -lt "$n" ]; do tar -czf "/out/item-$i.tar.gz" -C "/data/$i" .; i=$((i+1)); done',
          'copia',
          String(plan.included.length),
        ],
        binds: [...plan.included.map((i, n) => `${i.source}:/data/${n}:ro`), `${dir}:/out`],
      })
    } finally {
      await this.stacks.startStack(name)
    }
    if (task.code !== 0) {
      await rm(dir, { recursive: true, force: true })
      throw new ApiFailure('conflict', `a cópia de ${name} falhou: ${task.output.slice(-500)}`)
    }
    const items = await Promise.all(
      plan.included.map(async (i, n) => ({ ...i, file: `item-${n}.tar.gz`, bytes: (await stat(join(dir, `item-${n}.tar.gz`))).size })),
    )
    const info: SnapshotInfo = { id, stack: name, createdAt: now, reason, by, items, totalBytes: items.reduce((t, i) => t + i.bytes, 0) }
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(info, null, 2) + '\n', { mode: 0o600 })
    // Apaga pelo nome da pasta (validado), nunca por um campo do manifesto.
    for (const old of (await this.list(name)).slice(KEEP)) if (ID.test(old.id)) await rm(join(this.dir(name), old.id), { recursive: true, force: true })
    return info
  }

  /** Volta os dados para uma cópia: apaga o conteúdo atual de cada pasta e extrai. Com o stack parado. */
  async restore(name: string, id: string, expected?: SnapshotInfo): Promise<SnapshotInfo> {
    // Na volta automática usa a cópia que acabou de ser feita (em memória), não o que estiver no disco.
    const snap = expected ?? (await this.list(name)).find((s) => s.id === id)
    if (!snap) throw new ApiFailure('not_found', `cópia ${id} não existe para ${name}`)
    // Só restaura em pastas que o stack monta hoje, com escrita, e que entrariam numa cópia nova.
    const allowed = new Set((await this.plan(name)).included.map((i) => i.source))
    const bad = snap.items.find((i) => !allowed.has(i.source) || NEVER.test(i.source) || !/^item-\d+\.tar\.gz$/.test(i.file))
    if (bad) throw new ApiFailure('conflict', `a cópia aponta para ${bad.source}, que não é uma pasta de dados de ${name} hoje: restauração recusada`)
    await this.stacks.stopStack(name)
    let task: { code: number; output: string }
    try {
      task = await this.host.runTask({
        image: TASK_IMAGE,
        cmd: [
          'sh',
          '-c',
          'set -e; n=$1; i=0; while [ "$i" -lt "$n" ]; do find "/data/$i" -mindepth 1 -delete; tar -xzpf "/in/item-$i.tar.gz" -C "/data/$i"; i=$((i+1)); done',
          'restaura',
          String(snap.items.length),
        ],
        binds: [...snap.items.map((i, n) => `${i.source}:/data/${n}`), `${join(this.dir(name), snap.id)}:/in:ro`],
      })
    } finally {
      await this.stacks.startStack(name)
    }
    if (task.code !== 0) throw new ApiFailure('conflict', `a restauração de ${name} falhou: ${task.output.slice(-500)}`)
    return snap
  }

  async remove(name: string, id: string) {
    if (!/^[\w-]+$/.test(id) || !existsSync(join(this.dir(name), id, 'manifest.json'))) throw new ApiFailure('not_found', 'cópia não encontrada')
    await rm(join(this.dir(name), id), { recursive: true, force: true })
  }
}

const gb = (n: number) => `${(n / 1e9).toFixed(n < 10e9 ? 1 : 0).replace('.', ',')} GB`
