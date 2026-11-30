import type { DiskReport } from '@capataz/shared'
import type { Db } from '../db.js'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { TASK_IMAGE } from '../snapshots/service.js'
import type { StackService } from '../stacks/service.js'

const SYSTEM = /^\/(etc|run|var\/run|dev|proc|sys|tmp)(\/|$)|docker\.sock$/
const SETTING = 'disk_scan'

/** Volumes que nunca saem pelo painel: os do próprio Capataz e os marcados como protegidos. */
export const isProtectedVolume = (name: string, labels: Record<string, string>) =>
  labels['capataz.protected'] === 'true' || /^capataz[_-]/.test(name) || labels['com.docker.compose.project'] === 'capataz'

/**
 * Onde está o espaço: imagens (e quais são ponto de volta), volumes (e quem usa), cache de build
 * e o tamanho das pastas montadas nos apps. Só mostra e remove item por item, com confirmação:
 * nunca uma limpeza geral.
 */
export class DiskService {
  constructor(
    private readonly db: Db,
    private readonly host: HostAdapter,
    private readonly stacks: StackService | null,
  ) {}

  private savedScan(): DiskReport['scan'] {
    const row = this.db.prepare('select value_json from settings where key = ?').get(SETTING) as { value_json: string } | undefined
    return row ? (JSON.parse(row.value_json) as DiskReport['scan']) : null
  }

  async report(): Promise<DiskReport> {
    const [images, df, mounts, locked] = await Promise.all([
      this.host.listImages(),
      this.host.systemDf(),
      this.host.mounts(),
      this.stacks?.lockedImages() ?? Promise.resolve(new Map<string, string[]>()),
    ])
    const users = new Map<string, { containers: string[]; stack: string | null }>()
    for (const m of mounts.filter((x) => x.type === 'volume' && x.name)) {
      const u = users.get(m.name!) ?? { containers: [], stack: m.stack ?? null }
      u.containers.push(m.container)
      users.set(m.name!, u)
    }
    const volumes = await Promise.all(
      (df?.volumes ?? []).map(async (v) => {
        const labels = await this.host.volumeLabels(v.name).catch(() => ({}) as Record<string, string>)
        const u = users.get(v.name)
        return {
          name: v.name,
          sizeBytes: v.sizeBytes,
          containers: u?.containers ?? [],
          stack: u?.stack ?? labels['com.docker.compose.project'] ?? null,
          protected: isProtectedVolume(v.name, labels),
        }
      }),
    )
    return {
      images: images
        .map((i) => {
          const id = i.fullId ?? i.id
          return { id, tags: i.tags, sizeBytes: i.sizeBytes, containers: i.containers, rollbackFor: locked.get(id) ?? [] }
        })
        .sort((a, b) => b.sizeBytes - a.sizeBytes),
      volumes: volumes.sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0)),
      buildCacheBytes: df?.buildCacheBytes ?? null,
      buildCacheReclaimableBytes: df?.buildCacheReclaimableBytes ?? null,
      scan: this.savedScan(),
    }
  }

  /** Mede as pastas montadas (du, no auxiliar, só leitura). Em mídia grande pode levar alguns minutos. */
  async scan(now = Date.now()): Promise<DiskReport> {
    const bySource = new Map<string, { containers: Set<string>; stacks: Set<string> }>()
    for (const m of await this.host.mounts()) {
      if (m.type === 'volume' || SYSTEM.test(m.source)) continue
      const e = bySource.get(m.source) ?? { containers: new Set(), stacks: new Set() }
      e.containers.add(m.container)
      if (m.stack) e.stacks.add(m.stack)
      bySource.set(m.source, e)
    }
    const sources = [...bySource.keys()]
    const sizes: (number | null)[] = sources.map(() => null)
    if (sources.length) {
      const r = await this.host.runTask({
        image: TASK_IMAGE,
        cmd: ['sh', '-c', 'cd /data && for i in $(ls); do du -sk "$i"; done', 'du'],
        binds: sources.map((s, i) => `${s}:/data/${i}:ro`),
        timeoutMs: 15 * 60_000,
      })
      for (const line of r.output.split('\n')) {
        const m = /^(\d+)\s+(\d+)$/.exec(line.trim())
        if (m) sizes[Number(m[2])] = Number(m[1]) * 1024
      }
    }
    const scan = {
      at: now,
      items: sources
        .map((s, i) => ({ source: s, bytes: sizes[i] ?? null, containers: [...bySource.get(s)!.containers], stacks: [...bySource.get(s)!.stacks] }))
        .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)),
    }
    this.db
      .prepare('insert into settings (key, value_json) values (?, ?) on conflict(key) do update set value_json = excluded.value_json')
      .run(SETTING, JSON.stringify(scan))
    return this.report()
  }

  async removeImage(id: string) {
    const img = (await this.host.listImages()).find((i) => (i.fullId ?? i.id) === id)
    if (!img) throw new ApiFailure('not_found', 'imagem não encontrada')
    if (img.containers > 0) throw new ApiFailure('conflict', 'a imagem está em uso por um container')
    await this.host.removeImage(id)
  }

  async removeVolume(name: string) {
    const labels = await this.host.volumeLabels(name).catch(() => {
      throw new ApiFailure('not_found', `volume ${name} não existe`)
    })
    if (isProtectedVolume(name, labels)) throw new ApiFailure('forbidden', `${name} é do Capataz ou protegido e não sai pelo painel`)
    const using = (await this.host.mounts()).filter((m) => m.type === 'volume' && m.name === name)
    if (using.length) throw new ApiFailure('conflict', `${name} está em uso por ${[...new Set(using.map((m) => m.container))].join(', ')}`)
    await this.host.removeVolume(name)
  }
}
