// Editor de código (CodeMirror 6). Carregado sob demanda: fica num chunk separado, e cada
// linguagem é um import dinâmico próprio (só baixa a que o arquivo aberto precisa).
// Cores vêm das variáveis CSS, então segue o tema claro/escuro sem reconfigurar o editor.
import { useEffect, useRef } from 'react'
import { basicSetup } from 'codemirror'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { HighlightStyle, indentUnit, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import type { LangId } from '../lib/files'

const MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace"

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--code-bg)', color: 'var(--code-fg)', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: MONO, lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--accent)', paddingBlock: '6px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    {
      backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent) !important',
    },
  '.cm-gutters': { backgroundColor: 'var(--surface-2)', color: 'var(--faint)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface-3)', color: 'var(--fg)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--info) 22%, transparent)' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--surface-3)',
    outline: '1px solid var(--border)',
  },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--surface-3)', color: 'var(--muted)', border: 'none' },
  '.cm-panels': { backgroundColor: 'var(--surface-2)', color: 'var(--fg)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-textfield': {
    backgroundColor: 'var(--code-bg)',
    color: 'var(--code-fg)',
    border: '1px solid var(--border)',
    borderRadius: '5px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--surface)',
    color: 'var(--fg)',
    border: '1px solid var(--border)',
    borderRadius: '5px',
  },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warn) 30%, transparent)' },
  '.cm-tooltip': { backgroundColor: 'var(--code-bg)', color: 'var(--code-fg)', border: '1px solid var(--border)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--fg)' },
})

const highlight = HighlightStyle.define([
  { tag: [t.propertyName, t.definition(t.propertyName), t.attributeName], color: 'var(--syn-key)' },
  { tag: [t.string, t.special(t.string), t.attributeValue], color: 'var(--syn-string)' },
  { tag: [t.number, t.integer, t.float], color: 'var(--syn-number)' },
  {
    tag: [t.bool, t.null, t.atom, t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword],
    color: 'var(--syn-atom)',
  },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.labelName, t.typeName, t.meta, t.tagName, t.heading], color: 'var(--syn-atom)' },
  { tag: [t.punctuation, t.separator, t.squareBracket, t.brace, t.angleBracket], color: 'var(--muted)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--info)', textDecoration: 'underline' },
  { tag: t.invalid, color: 'var(--err)' },
])

async function loadLanguage(lang: LangId): Promise<Extension> {
  switch (lang) {
    case 'yaml':
      return (await import('@codemirror/lang-yaml')).yaml()
    case 'json':
      return (await import('@codemirror/lang-json')).json()
    case 'javascript':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true })
    case 'typescript':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true })
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown()
    case 'xml':
      return (await import('@codemirror/lang-xml')).xml()
    case 'shell':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell)
    case 'ini':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties)
    case 'toml':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml)
    case 'dockerfile':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile)
    default:
      return []
  }
}

export interface CodeEditorProps {
  value: string
  onChange?: (value: string) => void
  readOnly: boolean
  language?: LangId
  /** Rótulo acessível do editor. */
  label?: string
  /** Classes de altura do contêiner. */
  className?: string
}

const readOnlyExt = (ro: boolean) => [EditorState.readOnly.of(ro), EditorView.editable.of(!ro)]

export default function CodeEditor({
  value,
  onChange,
  readOnly,
  language = 'plain',
  label = 'Editor',
  className = 'h-[60vh] min-h-[320px]',
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const roCompartment = useRef(new Compartment())
  const langCompartment = useRef(new Compartment())
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // Cria o editor uma vez; valor, linguagem e somente-leitura são sincronizados pelos efeitos abaixo.
  useEffect(() => {
    if (!host.current) return
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          keymap.of([indentWithTab]),
          indentUnit.of('  '),
          EditorState.tabSize.of(2),
          langCompartment.current.of([]),
          theme,
          syntaxHighlighting(highlight),
          roCompartment.current.of(readOnlyExt(readOnly)),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current?.(u.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = v
    return () => {
      v.destroy()
      view.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let alive = true
    loadLanguage(language)
      .then((ext) => {
        if (alive) view.current?.dispatch({ effects: langCompartment.current.reconfigure(ext) })
      })
      .catch(() => undefined) // sem realce, mas o editor continua funcionando
    return () => {
      alive = false
    }
  }, [language])

  useEffect(() => {
    const v = view.current
    if (!v) return
    const current = v.state.doc.toString()
    if (current !== value) v.dispatch({ changes: { from: 0, to: current.length, insert: value } })
  }, [value])

  useEffect(() => {
    view.current?.dispatch({ effects: roCompartment.current.reconfigure(readOnlyExt(readOnly)) })
  }, [readOnly])

  return <div ref={host} className={`border-line overflow-hidden rounded-md border ${className}`} />
}
