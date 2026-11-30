import { useState } from 'react'

/** Copia texto. A Clipboard API só existe em contexto seguro (https/localhost): cai no execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // tenta o fallback
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

export function CopyButton({
  text,
  label = 'Copiar',
  className = 'btn btn-sm',
}: {
  text: string
  label?: string
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle')
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void copyText(text).then((ok) => {
          setState(ok ? 'ok' : 'fail')
          window.setTimeout(() => setState('idle'), 2000)
        })
      }}
    >
      {state === 'ok' ? 'Copiado!' : state === 'fail' ? 'Selecione e copie' : label}
    </button>
  )
}
