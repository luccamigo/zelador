// Assistente "Novo app": origem → nome → variáveis → portas/volumes/limites → revisar e criar.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { StackName, type AppSummary, type AppTemplate, type OpInput, type PortBind } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { errorMessage } from '../../lib/api'
import { hostStreamBase } from '../../lib/files'
import { formatBytes } from '../../lib/format'
import { useHost } from '../../lib/host'
import { APP_READS, useOp, useOpMutation } from '../../lib/queries'
import { isUploadAborted, uploadRaw, type UploadHandle } from '../../lib/upload'
import { useUnsavedGuard } from '../../lib/useUnsavedGuard'
import { CopyButton } from '../../components/CopyButton'
import { IssueList } from '../../components/stack'
import { Empty, ErrorBox, PageHeader, Spinner } from '../../components/ui'
import { EnvEditor, envErrors, envRowsToSpec, newEnvRow, SOURCE_LABELS, type EnvRow } from './common'

const ComposeEditor = lazy(() => import('../stacks/ComposeEditor'))

type SpecInput = OpInput<'app.create'>['spec']
type GitState = { url: string; branch: string; context: string; dockerfile: string; autoDeploy: boolean }
type SourceType = AppSummary['sourceType']
/** O que está marcado no passo 1: uma origem, ou "Modelo" (que preenche uma origem por baixo). */
type SourceChoice = SourceType | 'template'
type StepId = 'source' | 'name' | 'env' | 'ports' | 'review'

const STEP_LABELS: Record<StepId, string> = {
  source: 'Origem',
  name: 'Nome',
  env: 'Variáveis',
  ports: 'Portas e recursos',
  review: 'Revisar',
}

const SOURCE_OPTIONS: { type: SourceChoice; title: string; text: string }[] = [
  {
    type: 'template',
    title: 'Modelo',
    text: 'Um app comum já configurado: versão fixa, portas seguras e senhas geradas.',
  },
  { type: 'image', title: 'Imagem', text: 'Uma imagem pronta de um registro (Docker Hub, ghcr.io…).' },
  { type: 'git', title: 'Repositório git', text: 'O servidor clona o repositório e constrói o Dockerfile.' },
  { type: 'upload', title: 'Enviar pasta', text: 'Envie um .tar.gz com o código e o Dockerfile.' },
  { type: 'compose', title: 'Compose próprio', text: 'Cole um docker-compose.yml completo.' },
]

const DEFAULT_COMPOSE = `services:
  app:
    image: nginx:1.27-alpine
    restart: unless-stopped
    ports:
      - "127.0.0.1:8081:80"
`

interface PortRow {
  id: number
  container: string
  host: string
  bind: PortBind
  protocol: 'tcp' | 'udp'
}
interface VolumeRow {
  id: number
  target: string
  kind: 'volume' | 'dir'
}

let seq = 0
const nextId = () => ++seq

interface UploadState {
  file: File
  loaded: number
  uploadId: string | null
  error: string | null
  busy: boolean
}

/** Sem tag, ou `:latest`: o deploy fica imprevisível (cada pull pode trazer outra versão). */
export function imageTagWarning(image: string): string | null {
  const ref = image.trim()
  if (!ref || ref.includes('@sha256:')) return null
  const last = ref.slice(ref.lastIndexOf('/') + 1)
  const colon = last.lastIndexOf(':')
  const tag = colon < 0 ? null : last.slice(colon + 1)
  if (!tag)
    return 'Sem tag: o Docker usa :latest. Prefira uma versão fixa (ex.: nginx:1.27) para o redeploy ser previsível.'
  if (tag === 'latest')
    return ':latest muda sem aviso. Prefira uma versão fixa (ex.: nginx:1.27) para o redeploy ser previsível.'
  return null
}

function isSshGit(url: string): boolean {
  const u = url.trim()
  return u.startsWith('git@') || u.startsWith('ssh://')
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 63)
}

function suggestName(type: SourceType, image: string, gitUrl: string, file: File | null): string {
  if (type === 'image' && image.trim()) {
    const last = image.trim().split('@')[0]!.split('/').pop() ?? ''
    return slug(last.split(':')[0] ?? '')
  }
  if (type === 'git' && gitUrl.trim()) {
    const last = gitUrl.trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? ''
    return slug(last.replace(/\.git$/, ''))
  }
  if (type === 'upload' && file) return slug(file.name.replace(/\.(tar\.gz|tgz)$/i, ''))
  return ''
}

const toInt = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN)
const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535
const VOLUME_TARGET = /^\/[^\0:]*$/

export function NewAppPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [step, setStep] = useState<StepId>('source')

  const { hostId } = useHost()

  // Origem
  const [choice, setChoice] = useState<SourceChoice>('image')
  const [sourceType, setSourceType] = useState<SourceType>('image')
  const [template, setTemplate] = useState<AppTemplate | null>(null)
  const [image, setImage] = useState('')
  const [git, setGit] = useState<GitState>({
    url: '',
    branch: 'main',
    context: '.',
    dockerfile: 'Dockerfile',
    autoDeploy: false,
  })
  const [build, setBuild] = useState({ context: '.', dockerfile: 'Dockerfile' })
  const [upload, setUpload] = useState<UploadState | null>(null)
  const uploadHandle = useRef<UploadHandle<{ uploadId: string }> | null>(null)
  const [compose, setCompose] = useState(DEFAULT_COMPOSE)

  // Nome, variáveis, portas
  const [name, setName] = useState('')
  const [env, setEnv] = useState<EnvRow[]>([])
  const [ports, setPorts] = useState<PortRow[]>([])
  const [volumes, setVolumes] = useState<VolumeRow[]>([])
  const [memoryMb, setMemoryMb] = useState('')
  const [cpus, setCpus] = useState('')

  const [created, setCreated] = useState(false)
  const touched =
    template !== null ||
    image !== '' ||
    git.url !== '' ||
    upload !== null ||
    compose !== DEFAULT_COMPOSE ||
    name !== '' ||
    env.length > 0 ||
    ports.length > 0
  useUnsavedGuard(touched && !created, 'O app ainda não foi criado. Sair e descartar o que foi preenchido?')

  useEffect(() => () => uploadHandle.current?.abort(), [])
  // O pacote enviado fica no servidor que o recebeu: trocar de servidor exige enviar de novo.
  const uploadHost = useRef(hostId)
  useEffect(() => {
    if (uploadHost.current === hostId) return
    uploadHost.current = hostId
    uploadHandle.current?.abort()
    setUpload(null)
  }, [hostId])

  const apps = useOp('apps.list', {})
  const stacks = useOp('stacks.list', {})

  const steps: StepId[] =
    sourceType === 'compose' ? ['source', 'name', 'env', 'review'] : ['source', 'name', 'env', 'ports', 'review']

  // --- Validação por passo ---
  const sourceError = (() => {
    if (choice === 'template' && !template) return 'Escolha um modelo.'
    switch (sourceType) {
      case 'image':
        return image.trim() ? null : 'Informe a imagem.'
      case 'git':
        return git.url.trim() ? (git.branch.trim() ? null : 'Informe o branch.') : 'Informe a URL do repositório.'
      case 'upload':
        return upload?.uploadId ? null : upload?.busy ? 'Aguarde o envio terminar.' : 'Envie o .tar.gz.'
      case 'compose':
        return compose.trim() ? null : 'Escreva o compose.'
    }
  })()

  const nameParse = StackName.safeParse(name)
  const nameTaken = !!apps.data?.some((a) => a.name === name) || !!stacks.data?.some((s) => s.name === name)
  const nameError = !name
    ? 'Escolha um nome.'
    : !nameParse.success
      ? 'Use letras minúsculas, números, ponto, hífen ou _ (até 63, começando com letra ou número).'
      : nameTaken
        ? 'Já existe um app ou stack com esse nome.'
        : null

  const envError = envErrors(env).size > 0 ? 'Corrija as variáveis destacadas.' : null

  const portIssues = useMemo(() => {
    const errs = new Map<number, string>()
    const hosts = new Map<string, number>()
    for (const p of ports) {
      const c = toInt(p.container)
      const h = toInt(p.host)
      if (!validPort(c)) errs.set(p.id, 'Porta do container inválida (1–65535).')
      else if (!validPort(h)) errs.set(p.id, 'Porta do servidor inválida (1–65535).')
      else {
        const k = `${h}/${p.protocol}`
        if (hosts.has(k)) errs.set(p.id, `A porta ${h}/${p.protocol} já está em uso por outra linha.`)
        hosts.set(k, p.id)
      }
    }
    return errs
  }, [ports])
  const volumeIssues = new Map(
    volumes
      .filter((v) => !VOLUME_TARGET.test(v.target.trim()))
      .map((v) => [v.id, 'Caminho absoluto dentro do container (ex.: /data).']),
  )
  const mem = memoryMb.trim() ? toInt(memoryMb) : undefined
  const cpu = cpus.trim() ? Number(cpus.replace(',', '.')) : undefined
  const limitsError =
    mem !== undefined && (!Number.isInteger(mem) || mem < 16 || mem > 262_144)
      ? 'Memória entre 16 e 262144 MB.'
      : cpu !== undefined && (!Number.isFinite(cpu) || cpu < 0.1 || cpu > 128)
        ? 'CPUs entre 0,1 e 128.'
        : null
  const portsError = portIssues.size || volumeIssues.size ? 'Corrija as portas e volumes destacados.' : limitsError

  const stepError: Record<StepId, string | null> = {
    source: sourceError,
    name: nameError,
    env: envError,
    ports: sourceType === 'compose' ? null : portsError,
    review: null,
  }

  const spec: SpecInput | null = useMemo(() => {
    if (sourceError || nameError || envError || (sourceType !== 'compose' && portsError)) return null
    const source: SpecInput['source'] =
      sourceType === 'image'
        ? { type: 'image', image: image.trim() }
        : sourceType === 'git'
          ? {
              type: 'git',
              url: git.url.trim(),
              branch: git.branch.trim(),
              context: git.context.trim() || '.',
              dockerfile: git.dockerfile.trim() || 'Dockerfile',
              autoDeploy: git.autoDeploy,
            }
          : sourceType === 'upload'
            ? {
                type: 'upload',
                uploadId: upload!.uploadId!,
                context: build.context.trim() || '.',
                dockerfile: build.dockerfile.trim() || 'Dockerfile',
              }
            : { type: 'compose', compose }
    const s: SpecInput = { name, source, env: envRowsToSpec(env) }
    if (sourceType !== 'compose') {
      s.ports = ports.map((p) => ({
        container: toInt(p.container),
        host: toInt(p.host),
        bind: p.bind,
        protocol: p.protocol,
      }))
      s.volumes = volumes.map((v) => ({ target: v.target.trim(), kind: v.kind }))
      if (mem !== undefined) s.memoryMb = mem
      if (cpu !== undefined) s.cpus = cpu
    }
    return s
  }, [
    sourceError,
    nameError,
    envError,
    portsError,
    sourceType,
    image,
    git,
    upload,
    build,
    compose,
    name,
    env,
    ports,
    volumes,
    mem,
    cpu,
  ])

  const idx = steps.indexOf(step)
  const firstInvalid = steps.findIndex((s) => stepError[s] !== null)
  const canReach = (i: number) => firstInvalid < 0 || i <= firstInvalid

  const goTo = (s: StepId) => {
    if (s === 'name' && !name) {
      const suggestion = suggestName(sourceType, image, git.url, upload?.file ?? null)
      if (suggestion) setName(suggestion)
    }
    setStep(s)
    window.scrollTo({ top: 0 })
  }

  const startUpload = (file: File) => {
    uploadHandle.current?.abort()
    if (!/\.(tar\.gz|tgz)$/i.test(file.name)) {
      setUpload({ file, loaded: 0, uploadId: null, error: 'Escolha um arquivo .tar.gz (ou .tgz).', busy: false })
      return
    }
    setUpload({ file, loaded: 0, uploadId: null, error: null, busy: true })
    // Este servidor: /api/uploads; outro: /api/hosts/:id/uploads (o painel repassa o stream).
    const h = uploadRaw<{ uploadId: string }>(`${hostStreamBase(hostId)}/uploads`, file, (p) =>
      setUpload((u) => (u && u.file === file ? { ...u, loaded: p.loaded } : u)),
    )
    uploadHandle.current = h
    h.promise.then(
      (out) =>
        setUpload((u) => (u && u.file === file ? { ...u, loaded: file.size, uploadId: out.uploadId, busy: false } : u)),
      (err) => {
        if (isUploadAborted(err)) return
        setUpload((u) => (u && u.file === file ? { ...u, busy: false, error: errorMessage(err) } : u))
      },
    )
  }

  const chooseSource = (c: SourceChoice) => {
    setChoice(c)
    if (c === 'template') return
    setSourceType(c)
    // Saiu do modelo: o que ele preencheu fica, mas as notas dele deixam de valer.
    setTemplate(null)
  }

  /** Preenche o assistente inteiro com o spec do modelo (tudo continua editável, a tag inclusive). */
  const pickTemplate = (t: AppTemplate) => {
    const sp = t.spec
    setTemplate(t)
    setSourceType(sp.source.type)
    if (sp.source.type === 'image') setImage(sp.source.image)
    else if (sp.source.type === 'git')
      setGit({
        url: sp.source.url,
        branch: sp.source.branch ?? 'main',
        context: sp.source.context ?? '.',
        dockerfile: sp.source.dockerfile ?? 'Dockerfile',
        autoDeploy: sp.source.autoDeploy ?? false,
      })
    else if (sp.source.type === 'compose') setCompose(sp.source.compose)
    setName(sp.name)
    setEnv(
      (sp.env ?? []).map((e) =>
        e.generate
          ? newEnvRow({ key: e.key, generate: true, secret: true })
          : newEnvRow({ key: e.key, value: e.value ?? '', secret: !!e.secret }),
      ),
    )
    setPorts(
      (sp.ports ?? []).map((x) => ({
        id: nextId(),
        container: String(x.container),
        host: String(x.host),
        bind: x.bind ?? 'tailscale',
        protocol: x.protocol ?? 'tcp',
      })),
    )
    setVolumes((sp.volumes ?? []).map((v) => ({ id: nextId(), target: v.target, kind: v.kind ?? 'volume' })))
    setMemoryMb(sp.memoryMb !== undefined ? String(sp.memoryMb) : '')
    setCpus(sp.cpus !== undefined ? String(sp.cpus) : '')
  }

  const create = useOpMutation('app.create', {
    success: () => `App ${name} criado. Deploy iniciado.`,
    errorPrefix: () => 'Criar app',
    invalidate: APP_READS,
    onSuccess: (out) => {
      setCreated(true)
      // Deixa o guard de "não salvo" desligar antes de navegar.
      window.setTimeout(
        () =>
          navigate(`/apps/${encodeURIComponent(name)}?tab=deploys&deployment=${encodeURIComponent(out.deploymentId)}`),
        0,
      )
    },
  })

  if (!can('stacks.write')) return <Empty>Você não tem permissão para criar apps.</Empty>

  return (
    <div className="flex flex-col">
      <Link to="/apps" className="text-muted hover:text-fg mb-3 inline-flex w-fit items-center gap-1 text-sm">
        ← Apps
      </Link>
      <PageHeader title="Novo app" subtitle="O Zelador gera o compose, versiona como stack e faz o deploy." />

      <ol className="mb-4 flex flex-wrap gap-1" aria-label="Passos">
        {steps.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              disabled={!canReach(i)}
              onClick={() => goTo(s)}
              aria-current={s === step ? 'step' : undefined}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                s === step ? 'bg-accent text-accent-fg' : i < idx ? 'bg-accent-soft text-fg' : 'bg-surface-3 text-muted'
              }`}
            >
              <span className="tabular-nums">{i + 1}</span> {STEP_LABELS[s]}
            </button>
          </li>
        ))}
      </ol>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {template && <TemplateNotes t={template} />}
          {step === 'source' && (
            <SourceStep
              choice={choice}
              setChoice={chooseSource}
              template={template}
              onPickTemplate={pickTemplate}
              sourceType={sourceType}
              image={image}
              setImage={setImage}
              git={git}
              setGit={setGit}
              build={build}
              setBuild={setBuild}
              upload={upload}
              onPickFile={startUpload}
              onCancelUpload={() => {
                uploadHandle.current?.abort()
                setUpload(null)
              }}
              compose={compose}
              setCompose={setCompose}
            />
          )}
          {step === 'name' && (
            <NameStep name={name} setName={setName} error={nameError} gitUrl={sourceType === 'git' ? git.url : ''} />
          )}
          {step === 'env' && (
            <section className="card flex flex-col gap-3 p-3 md:p-4">
              <StepTitle
                title="Variáveis de ambiente"
                hint="Segredos ficam só no .env do servidor e voltam mascarados. “Gerar automaticamente” cria um valor forte (senhas, chaves de API)."
              />
              <EnvEditor rows={env} onChange={setEnv} />
            </section>
          )}
          {step === 'ports' && (
            <PortsStep
              ports={ports}
              setPorts={setPorts}
              portIssues={portIssues}
              volumes={volumes}
              setVolumes={setVolumes}
              volumeIssues={volumeIssues}
              memoryMb={memoryMb}
              setMemoryMb={setMemoryMb}
              cpus={cpus}
              setCpus={setCpus}
              limitsError={limitsError}
            />
          )}
          {step === 'review' && spec && (
            <ReviewStep spec={spec} creating={create.isPending} onCreate={() => create.mutate({ spec })} />
          )}
          {step === 'review' && !spec && (
            <ErrorBox error={new Error('Há passos com erro. Volte e corrija antes de revisar.')} />
          )}

          <div className="flex flex-wrap items-center gap-2">
            {idx > 0 && (
              <button type="button" className="btn" onClick={() => goTo(steps[idx - 1]!)}>
                ← Voltar
              </button>
            )}
            {stepError[step] && <span className="text-warn text-xs">{stepError[step]}</span>}
            {step !== 'review' && (
              <button
                type="button"
                className="btn btn-primary ml-auto"
                disabled={stepError[step] !== null}
                onClick={() => goTo(steps[idx + 1]!)}
              >
                Próximo →
              </button>
            )}
          </div>
        </div>

        <Summary
          template={template?.name ?? null}
          sourceType={sourceType}
          sourceLabel={
            sourceType === 'image'
              ? image
              : sourceType === 'git'
                ? `${git.url}${git.branch ? `#${git.branch}` : ''}${git.autoDeploy ? ' · deploy automático' : ''}`
                : sourceType === 'upload'
                  ? (upload?.file.name ?? '')
                  : `${compose.split('\n').length} linhas`
          }
          name={name}
          env={env}
          ports={sourceType === 'compose' ? null : ports}
          volumes={sourceType === 'compose' ? null : volumes}
          memoryMb={memoryMb}
          cpus={cpus}
        />
      </div>
    </div>
  )
}

function StepTitle({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div>
      <h2 className="text-base font-semibold">{title}</h2>
      {hint && <p className="text-muted mt-0.5 text-sm">{hint}</p>}
    </div>
  )
}

function Field({
  label,
  children,
  hint,
  htmlFor,
}: {
  label: string
  children: ReactNode
  hint?: ReactNode
  htmlFor?: string
}) {
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <div className="text-muted mt-1 text-xs">{hint}</div>}
    </div>
  )
}

// --- Passo 1: origem ------------------------------------------------------------------

interface SourceStepProps {
  choice: SourceChoice
  setChoice: (c: SourceChoice) => void
  template: AppTemplate | null
  onPickTemplate: (t: AppTemplate) => void
  sourceType: SourceType
  image: string
  setImage: (v: string) => void
  git: GitState
  setGit: (v: GitState) => void
  build: { context: string; dockerfile: string }
  setBuild: (v: { context: string; dockerfile: string }) => void
  upload: UploadState | null
  onPickFile: (f: File) => void
  onCancelUpload: () => void
  compose: string
  setCompose: (v: string) => void
}

function SourceStep(p: SourceStepProps) {
  const tagWarn = imageTagWarning(p.image)
  // Com "Modelo", os campos da origem que ele preencheu aparecem embaixo da grade (para trocar a tag, por exemplo).
  const fields: SourceType | null = p.choice === 'template' ? (p.template ? p.sourceType : null) : p.choice
  return (
    <section className="card flex flex-col gap-4 p-3 md:p-4">
      <StepTitle title="De onde vem o app?" />
      <div
        className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5"
        role="radiogroup"
        aria-label="Origem"
      >
        {SOURCE_OPTIONS.map((o) => (
          <button
            key={o.type}
            type="button"
            role="radio"
            aria-checked={p.choice === o.type}
            onClick={() => p.setChoice(o.type)}
            className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors ${
              p.choice === o.type ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
            }`}
          >
            <span className="text-sm font-semibold">{o.title}</span>
            <span className="text-muted text-xs">{o.text}</span>
          </button>
        ))}
      </div>

      {p.choice === 'template' && <TemplateGrid selected={p.template?.id ?? null} onPick={p.onPickTemplate} />}

      {fields === 'image' && (
        <Field label="Imagem" htmlFor="src-image" hint="Ex.: nginx:1.27-alpine, ghcr.io/dono/app:1.4.0">
          <input
            id="src-image"
            className="input font-mono"
            value={p.image}
            placeholder="nginx:1.27-alpine"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => p.setImage(e.target.value)}
          />
          {tagWarn && <div className="bg-warn-soft text-warn mt-2 rounded-md px-2.5 py-1.5 text-xs">{tagWarn}</div>}
        </Field>
      )}

      {fields === 'git' && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <Field
              label="URL do repositório"
              htmlFor="src-git-url"
              hint="Público: https://github.com/dono/repo. Privado: git@github.com:dono/repo.git (com deploy key)."
            >
              <input
                id="src-git-url"
                className="input font-mono"
                value={p.git.url}
                placeholder="https://github.com/dono/repo"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => p.setGit({ ...p.git, url: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Branch" htmlFor="src-git-branch">
            <input
              id="src-git-branch"
              className="input font-mono"
              value={p.git.branch}
              onChange={(e) => p.setGit({ ...p.git, branch: e.target.value })}
            />
          </Field>
          <Field label="Contexto do build" htmlFor="src-git-ctx" hint="Pasta dentro do repositório (. = raiz).">
            <input
              id="src-git-ctx"
              className="input font-mono"
              value={p.git.context}
              onChange={(e) => p.setGit({ ...p.git, context: e.target.value })}
            />
          </Field>
          <Field label="Dockerfile" htmlFor="src-git-df" hint="Relativo ao contexto.">
            <input
              id="src-git-df"
              className="input font-mono"
              value={p.git.dockerfile}
              onChange={(e) => p.setGit({ ...p.git, dockerfile: e.target.value })}
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2 text-sm select-none md:col-span-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={p.git.autoDeploy}
              onChange={(e) => p.setGit({ ...p.git, autoDeploy: e.target.checked })}
            />
            <span>
              Deploy automático a cada push
              <span className="text-muted block text-xs">
                O servidor confere o branch a cada 2 min e faz o deploy sozinho quando chega commit novo. Dá para mudar
                depois na página do app.
              </span>
            </span>
          </label>
          {isSshGit(p.git.url) && (
            <div className="bg-info-soft text-info rounded-md px-3 py-2 text-xs md:col-span-2">
              Repositório por SSH: o servidor precisa de uma <strong>deploy key</strong> (chave só de leitura deste
              repositório). No próximo passo, depois de escolher o nome, clique em “Gerar deploy key” e cadastre a chave
              pública no GitHub.
            </div>
          )}
        </div>
      )}

      {fields === 'upload' && (
        <div className="flex flex-col gap-3">
          <div className="bg-surface-2 rounded-md px-3 py-2 text-xs">
            <div className="text-muted mb-1">Crie o pacote na pasta do projeto (sem node_modules e .git):</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="bg-code-bg text-code-fg min-w-0 flex-1 overflow-x-auto rounded px-2 py-1 font-mono whitespace-nowrap">
                tar --exclude=node_modules --exclude=.git -czf app.tar.gz -C minha-pasta .
              </code>
              <CopyButton text="tar --exclude=node_modules --exclude=.git -czf app.tar.gz -C minha-pasta ." />
            </div>
            <div className="text-muted mt-1">
              O pacote precisa ter um Dockerfile. Máximo 500 MB; links simbólicos e caminhos com .. são recusados.
            </div>
          </div>
          <Field label="Pacote (.tar.gz)" htmlFor="src-upload">
            <input
              id="src-upload"
              type="file"
              accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
              className="text-sm"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) p.onPickFile(f)
                e.target.value = ''
              }}
            />
          </Field>
          {p.upload && <UploadStatus u={p.upload} onCancel={p.onCancelUpload} />}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Contexto do build" htmlFor="src-up-ctx" hint="Pasta dentro do pacote (. = raiz).">
              <input
                id="src-up-ctx"
                className="input font-mono"
                value={p.build.context}
                onChange={(e) => p.setBuild({ ...p.build, context: e.target.value })}
              />
            </Field>
            <Field label="Dockerfile" htmlFor="src-up-df" hint="Relativo ao contexto.">
              <input
                id="src-up-df"
                className="input font-mono"
                value={p.build.dockerfile}
                onChange={(e) => p.setBuild({ ...p.build, dockerfile: e.target.value })}
              />
            </Field>
          </div>
        </div>
      )}

      {fields === 'compose' && (
        <div className="flex flex-col gap-2">
          <div className="text-muted text-xs">
            Compose completo. Prefira publicar portas em <code className="font-mono">127.0.0.1</code> ou no IP do
            Tailscale; a revisão aponta o que for arriscado.
          </div>
          <Suspense fallback={<Spinner label="Carregando editor…" />}>
            <ComposeEditor
              value={p.compose}
              onChange={p.setCompose}
              readOnly={false}
              label="Compose do app"
              className="h-[50vh] min-h-[280px]"
            />
          </Suspense>
        </div>
      )}
    </section>
  )
}

// --- Modelos ---------------------------------------------------------------------------

function TemplateGrid({ selected, onPick }: { selected: string | null; onPick: (t: AppTemplate) => void }) {
  const q = useOp('apps.templates', {}, { staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false })
  if (q.isPending) return <Spinner label="Carregando modelos…" />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  if (!q.data.length) return <Empty>Nenhum modelo disponível neste servidor.</Empty>
  return (
    <div className="flex flex-col gap-2">
      <div className="text-muted text-xs">
        Escolher um modelo preenche o assistente inteiro (nome, imagem, variáveis, portas e volumes). Dá para mudar tudo
        depois, a versão inclusive.
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3" role="radiogroup" aria-label="Modelos">
        {q.data.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={selected === t.id}
            onClick={() => onPick(t)}
            className={`flex min-w-0 flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors ${
              selected === t.id ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
            }`}
          >
            <span className="text-sm font-semibold">{t.name}</span>
            <span className="text-muted text-xs">{t.description}</span>
            {t.spec.source.type === 'image' && (
              <span className="text-muted max-w-full truncate font-mono text-[11px]">{t.spec.source.image}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Texto das notas com `código` entre crases. */
function NoteText({ text }: { text: string }) {
  const parts = text.split('`')
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} className="bg-surface-3 rounded px-1 font-mono">
            {part}
          </code>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

function TemplateNotes({ t }: { t: AppTemplate }) {
  return (
    <section className="bg-info-soft text-info rounded-lg px-3 py-2.5 text-xs" aria-label={`Notas do modelo ${t.name}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold">Modelo: {t.name}</span>
        <a href={t.website} target="_blank" rel="noopener noreferrer" className="break-all underline">
          {t.website.replace(/^https?:\/\//, '')}
        </a>
      </div>
      {t.notes.length > 0 && (
        <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4">
          {t.notes.map((n, i) => (
            <li key={i}>
              <NoteText text={n} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function UploadStatus({ u, onCancel }: { u: UploadState; onCancel: () => void }) {
  const pct = u.file.size > 0 ? Math.min(100, Math.round((u.loaded / u.file.size) * 100)) : 100
  return (
    <div className="border-line flex flex-col gap-1.5 rounded-md border p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-mono">{u.file.name}</span>
        <span className="text-muted">{formatBytes(u.file.size)}</span>
        {u.uploadId && <span className="badge bg-ok-soft text-ok">enviado</span>}
        {u.busy && (
          <button type="button" className="btn btn-sm ml-auto" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
      {(u.busy || u.uploadId) && (
        <div
          className="bg-surface-3 h-1.5 overflow-hidden rounded-full"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`h-full ${u.uploadId ? 'bg-ok' : 'bg-accent'} transition-[width]`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
      {u.busy && <span className="text-muted">Enviando… {pct}%</span>}
      {u.error && <span className="text-err">{u.error}</span>}
    </div>
  )
}

// --- Passo 2: nome ---------------------------------------------------------------------

function NameStep({
  name,
  setName,
  error,
  gitUrl,
}: {
  name: string
  setName: (v: string) => void
  error: string | null
  gitUrl: string
}) {
  const key = useOpMutation('app.deploy_key', { errorPrefix: () => 'Deploy key' })
  return (
    <section className="card flex flex-col gap-4 p-3 md:p-4">
      <StepTitle
        title="Nome do app"
        hint="Vira o nome do stack (pasta) e o prefixo dos containers. Não dá para mudar depois."
      />
      <Field label="Nome" htmlFor="app-name">
        <input
          id="app-name"
          className="input font-mono"
          value={name}
          placeholder="meu-app"
          maxLength={63}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={!!name && !!error}
          onChange={(e) => setName(e.target.value.toLowerCase())}
        />
        {name && error && <div className="text-err mt-1 text-xs">{error}</div>}
      </Field>

      {isSshGit(gitUrl) && (
        <div className="border-line flex flex-col gap-2 rounded-md border p-3">
          <div className="text-sm font-semibold">Deploy key</div>
          <p className="text-muted text-xs">
            O servidor gera um par de chaves só para este app. Cadastre a chave pública em{' '}
            <strong>GitHub → repositório → Settings → Deploy keys → Add</strong> (deixe <em>somente leitura</em>, sem
            “Allow write access”). Depois siga para o próximo passo.
          </p>
          {!key.data && (
            <div>
              <button
                type="button"
                className="btn"
                disabled={!!error || key.isPending}
                onClick={() => key.mutate({ name })}
              >
                {key.isPending ? 'Gerando…' : 'Gerar deploy key'}
              </button>
              {error && <span className="text-muted ml-2 text-xs">Escolha um nome válido primeiro.</span>}
            </div>
          )}
          {key.data && (
            <div className="flex flex-col gap-2">
              <pre className="bg-code-bg text-code-fg overflow-x-auto rounded-md p-2 font-mono text-xs break-all whitespace-pre-wrap">
                {key.data.publicKey}
              </pre>
              <div className="flex items-center gap-2">
                <CopyButton text={key.data.publicKey} label="Copiar chave pública" />
                <span className="text-muted text-xs">Chave para o app {key.variables?.name}.</span>
              </div>
              {key.variables?.name !== name && (
                <div className="bg-warn-soft text-warn rounded-md px-2.5 py-1.5 text-xs">
                  Você mudou o nome depois de gerar a chave. Gere de novo para o nome atual.{' '}
                  <button type="button" className="underline" onClick={() => key.mutate({ name })}>
                    Gerar para {name}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

// --- Passo 4: portas, volumes, limites ------------------------------------------------

const BIND_OPTIONS: { value: PortBind; label: string; hint: string }[] = [
  { value: 'tailscale', label: 'Tailscale (padrão)', hint: 'Só acessível pela rede Tailscale.' },
  { value: 'local', label: 'Local', hint: 'Só no próprio servidor (127.0.0.1), para proxy reverso ou túnel.' },
  {
    value: 'all',
    label: 'Todas as interfaces',
    hint: 'LAN + IPv6: qualquer aparelho da rede local (e IPv6 público, se houver) alcança a porta.',
  },
]

const TUNNEL_PORTS = new Set([3000, 8080])

interface PortsStepProps {
  ports: PortRow[]
  setPorts: (v: PortRow[]) => void
  portIssues: Map<number, string>
  volumes: VolumeRow[]
  setVolumes: (v: VolumeRow[]) => void
  volumeIssues: Map<number, string>
  memoryMb: string
  setMemoryMb: (v: string) => void
  cpus: string
  setCpus: (v: string) => void
  limitsError: string | null
}

function PortsStep(p: PortsStepProps) {
  const updPort = (id: number, patch: Partial<PortRow>) =>
    p.setPorts(p.ports.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  const updVol = (id: number, patch: Partial<VolumeRow>) =>
    p.setVolumes(p.volumes.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  return (
    <>
      <section className="card flex flex-col gap-3 p-3 md:p-4">
        <StepTitle title="Portas" hint="Sem portas, o app só é alcançável por outros containers da mesma rede." />
        {p.ports.map((row) => {
          const err = p.portIssues.get(row.id)
          const bind = BIND_OPTIONS.find((b) => b.value === row.bind)!
          const host = toInt(row.host)
          return (
            <div key={row.id} className="border-line flex flex-col gap-2 rounded-md border p-2.5">
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-24">
                  <Field label="Container" htmlFor={`pc-${row.id}`}>
                    <input
                      id={`pc-${row.id}`}
                      className="input font-mono"
                      inputMode="numeric"
                      placeholder="80"
                      value={row.container}
                      onChange={(e) => updPort(row.id, { container: e.target.value })}
                    />
                  </Field>
                </div>
                <div className="w-24">
                  <Field label="Servidor" htmlFor={`ph-${row.id}`}>
                    <input
                      id={`ph-${row.id}`}
                      className="input font-mono"
                      inputMode="numeric"
                      placeholder="8081"
                      value={row.host}
                      onChange={(e) => updPort(row.id, { host: e.target.value })}
                    />
                  </Field>
                </div>
                <div className="min-w-[12rem] flex-1">
                  <Field label="Acesso" htmlFor={`pb-${row.id}`}>
                    <select
                      id={`pb-${row.id}`}
                      className="select"
                      value={row.bind}
                      onChange={(e) => updPort(row.id, { bind: e.target.value as PortBind })}
                    >
                      {BIND_OPTIONS.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <div className="w-24">
                  <Field label="Protocolo" htmlFor={`pp-${row.id}`}>
                    <select
                      id={`pp-${row.id}`}
                      className="select"
                      value={row.protocol}
                      onChange={(e) => updPort(row.id, { protocol: e.target.value as 'tcp' | 'udp' })}
                    >
                      <option value="tcp">tcp</option>
                      <option value="udp">udp</option>
                    </select>
                  </Field>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label="Remover porta"
                  onClick={() => p.setPorts(p.ports.filter((x) => x.id !== row.id))}
                >
                  ✕
                </button>
              </div>
              <div className="text-muted text-xs">{bind.hint}</div>
              {row.bind === 'all' && (
                <div className="bg-warn-soft text-warn rounded-md px-2.5 py-1.5 text-xs">
                  Atenção: a porta fica aberta para toda a rede local e, com IPv6, pode ficar exposta na internet. Use
                  só se precisar mesmo.
                </div>
              )}
              {row.bind === 'all' && TUNNEL_PORTS.has(host) && (
                <div className="bg-err-soft text-err rounded-md px-2.5 py-1.5 text-xs font-medium" role="alert">
                  Perigo: o Cloudflare Tunnel antigo deste servidor publica a porta {host} na internet. Este app ficaria
                  público. Escolha outra porta.
                </div>
              )}
              {err && <div className="text-err text-xs">{err}</div>}
            </div>
          )
        })}
        <div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              p.setPorts([...p.ports, { id: nextId(), container: '', host: '', bind: 'tailscale', protocol: 'tcp' }])
            }
          >
            + Adicionar porta
          </button>
        </div>
      </section>

      <section className="card flex flex-col gap-3 p-3 md:p-4">
        <StepTitle title="Volumes" hint="Onde o app guarda dados que precisam sobreviver a um redeploy." />
        {p.volumes.map((v) => {
          const err = p.volumeIssues.get(v.id)
          return (
            <div key={v.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="input min-w-[12rem] flex-1 font-mono"
                  placeholder="/data"
                  aria-label="Caminho dentro do container"
                  aria-invalid={!!err}
                  value={v.target}
                  onChange={(e) => updVol(v.id, { target: e.target.value })}
                />
                <select
                  className="select w-56"
                  aria-label="Tipo de volume"
                  value={v.kind}
                  onChange={(e) => updVol(v.id, { kind: e.target.value as VolumeRow['kind'] })}
                >
                  <option value="volume">Volume do Docker</option>
                  <option value="dir">Pasta no stack (./data/…)</option>
                </select>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label="Remover volume"
                  onClick={() => p.setVolumes(p.volumes.filter((x) => x.id !== v.id))}
                >
                  ✕
                </button>
              </div>
              {err && <div className="text-err text-xs">{err}</div>}
            </div>
          )
        })}
        <div className="text-muted text-xs">
          Pasta no stack: os arquivos aparecem no explorador de arquivos, dentro da pasta do app.
        </div>
        <div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => p.setVolumes([...p.volumes, { id: nextId(), target: '', kind: 'volume' }])}
          >
            + Adicionar volume
          </button>
        </div>
      </section>

      <section className="card flex flex-col gap-3 p-3 md:p-4">
        <StepTitle title="Limites (opcional)" hint="Evita que um app sozinho tome a máquina inteira." />
        <div className="grid grid-cols-2 gap-3 sm:max-w-md">
          <Field label="Memória (MB)" htmlFor="lim-mem">
            <input
              id="lim-mem"
              className="input"
              inputMode="numeric"
              placeholder="sem limite"
              value={p.memoryMb}
              onChange={(e) => p.setMemoryMb(e.target.value)}
            />
          </Field>
          <Field label="CPUs" htmlFor="lim-cpu">
            <input
              id="lim-cpu"
              className="input"
              inputMode="decimal"
              placeholder="sem limite"
              value={p.cpus}
              onChange={(e) => p.setCpus(e.target.value)}
            />
          </Field>
        </div>
        {p.limitsError && <div className="text-err text-xs">{p.limitsError}</div>}
      </section>
    </>
  )
}

// --- Passo final: revisar ---------------------------------------------------------------

function ReviewStep({ spec, creating, onCreate }: { spec: SpecInput; creating: boolean; onCreate: () => void }) {
  const preview = useOp('app.preview', { spec }, { staleTime: 0, refetchOnWindowFocus: false })
  const p = preview.data
  const dangers = p?.issues.filter((i) => i.level === 'danger').length ?? 0
  return (
    <section className="card flex flex-col gap-3 p-3 md:p-4">
      <StepTitle
        title="Revisar"
        hint="Este é o compose que será salvo no stack. Depois de criado, dá para editar em “Editar compose avançado”."
      />
      {preview.isPending && <Spinner label="Gerando o compose…" />}
      {preview.isError && <ErrorBox error={preview.error} onRetry={() => void preview.refetch()} />}
      {p && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${p.valid ? 'bg-ok-soft text-ok' : 'bg-err-soft text-err'}`}>
              {p.valid ? 'Compose válido' : 'Compose inválido'}
            </span>
            {dangers > 0 && <span className="text-err text-xs">Há itens perigosos: criar vai pedir confirmação.</span>}
          </div>
          {p.errors.length > 0 && (
            <ul className="text-err flex list-disc flex-col gap-0.5 pl-5 font-mono text-xs">
              {p.errors.map((e, i) => (
                <li key={i} className="break-words whitespace-pre-wrap">
                  {e}
                </li>
              ))}
            </ul>
          )}
          <IssueList issues={p.issues} />
          <Suspense fallback={<Spinner label="Carregando editor…" />}>
            <ComposeEditor value={p.compose} readOnly label="Compose gerado" className="h-[45vh] min-h-[240px]" />
          </Suspense>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn" disabled={preview.isFetching} onClick={() => void preview.refetch()}>
              Gerar de novo
            </button>
            <button
              type="button"
              className="btn btn-primary ml-auto"
              disabled={!p.valid || creating || preview.isFetching}
              onClick={onCreate}
            >
              {creating ? 'Criando…' : 'Criar e fazer deploy'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

// --- Resumo fixo -------------------------------------------------------------------------

interface SummaryProps {
  template: string | null
  sourceType: SourceType
  sourceLabel: string
  name: string
  env: EnvRow[]
  ports: PortRow[] | null
  volumes: VolumeRow[] | null
  memoryMb: string
  cpus: string
}

function Summary({ template, sourceType, sourceLabel, name, env, ports, volumes, memoryMb, cpus }: SummaryProps) {
  const keys = env.filter((e) => e.key.trim())
  return (
    <aside className="card h-fit p-3 text-sm lg:sticky lg:top-16" aria-label="Resumo">
      <div className="text-muted mb-2 text-xs font-semibold ">Resumo</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted">Origem</dt>
        <dd className="min-w-0">
          <span className="badge bg-surface-3 text-fg">{SOURCE_LABELS[sourceType]}</span>
          {template && <span className="badge bg-accent-soft text-fg ml-1">modelo {template}</span>}
          {sourceLabel && <div className="mt-0.5 font-mono break-all">{sourceLabel}</div>}
        </dd>
        <dt className="text-muted">Nome</dt>
        <dd className="font-mono break-all">{name || '—'}</dd>
        <dt className="text-muted">Variáveis</dt>
        <dd className="min-w-0">
          {keys.length ? (
            <div className="flex flex-wrap gap-1">
              {keys.map((e) => (
                <span key={e.id} className="badge bg-surface-2 text-fg font-mono font-normal">
                  {e.key}
                  {(e.secret || e.generate) && ' 🔒'}
                </span>
              ))}
            </div>
          ) : (
            '—'
          )}
        </dd>
        {ports && (
          <>
            <dt className="text-muted">Portas</dt>
            <dd className="font-mono">
              {ports.length
                ? ports.map((p) => (
                    <div key={p.id}>
                      {p.host || '?'}→{p.container || '?'}/{p.protocol}{' '}
                      <span className="text-muted font-sans">({p.bind})</span>
                    </div>
                  ))
                : '—'}
            </dd>
            <dt className="text-muted">Volumes</dt>
            <dd className="font-mono break-all">
              {volumes?.length ? volumes.map((v) => <div key={v.id}>{v.target || '?'}</div>) : '—'}
            </dd>
            <dt className="text-muted">Limites</dt>
            <dd>
              {memoryMb.trim() ? `${memoryMb} MB` : 'memória livre'} · {cpus.trim() ? `${cpus} CPUs` : 'CPU livre'}
            </dd>
          </>
        )}
      </dl>
    </aside>
  )
}
