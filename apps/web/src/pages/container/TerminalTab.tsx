import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { describeClose, stripAnsi, wsUrl } from '../../lib/ws'
import { hostWsPath } from '../../lib/api'

type Status = 'connecting' | 'open' | 'closed'

function terminalTheme() {
  const styles = getComputedStyle(document.documentElement)
  const token = (key: string) => styles.getPropertyValue(key).trim()
  return {
    background: token('--code-bg'),
    foreground: token('--code-fg'),
    cursor: token('--accent-fill'),
    cursorAccent: token('--code-bg'),
    selectionBackground: token('--terminal-selection'),
    black: token('--terminal-black'),
    red: token('--terminal-red'),
    green: token('--terminal-green'),
    yellow: token('--terminal-yellow'),
    blue: token('--terminal-blue'),
    magenta: token('--terminal-magenta'),
    cyan: token('--terminal-cyan'),
    white: token('--code-fg'),
    brightBlack: token('--terminal-bright-black'),
    brightRed: token('--terminal-red'),
    brightGreen: token('--terminal-green'),
    brightYellow: token('--terminal-yellow'),
    brightBlue: token('--terminal-blue'),
    brightMagenta: token('--terminal-magenta'),
    brightCyan: token('--terminal-cyan'),
    brightWhite: token('--code-fg'),
  }
}

export default function TerminalTab({
  containerRef,
  active,
  kind = 'terminal',
}: {
  containerRef: string
  active: boolean
  /** host-terminal: o shell root do próprio servidor (só Admin). */
  kind?: 'terminal' | 'host-terminal'
}) {
  const host = useRef<HTMLDivElement>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const [status, setStatus] = useState<Status>('connecting')
  const [closeText, setCloseText] = useState<string | null>(null)
  const [session, setSession] = useState(0)

  useEffect(() => {
    const el = host.current
    if (!el) return
    setStatus('connecting')
    setCloseText(null)

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: terminalTheme(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    termRef.current = term
    fitRef.current = fit
    const safeFit = () => {
      if (el.offsetParent === null) return // aba escondida: não mede
      try {
        fit.fit()
      } catch {
        // dimensões ainda indisponíveis
      }
    }
    safeFit()

    const cols = term.cols || 80
    const rows = term.rows || 24
    const ws = new WebSocket(wsUrl(hostWsPath(kind, containerRef, `cols=${cols}&rows=${rows}`)))
    ws.binaryType = 'arraybuffer'
    const decoder = new TextDecoder()
    let lastText = ''

    const send = (msg: { type: 'input'; data: string } | { type: 'resize'; cols: number; rows: number }) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
    }

    ws.onopen = () => {
      setStatus('open')
      safeFit()
      send({ type: 'resize', cols: term.cols, rows: term.rows })
      term.focus()
    }
    ws.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : decoder.decode(ev.data as ArrayBuffer, { stream: true })
      term.write(text)
      if (text.trim()) lastText = text
    }
    ws.onclose = (ev) => {
      setStatus('closed')
      // Quando negado (1008), o servidor manda o motivo como texto logo antes de fechar.
      const fromText = stripAnsi(lastText).trim().split('\n').at(-1)?.slice(0, 300)
      setCloseText(ev.reason || (ev.code === 1008 && fromText ? fromText : describeClose(ev)))
      term.write('\r\n\x1b[90m[sessão encerrada]\x1b[0m\r\n')
    }

    const onData = term.onData((data) => send({ type: 'input', data }))
    const onResize = term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }))
    const ro = new ResizeObserver(() => safeFit())
    ro.observe(el)

    return () => {
      ro.disconnect()
      onData.dispose()
      onResize.dispose()
      ws.onclose = null
      ws.onmessage = null
      ws.close(1000)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [containerRef, session, kind])

  // A aba estava escondida: remede e devolve o foco ao voltar.
  useEffect(() => {
    if (!active) return
    const id = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
      } catch {
        // ignora
      }
      termRef.current?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [active])

  return (
    <div className="flex flex-col gap-2">
      <div className="bg-warn-soft text-warn flex flex-wrap items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium">
        <span aria-hidden>●</span> Sessão gravada: tudo o que aparece neste terminal fica registrado na auditoria.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`badge ${status === 'open' ? 'bg-ok-soft text-ok' : status === 'connecting' ? 'bg-warn-soft text-warn' : 'bg-surface-3 text-muted'}`}
        >
          {status === 'open' ? 'conectado' : status === 'connecting' ? 'conectando…' : 'encerrado'}
        </span>
        {closeText && <span className="text-muted text-xs">{closeText}</span>}
        {status === 'closed' && (
          <button className="btn btn-sm ml-auto" onClick={() => setSession((s) => s + 1)}>
            Nova sessão
          </button>
        )}
      </div>
      <div
        className="border-line h-[65dvh] min-h-64 overflow-hidden rounded-lg border"
        style={{ background: 'var(--code-bg)' }}
      >
        <div ref={host} className="h-full w-full" />
      </div>
    </div>
  )
}
