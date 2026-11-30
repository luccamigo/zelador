// Comandos no próprio servidor (nsenter pelo auxiliar privilegiado), sempre com scripts fixos do core.
// Argumentos vão como $1, $2… e nunca são colados no texto do script.
import type { HostAdapter } from '../docker/host.js'
import { TASK_IMAGE } from '../snapshots/service.js'

export class HostRunner {
  constructor(
    readonly host: HostAdapter,
    private readonly image = TASK_IMAGE,
  ) {}

  run(label: string, script: string, args: string[] = [], timeoutMs = 60_000) {
    return this.host.runTask({ image: this.image, cmd: ['/bin/sh', '-c', script, label, ...args], hostNs: true, timeoutMs })
  }
}

/** Linhas "CHAVE|resto" da saída de um script, agrupadas pela chave. */
export function sections(output: string): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const line of output.split('\n')) {
    const bar = line.indexOf('|')
    if (bar <= 0) continue
    const key = line.slice(0, bar)
    if (!/^[A-Z0-9]+$/.test(key)) continue
    const list = map.get(key) ?? []
    list.push(line.slice(bar + 1))
    map.set(key, list)
  }
  return map
}

/** "…/docker-<64 hex>.scope" → id do container; "…/ssh.service" → unidade; "init.scope" → systemd. */
export function cgroupOwner(path: string): { kind: 'container' | 'service' | 'other'; name: string } | null {
  const base = path.trim().split('/').pop() ?? ''
  const docker = /^docker-([0-9a-f]{64})\.scope$/.exec(base)
  if (docker) return { kind: 'container', name: docker[1]! }
  if (/^[A-Za-z0-9@._:\\-]+\.service$/.test(base)) return { kind: 'service', name: base }
  if (base) return { kind: 'other', name: base }
  return null
}
