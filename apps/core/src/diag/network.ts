// Rede do servidor: o que escuta em qual porta (e quem é), quão exposto está, firewall, Tailscale,
// e testes de conexão feitos a partir do próprio servidor.
import type { NetListener, NetStatus, NetTestResult } from '@capataz/shared'
import { ApiFailure } from '../errors.js'
import { sections, type HostRunner } from './runner.js'

const STATUS_SCRIPT = String.raw`
ss -H -tulpn 2>/dev/null | sed 's/^/L|/'
ip -br addr 2>/dev/null | sed 's/^/I|/'
echo "R|$(ip route show default 2>/dev/null | head -1)"
if command -v ufw >/dev/null 2>&1; then
  echo "FW|ufw"
  ufw status 2>/dev/null | sed 's/^/FWL|/'
elif command -v nft >/dev/null 2>&1; then
  echo "FW|nftables|$(nft list ruleset 2>/dev/null | grep -c ' accept\| drop\| reject')"
else
  echo "FW|none"
fi
if command -v tailscale >/dev/null 2>&1; then
  echo "TS|$(tailscale status --json 2>/dev/null | tr -d '\n' | cut -c1-200000)"
fi
`

/** $1 = tipo, $2 = alvo, $3 = porta. Tudo como argumento: nada de montar comando com o alvo. */
const TEST_SCRIPT = String.raw`
case "$1" in
  ping) ping -c 3 -W 2 -- "$2" 2>&1 | tail -4 ;;
  dns) getent ahosts -- "$2" 2>&1 | head -8; echo "RC|$?" ;;
  http) curl -sS -o /dev/null -m 10 -w 'HTTP|%{http_code}|%{time_total}|%{remote_ip}\n' -- "$2" 2>&1 ;;
  tcp) start=$(date +%s%N); if timeout 5 bash -c 'exec 3<>"/dev/tcp/$0/$1"' "$2" "$3" 2>/dev/null; then echo "TCP|open|$(( ($(date +%s%N) - start) / 1000000 ))"; else echo "TCP|closed"; fi ;;
esac
`

export function exposureOf(address: string): NetListener['exposure'] {
  const a = address.replace(/%.*$/, '').replace(/^\[|\]$/g, '')
  if (a === '*' || a === '0.0.0.0' || a === '::') return 'all'
  if (a.startsWith('127.') || a === '::1') return 'local'
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || a.toLowerCase().startsWith('fd7a:115c:a1e0')) return 'tailscale'
  return 'lan'
}

/** "0.0.0.0:19132", "[::]:443", "127.0.0.53%lo:53", "*:22" → endereço e porta. */
function splitAddr(s: string): { address: string; port: number } | null {
  const i = s.lastIndexOf(':')
  if (i < 0) return null
  const port = Number(s.slice(i + 1))
  return Number.isFinite(port) ? { address: s.slice(0, i), port } : null
}

export type PortOwner = { name: string; publicPort: number; protocol: string; ip: string }

export function parseListeners(lines: string[], containers: PortOwner[], tunnelPorts = [3000, 8080]): NetListener[] {
  const out: NetListener[] = []
  const seen = new Set<string>()
  for (const raw of lines) {
    const f = raw.trim().split(/\s+/)
    if (f.length < 5) continue
    const proto = f[0] === 'udp' ? 'udp' : f[0] === 'tcp' ? 'tcp' : null
    const local = splitAddr(f[4]!)
    if (!proto || !local) continue
    const users = raw.match(/users:\(\("([^"]+)",pid=(\d+)/)
    const process = users?.[1] ?? null
    const pid = users ? Number(users[2]) : null
    const exposure = exposureOf(local.address)
    // IPv4 e IPv6 da mesma porta (0.0.0.0 e [::]) são uma linha só.
    const key = `${proto}|${local.port}|${process}|${exposure}`
    if (seen.has(key)) continue
    seen.add(key)
    const container =
      process === 'docker-proxy' ? (containers.find((c) => c.publicPort === local.port && c.protocol === proto)?.name ?? null) : null
    // Num homelab, app aberto para a rede de casa é normal: o selo de exposição basta.
    // Aviso só para risco de verdade: porta com rota antiga no Cloudflare (vai para a internet).
    const warning =
      exposure !== 'local' && tunnelPorts.includes(local.port)
        ? `A porta ${local.port} tem rota antiga no Cloudflare Tunnel: o que escuta aqui pode estar na internet.`
        : null
    out.push({ proto, address: local.address, port: local.port, process, pid, exposure, container, service: null, warning })
  }
  const rank = { all: 0, lan: 1, tailscale: 2, local: 3 }
  return out.sort((a, b) => rank[a.exposure] - rank[b.exposure] || a.port - b.port)
}

type TsJson = {
  BackendState?: string
  TailscaleIPs?: string[]
  Self?: { HostName?: string }
  Peer?: Record<string, { HostName?: string; DNSName?: string; OS?: string; Online?: boolean; LastSeen?: string; TailscaleIPs?: string[] }>
}

export function parseTailscale(json: string | undefined): NetStatus['tailscale'] {
  if (!json) return null
  let t: TsJson
  try {
    t = JSON.parse(json) as TsJson
  } catch {
    return null
  }
  const peers = Object.values(t.Peer ?? {}).map((p) => {
    const seen = p.LastSeen ? Date.parse(p.LastSeen) : NaN
    return {
      name: p.HostName || p.DNSName?.split('.')[0] || '?',
      ip: p.TailscaleIPs?.[0] ?? '',
      os: p.OS ?? '',
      online: !!p.Online,
      lastSeen: Number.isFinite(seen) && seen > 0 ? seen : null,
    }
  })
  peers.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  return {
    running: t.BackendState === 'Running',
    hostname: t.Self?.HostName ?? '',
    ips: t.TailscaleIPs ?? [],
    peersOnline: peers.filter((p) => p.online).length,
    peersTotal: peers.length,
    peers: peers.slice(0, 50),
  }
}

export function buildStatus(output: string, containers: PortOwner[], now = Date.now()): NetStatus {
  const s = sections(output)
  const fw = (s.get('FW')?.[0] ?? 'none').split('|')
  const fwLines = (s.get('FWL') ?? []).map((l) => l.trimEnd())
  const firewall: NetStatus['firewall'] =
    fw[0] === 'ufw'
      ? {
          tool: 'ufw',
          active: fwLines.some((l) => /^Status:\s*active/i.test(l)),
          rules: fwLines.filter((l) => l && !/^Status:|^To\s+Action|^--/.test(l)).slice(0, 100),
        }
      : fw[0] === 'nftables'
        ? { tool: 'nftables', active: Number(fw[1] ?? 0) > 0, rules: [] }
        : { tool: 'none', active: false, rules: [] }
  return {
    at: now,
    interfaces: (s.get('I') ?? [])
      .map((l) => l.trim().split(/\s+/))
      .filter((f) => f[0] && !/^(veth|br-|docker)/.test(f[0]))
      .map((f) => ({ name: f[0]!, state: f[1] ?? '', addresses: f.slice(2) })),
    defaultRoute: s.get('R')?.[0]?.trim() || null,
    listeners: parseListeners(s.get('L') ?? [], containers),
    firewall,
    tailscale: parseTailscale(s.get('TS')?.[0]),
  }
}

export class NetworkService {
  constructor(private readonly runner: HostRunner) {}

  private async portOwners(): Promise<PortOwner[]> {
    const list = await this.runner.host.listContainers(false)
    return list.flatMap((c) =>
      c.ports.filter((p) => p.publicPort).map((p) => ({ name: c.name, publicPort: p.publicPort!, protocol: p.type ?? 'tcp', ip: p.ip ?? '' })),
    )
  }

  async status(): Promise<NetStatus> {
    const r = await this.runner.run('net-status', STATUS_SCRIPT, [], 30_000)
    if (!r.output.includes('L|') && !r.output.includes('I|')) throw new ApiFailure('internal', `não consegui ler a rede: ${r.output.slice(-300)}`)
    return buildStatus(r.output, await this.portOwners())
  }

  async test(kind: 'ping' | 'dns' | 'http' | 'tcp', target: string, port?: number): Promise<NetTestResult> {
    if (kind === 'http' && !/^https?:\/\//.test(target)) target = `https://${target}`
    if (kind !== 'http' && /^https?:\/\//.test(target)) target = new URL(target).hostname
    if (kind === 'tcp' && !port) throw new ApiFailure('invalid_input', 'diga a porta para testar')
    const r = await this.runner.run('net-test', TEST_SCRIPT, [kind, target, String(port ?? '')], 30_000)
    const lines = r.output.split('\n').filter(Boolean).slice(0, 20)
    if (kind === 'ping') {
      const loss = /(\d+)% packet loss/.exec(r.output)?.[1]
      const avg = /= [\d.]+\/([\d.]+)\//.exec(r.output)?.[1]
      const ok = loss !== undefined && loss !== '100'
      return { ok, ms: avg ? Number(avg) : null, summary: ok ? `${target} responde (${loss}% de perda)` : `${target} não respondeu ao ping`, output: lines }
    }
    if (kind === 'dns') {
      const addrs = [...new Set(lines.filter((l) => !l.startsWith('RC|')).map((l) => l.split(/\s+/)[0]))]
      const ok = addrs.length > 0
      return { ok, ms: null, summary: ok ? `${target} → ${addrs.slice(0, 4).join(', ')}` : `o servidor não conseguiu resolver ${target}`, output: lines.filter((l) => !l.startsWith('RC|')) }
    }
    if (kind === 'http') {
      const m = /HTTP\|(\d+)\|([\d.]+)\|(\S*)/.exec(r.output)
      const code = m ? Number(m[1]) : 0
      const ok = code > 0 && code < 500
      return {
        ok,
        ms: m ? Math.round(Number(m[2]) * 1000) : null,
        summary: code ? `${target} respondeu ${code}${m?.[3] ? ` (${m[3]})` : ''}` : `${target} não respondeu: ${lines.at(-1) ?? 'sem resposta'}`,
        output: lines,
      }
    }
    const open = /TCP\|open\|(\d+)/.exec(r.output)
    return {
      ok: !!open,
      ms: open ? Number(open[1]) : null,
      summary: open ? `porta ${port} de ${target} aberta` : `porta ${port} de ${target} fechada ou sem resposta em 5 s`,
      output: lines,
    }
  }
}
