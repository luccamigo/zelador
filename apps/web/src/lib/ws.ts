// Utilidades de WebSocket.
import { wsUrl } from './api'

export { wsUrl }

const CLOSE_LABELS: Record<number, string> = {
  1000: 'encerrada normalmente',
  1001: 'o servidor está saindo',
  1006: 'conexão perdida',
  1008: 'acesso negado',
  1011: 'erro no servidor (o container existe?)',
  1013: 'servidor ocupado, tente de novo',
}

/** Texto amigável para um CloseEvent (código + motivo enviado pelo servidor). */
export function describeClose(ev: CloseEvent): string {
  const label = CLOSE_LABELS[ev.code] ?? `código ${ev.code}`
  return ev.reason ? `${ev.reason} (${label})` : `Conexão ${label}.`
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '')
}
