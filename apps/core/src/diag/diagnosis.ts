// "O que está errado?": uma bateria de checagens do servidor num clique. Cada problema vem explicado,
// com o caminho para resolver e, quando é seguro, o botão que resolve (sempre por uma operação do
// catálogo, com a mesma política e confirmação do resto do painel).
import type { ContainerSummary, DiagCheck, DiagReport, OsStatus } from '@capataz/shared'

export type BackupStatus = { lastOk: number | null; lastError: number | null; lastWarning: number | null; maxAgeHours: number }
import { sections, type HostRunner } from './runner.js'

const SCRIPT = String.raw`
df -P -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null | tail -n +2 | sed 's/^/DF|/'
df -Pi -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs -x vfat 2>/dev/null | tail -n +2 | sed 's/^/DI|/'
grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo | sed 's/^/MEM|/'
echo "LOAD|$(cut -d' ' -f1-3 /proc/loadavg)|$(nproc)"
journalctl -k --since -24h --no-pager -o cat 2>/dev/null | grep -iE 'killed process' | tail -5 | sed 's/^/OOM|/'
journalctl -k --since -7d -p err --no-pager -o cat 2>/dev/null | grep -iE 'I/O error|EXT4-fs error|BTRFS (error|critical)|XFS .*(error|corrupt)|nvme.*(timeout|error)|ata[0-9.]+: (failed|error|exception)|medium error|blk_update_request|Buffer I/O' | tail -5 | sed 's/^/KERR|/'
systemctl --failed --no-legend --plain 2>/dev/null | sed 's/^/FAILED|/'
echo "DOCKERERR|$(journalctl -u docker --since -1h -p err --no-pager -o cat 2>/dev/null | wc -l)"
if getent hosts registry-1.docker.io >/dev/null 2>&1; then echo "DNS|ok"; else echo "DNS|fail"; fi
echo "NET|$(curl -sS -o /dev/null -m 6 -w '%{http_code}' https://1.1.1.1 2>/dev/null || echo 000)"
if command -v tailscale >/dev/null 2>&1; then echo "TS|$(tailscale status --json --peers=false 2>/dev/null | grep -m1 '"BackendState"' | sed 's/.*: *"\([A-Za-z]*\)".*/\1/')"; else echo "TS|ausente"; fi
echo "NTP|$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
echo "JOURNAL|$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -1)"
echo "APTCACHE|$(du -sk /var/cache/apt/archives 2>/dev/null | cut -f1)"
if command -v smartctl >/dev/null 2>&1; then
  for d in $(lsblk -dno NAME,TYPE 2>/dev/null | awk '$2 == "disk" && $1 !~ /^(zram|loop)/ {print $1}'); do
    echo "SMART|$d|$(smartctl -H "/dev/$d" 2>/dev/null | grep -iE 'overall-health|SMART Health Status' | sed 's/.*: *//')"
  done
fi
`

/** "618.3M" → bytes. */
export function parseSize(s: string | undefined): number {
  const m = /^([\d.]+)\s*([KMGT])?/i.exec(s ?? '')
  if (!m) return 0
  const mult = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }[(m[2] ?? '').toUpperCase() as 'K'] ?? 1
  return Math.round(Number(m[1]) * mult)
}

const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)
const SERVIDOR = (tab: string) => `/servidor?tab=${tab}`

export type DiagInputs = {
  output: string
  containers: ContainerSummary[]
  backup: BackupStatus | null
  os: OsStatus | null
  now: number
}

/** Monta as checagens a partir da saída do script e do que o painel já sabe. Puro: testável sem servidor. */
export function buildChecks({ output, containers, backup, os, now }: DiagInputs): DiagCheck[] {
  const s = sections(output)
  const checks: DiagCheck[] = []
  const add = (c: Omit<DiagCheck, 'hint' | 'link' | 'fix'> & Partial<Pick<DiagCheck, 'hint' | 'link' | 'fix'>>) =>
    checks.push({ hint: null, link: null, fix: null, ...c })
  const journalBytes = parseSize(s.get('JOURNAL')?.[0])
  const aptBytes = Number(s.get('APTCACHE')?.[0] ?? 0) * 1024
  const cleanupFix =
    journalBytes > 700 * 1024 ** 2
      ? { op: 'os.cleanup', input: { kind: 'journal' }, label: `Limpar logs antigos do sistema (${gb(journalBytes)})` }
      : aptBytes > 300 * 1024 ** 2
        ? { op: 'os.cleanup', input: { kind: 'apt' }, label: `Limpar cache do apt (${gb(aptBytes)})` }
        : null

  // Disco: espaço e inodes por partição.
  for (const l of s.get('DF') ?? []) {
    const f = l.trim().split(/\s+/)
    const pct = Number((f[4] ?? '').replace('%', ''))
    const mount = f[5] ?? f[0] ?? '?'
    if (!Number.isFinite(pct)) continue
    const free = Number(f[3]) * 1024
    const status = pct >= 95 ? 'crit' : pct >= 90 ? 'warn' : 'ok'
    add({
      id: `disco:${mount}`,
      area: 'disco',
      title: `Espaço em ${mount}`,
      status,
      detail: `${pct}% usado, ${gb(free)} livres`,
      ...(status !== 'ok'
        ? {
            hint: 'Disco cheio trava bancos de dados e atualizações. Veja o que ocupa mais (imagens, volumes, pastas dos apps).',
            link: SERVIDOR('espaco'),
            fix: mount === '/' ? cleanupFix : null,
          }
        : {}),
    })
  }
  for (const l of s.get('DI') ?? []) {
    const f = l.trim().split(/\s+/)
    const pct = Number((f[4] ?? '').replace('%', ''))
    if (Number.isFinite(pct) && pct >= 85) {
      add({
        id: `inodes:${f[5]}`,
        area: 'disco',
        title: `Arquivos em ${f[5]}`,
        status: pct >= 95 ? 'crit' : 'warn',
        detail: `${pct}% dos inodes usados: o disco pode "encher" mesmo com espaço sobrando`,
        hint: 'Geralmente são milhões de arquivos pequenos (cache, miniaturas, logs). Procure a pasta com mais arquivos.',
      })
    }
  }

  // Memória e carga.
  const mem = Object.fromEntries((s.get('MEM') ?? []).map((l) => [l.split(':')[0], Number(l.split(':')[1]?.trim().split(/\s+/)[0] ?? 0) * 1024]))
  if (mem.MemTotal) {
    const availPct = Math.round(((mem.MemAvailable ?? 0) / mem.MemTotal) * 100)
    const status = availPct < 5 ? 'crit' : availPct < 10 ? 'warn' : 'ok'
    add({
      id: 'memoria',
      area: 'memoria',
      title: 'Memória RAM',
      status,
      detail: `${gb(mem.MemAvailable ?? 0)} disponíveis de ${gb(mem.MemTotal)} (${availPct}%)`,
      ...(status !== 'ok' ? { hint: 'Veja quem está usando mais RAM e se algum app está crescendo sem parar.', link: SERVIDOR('processos') } : {}),
    })
    if (mem.SwapTotal) {
      const used = mem.SwapTotal - (mem.SwapFree ?? 0)
      const pct = Math.round((used / mem.SwapTotal) * 100)
      if (pct >= 50) {
        add({ id: 'swap', area: 'memoria', title: 'Swap', status: pct >= 80 ? 'crit' : 'warn', detail: `${pct}% do swap em uso (${gb(used)})`, hint: 'Swap alto deixa tudo lento: falta RAM para o que está rodando.', link: SERVIDOR('processos') })
      }
    }
  }
  const load = (s.get('LOAD')?.[0] ?? '').split('|')
  const cpus = Number(load[1] ?? 1) || 1
  const load5 = Number(load[0]?.split(' ')[1] ?? 0)
  if (load[0]) {
    const per = load5 / cpus
    const status = per > 4 ? 'crit' : per > 2 ? 'warn' : 'ok'
    add({
      id: 'cpu',
      area: 'cpu',
      title: 'Carga do processador',
      status,
      detail: `carga ${load[0]} (1, 5 e 15 min) em ${cpus} núcleos`,
      ...(status !== 'ok' ? { hint: 'Tem mais trabalho na fila do que o processador dá conta. Veja os processos que mais usam CPU.', link: SERVIDOR('processos') } : {}),
    })
  }

  // Kernel: OOM e erros de disco.
  const oom = s.get('OOM') ?? []
  add({
    id: 'oom',
    area: 'kernel',
    title: 'Processos mortos por falta de memória (24 h)',
    status: oom.length ? 'warn' : 'ok',
    detail: oom.length ? oom.map((l) => /\(([^)]+)\)/.exec(l)?.[1] ?? l).join(', ') : 'nenhum',
    ...(oom.length ? { hint: 'O kernel matou processos para não travar. Limite a memória do app culpado ou aumente a RAM.', link: '/atividade?tab=linha-do-tempo' } : {}),
  })
  const kerr = s.get('KERR') ?? []
  add({
    id: 'kernel-disco',
    area: 'kernel',
    title: 'Erros de disco no kernel (7 dias)',
    status: kerr.length ? 'crit' : 'ok',
    detail: kerr.length ? kerr.at(-1)!.slice(0, 200) : 'nenhum',
    ...(kerr.length ? { hint: 'Pode ser disco falhando, cabo ou controladora. Confira o SMART e garanta que o backup está em dia.', link: '/atividade?tab=linha-do-tempo' } : {}),
  })
  for (const l of s.get('SMART') ?? []) {
    const [dev, health] = l.split('|')
    if (!health) continue
    const ok = /PASSED|OK/i.test(health)
    add({
      id: `smart:${dev}`,
      area: 'disco',
      title: `Saúde do disco ${dev} (SMART)`,
      status: ok ? 'ok' : 'crit',
      detail: health,
      ...(ok ? {} : { hint: 'O próprio disco avisa que vai falhar. Faça backup agora e planeje a troca.' }),
    })
  }

  // Serviços do sistema e Docker.
  const failed = (s.get('FAILED') ?? []).map((l) => l.trim().split(/\s+/)[0]!).filter(Boolean)
  add({
    id: 'servicos',
    area: 'servicos',
    title: 'Serviços do sistema',
    status: failed.length ? 'warn' : 'ok',
    detail: failed.length ? `com falha: ${failed.join(', ')}` : 'nenhum com falha',
    ...(failed.length
      ? {
          hint: 'Abra o log do serviço para ver o motivo antes de reiniciar.',
          link: SERVIDOR('sistema'),
          fix: failed[0]!.endsWith('.service') ? { op: 'service.action', input: { unit: failed[0], action: 'restart' }, label: `Reiniciar ${failed[0]}` } : null,
        }
      : {}),
  })
  const dockerErr = Number(s.get('DOCKERERR')?.[0] ?? 0)
  if (dockerErr > 0) {
    add({ id: 'docker-erros', area: 'containers', title: 'Erros do Docker (1 h)', status: 'warn', detail: `${dockerErr} linha(s) de erro no log do Docker`, hint: 'Veja o log do serviço docker.service.', link: SERVIDOR('sistema') })
  }
  const bad = containers.filter((c) => c.health === 'unhealthy' || c.status.startsWith('Restarting'))
  const crashed = containers.filter((c) => c.state === 'exited' && !/^Exited \(0\)/.test(c.status) && now - c.createdAt > 0)
  add({
    id: 'containers',
    area: 'containers',
    title: 'Containers',
    status: bad.length ? 'crit' : crashed.length ? 'warn' : 'ok',
    detail: bad.length
      ? `com problema: ${bad.map((c) => c.name).join(', ')}`
      : crashed.length
        ? `parados com erro: ${crashed.map((c) => `${c.name} (${c.status})`).join(', ')}`
        : `${containers.filter((c) => c.state === 'running').length} rodando, nenhum com problema`,
    ...(bad.length || crashed.length
      ? {
          hint: 'Abra os logs do container para ver por que ele está falhando.',
          link: `/containers/${encodeURIComponent((bad[0] ?? crashed[0])!.name)}`,
          fix: (bad[0] ?? crashed[0])!.protected
            ? null
            : { op: 'container.restart', input: { ref: (bad[0] ?? crashed[0])!.name }, label: `Reiniciar ${(bad[0] ?? crashed[0])!.name}` },
        }
      : {}),
  })

  // Rede e acesso.
  const dns = s.get('DNS')?.[0]
  if (dns) {
    add({ id: 'dns', area: 'rede', title: 'DNS', status: dns === 'ok' ? 'ok' : 'crit', detail: dns === 'ok' ? 'resolve nomes normalmente' : 'o servidor não consegue resolver nomes', ...(dns === 'ok' ? {} : { hint: 'Sem DNS, imagens não baixam e atualizações falham. Teste na aba Rede.', link: SERVIDOR('rede') }) })
  }
  const net = s.get('NET')?.[0]
  if (net) {
    const ok = net !== '000'
    add({ id: 'internet', area: 'rede', title: 'Internet', status: ok ? 'ok' : 'crit', detail: ok ? 'o servidor chega na internet' : 'o servidor não chega na internet', ...(ok ? {} : { hint: 'Confira o cabo, o roteador e a rota padrão na aba Rede.', link: SERVIDOR('rede') }) })
  }
  const ts = s.get('TS')?.[0]
  if (ts && ts !== 'ausente') {
    add({ id: 'tailscale', area: 'rede', title: 'Tailscale', status: ts === 'Running' ? 'ok' : 'crit', detail: ts === 'Running' ? 'conectado' : `estado: ${ts || 'desconhecido'}`, ...(ts === 'Running' ? {} : { hint: 'Sem Tailscale, o painel só abre pela rede de casa. Veja a aba Rede e o serviço tailscaled.', link: SERVIDOR('rede') }) })
  }
  const ntp = s.get('NTP')?.[0]
  if (ntp) {
    add({ id: 'relogio', area: 'tempo', title: 'Relógio', status: ntp === 'yes' ? 'ok' : 'warn', detail: ntp === 'yes' ? 'sincronizado' : 'não sincronizado', ...(ntp === 'yes' ? {} : { hint: 'Relógio errado quebra certificados HTTPS, logins e o horário dos backups.' }) })
  }

  // Backup, sistema e logs.
  if (backup) {
    const ok = backup.lastOk ?? 0
    const failedBackup = !!backup.lastError && backup.lastError > ok
    const late = !!backup.lastOk && now - backup.lastOk > backup.maxAgeHours * 3_600_000
    const hours = backup.lastOk ? Math.round((now - backup.lastOk) / 3_600_000) : null
    add({
      id: 'backup',
      area: 'backup',
      title: 'Backup',
      status: failedBackup ? 'crit' : late || !backup.lastOk ? 'warn' : 'ok',
      detail: failedBackup ? 'o último backup falhou' : hours !== null ? `último backup bom há ${hours} h` : 'nenhum backup bom registrado',
      ...(failedBackup || late || !backup.lastOk
        ? { hint: 'Rode um backup agora no Backrest. Se o servidor ficou desligado na hora marcada, o Backrest não refaz sozinho.' }
        : {}),
    })
  } else {
    add({ id: 'backup', area: 'backup', title: 'Backup', status: 'unknown', detail: 'sem informação do Backrest neste servidor' })
  }
  if (os) {
    add({
      id: 'atualizacoes',
      area: 'sistema',
      title: 'Atualizações do sistema',
      status: os.job?.state === 'failed' || os.job?.state === 'interrupted' ? 'warn' : os.securityCount > 0 && !os.unattended ? 'warn' : 'ok',
      detail:
        os.job?.state === 'failed' || os.job?.state === 'interrupted'
          ? 'a última atualização não terminou bem'
          : `${os.packages.length} pendente(s), ${os.securityCount} de segurança${os.unattended ? ' (as de segurança entram sozinhas)' : ''}`,
      link: SERVIDOR('sistema'),
    })
    if (os.rebootRequired) {
      add({ id: 'reinicio', area: 'sistema', title: 'Reinício pendente', status: 'warn', detail: `o sistema pede reinício${os.rebootPackages.length ? ` (${os.rebootPackages.slice(0, 3).join(', ')})` : ''}`, hint: 'Correções do kernel só valem depois de reiniciar.', link: SERVIDOR('sistema') })
    }
  }
  if (journalBytes > 2 * 1024 ** 3 || aptBytes > 1024 ** 3) {
    add({
      id: 'logs',
      area: 'disco',
      title: 'Logs e caches do sistema',
      status: 'warn',
      detail: `logs do sistema ${gb(journalBytes)}, cache do apt ${gb(aptBytes)}`,
      hint: 'Dá para liberar sem perder nada importante.',
      // Se o disco / já oferece a limpeza, não repete o botão.
      fix: checks.some((c) => c.id === 'disco:/' && c.fix) ? null : cleanupFix,
    })
  }
  return checks
}

export class DiagnosisService {
  constructor(
    private readonly runner: HostRunner,
    private readonly extra: { backup: () => BackupStatus | null; os: () => OsStatus | null },
  ) {}

  async run(now = Date.now()): Promise<DiagReport> {
    const t0 = Date.now()
    const [r, containers] = await Promise.all([this.runner.run('diag', SCRIPT, [], 60_000), this.runner.host.listContainers(true)])
    const checks = buildChecks({ output: r.output, containers, backup: this.extra.backup(), os: this.extra.os(), now })
    const order = { crit: 0, warn: 1, unknown: 2, ok: 3 }
    checks.sort((a, b) => order[a.status] - order[b.status])
    const summary = { ok: 0, warn: 0, crit: 0, unknown: 0 }
    for (const c of checks) summary[c.status]++
    return { at: now, durationMs: Date.now() - t0, checks, summary }
  }
}
