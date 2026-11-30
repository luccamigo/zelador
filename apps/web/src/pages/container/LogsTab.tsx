import { useEffect, useRef, useState } from 'react'
import { describeClose, stripAnsi, wsUrl } from '../../lib/ws'
import { hostWsPath } from '../../lib/api'

/** Quanto texto de log fica na tela (o resto é descartado do começo). */
const MAX_CHARS = 200 * 1024

type Status = 'connecting' | 'open' | 'closed'

export function LogsTab({ containerRef, active }: { containerRef: string; active: boolean }) {
  const [status, setStatus] = useState<Status>('connecting')
  const [closeText, setCloseText] = useState<string | null>(null)
  const [paused, setPaused] = useState(false)
  const [wrap, setWrap] = useState(true)
  const [session, setSession] = useState(0)
  const [size, setSize] = useState(0)

  const scroller = useRef<HTMLDivElement>(null)
  const pre = useRef<HTMLPreElement>(null)
  const buf = useRef('')
  const pausedRef = useRef(paused)
  const frame = useRef<number | null>(null)

  pausedRef.current = paused

  const scrollToEnd = () => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }

  // Aplica o buffer no <pre> no máximo uma vez por quadro (sem passar 200 KB pelo React).
  const flush = () => {
    frame.current = null
    if (pre.current) pre.current.textContent = buf.current
    setSize(buf.current.length)
    if (!pausedRef.current) scrollToEnd()
  }
  const schedule = () => {
    if (frame.current == null) frame.current = requestAnimationFrame(flush)
  }

  useEffect(() => {
    buf.current = ''
    schedule()
    setStatus('connecting')
    setCloseText(null)

    const ws = new WebSocket(wsUrl(hostWsPath('logs', containerRef, 'tail=200')))
    ws.binaryType = 'arraybuffer'
    const decoder = new TextDecoder()

    ws.onopen = () => setStatus('open')
    ws.onmessage = (ev) => {
      const chunk = typeof ev.data === 'string' ? ev.data : decoder.decode(ev.data as ArrayBuffer, { stream: true })
      let next = buf.current + stripAnsi(chunk).replace(/\r\n?/g, '\n')
      if (next.length > MAX_CHARS) {
        next = next.slice(next.length - MAX_CHARS)
        const nl = next.indexOf('\n')
        if (nl >= 0 && nl < 4096) next = next.slice(nl + 1)
      }
      buf.current = next
      schedule()
    }
    ws.onclose = (ev) => {
      setStatus('closed')
      setCloseText(describeClose(ev))
    }

    return () => {
      ws.onclose = null
      ws.onmessage = null
      ws.close(1000)
      if (frame.current != null) cancelAnimationFrame(frame.current)
      frame.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, session])

  // Ao voltar para a aba (ou retomar a rolagem), vai para o fim.
  useEffect(() => {
    if (active && !paused) scrollToEnd()
  }, [active, paused])

  const clear = () => {
    buf.current = ''
    schedule()
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusPill status={status} />
        <span className="text-muted text-xs tabular-nums">{Math.round(size / 1024)} KB</span>
        <div className="ml-auto flex flex-wrap gap-1.5">
          <button
            className={`btn btn-sm ${paused ? 'btn-primary' : ''}`}
            onClick={() => setPaused((p) => !p)}
            aria-pressed={paused}
          >
            {paused ? 'Retomar rolagem' : 'Pausar rolagem'}
          </button>
          <button className="btn btn-sm" onClick={() => setWrap((w) => !w)} aria-pressed={wrap}>
            {wrap ? 'Sem quebra' : 'Quebrar linhas'}
          </button>
          <button className="btn btn-sm" onClick={clear}>
            Limpar
          </button>
          {status === 'closed' && (
            <button className="btn btn-sm" onClick={() => setSession((s) => s + 1)}>
              Reconectar
            </button>
          )}
        </div>
      </div>
      {closeText && (
        <div className="bg-surface-2 text-muted rounded-md px-3 py-1.5 text-xs">
          Stream de logs encerrado: {closeText}
        </div>
      )}
      <div
        ref={scroller}
        className="bg-code-bg text-code-fg border-line h-[65dvh] min-h-64 overflow-auto rounded-lg border p-3"
        onWheel={(e) => {
          // Rolar para cima pausa a rolagem automática.
          if (e.deltaY < 0 && !paused) setPaused(true)
        }}
      >
        <pre
          ref={pre}
          className={`font-mono text-xs leading-relaxed ${wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'}`}
        />
        {size === 0 && status !== 'closed' && <div className="text-muted font-mono text-xs">aguardando logs…</div>}
      </div>
    </div>
  )
}

function StatusPill({ status }: { status: Status }) {
  const map = {
    connecting: { t: 'conectando…', c: 'bg-warn-soft text-warn' },
    open: { t: 'ao vivo', c: 'bg-ok-soft text-ok' },
    closed: { t: 'desconectado', c: 'bg-surface-3 text-muted' },
  }[status]
  return <span className={`badge ${map.c}`}>{map.t}</span>
}
