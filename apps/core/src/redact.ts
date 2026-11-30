import { createHash } from 'node:crypto'
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '«redacted:private-key»'],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, '«redacted:jwt»'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '«redacted:aws-key»'],
  [/\b(?:sk-ant-[\w-]{10,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|cp[zn]_[\w-]{20,})/g, '«redacted:api-key»'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, '$1 «redacted»'],
  [/(\w+:\/\/)[^\s:@/]+:[^\s@/]+@/g, '$1«redacted»@'],
  // Flags com valor separado por espaço: --password xyz, --db-password xyz, --auth-token xyz.
  // `-p xyz` fica de fora (é porta em metade das ferramentas). Errar para mais é aceitável aqui.
  [/(--?[\w-]*(?:password|passwd|pass|secret|token|api[_-]?key|auth)[\w-]* +)(?!-)\S+/gi, '$1«redacted»'],
  // Chave sensível em qualquer posição do nome (DB_PASSWORD=x, POSTGRES_PASSWORD: x, "password":"x").
  [/((?:^|[^\w])["']?[\w.-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential)[\w.-]*["']?\s*[=:]\s*["']?)(?!«redacted)[^\s"',}]+/gim, '$1«redacted»'],
]

const SENSITIVE_KEY = /pass|secret|token|key|credential|cookie|authorization|basicauth|htpasswd/i

/**
 * Compose para quem só pode ler: além da redação normal, mascara valores de chaves sensíveis em
 * `environment` (POSTGRES_PASSWORD: x, - API_KEY=x), que a regra genérica não pega por causa do prefixo.
 */
export function redactCompose(text: string): string {
  return redact(text).replace(
    /^(\s*-?\s*["']?[\w.-]*(?:pass|secret|token|key|credential)[\w.-]*["']?\s*[:=]\s*)(?!\s*$).+$/gim,
    '$1«redacted»',
  )
}

/** Rótulos de container com valor mascarado quando a chave parece sensível (ex.: basicauth do Traefik). */
export function redactLabels(labels: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(labels).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? '«redacted»' : redact(v)]),
  )
}

export function redact(text: string): string {
  return PATTERNS.reduce((acc, [re, replacement]) => acc.replace(re, replacement), text)
}

// Campos de conteúdo (arquivo, compose) não vão inteiros para a auditoria: vão o tamanho e o hash.
const CONTENT_KEYS = new Set(['content', 'compose'])

/** Cópia de um valor qualquer com chaves sensíveis mascaradas, para ir para a auditoria. */
export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(redactValue)
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    // Variável de app ({key, value, secret}): o nome é útil, o valor de segredo nunca.
    const isEnvVar = typeof obj.key === 'string' && 'value' in obj && Object.keys(obj).every((k) => ['key', 'value', 'secret', 'generate'].includes(k))
    if (isEnvVar) {
      return { key: obj.key, value: obj.secret || obj.generate || SENSITIVE_KEY.test(String(obj.key)) ? '«redacted»' : redact(String(obj.value ?? '')), ...(obj.secret ? { secret: true } : {}), ...(obj.generate ? { generate: true } : {}) }
    }
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => {
        if (CONTENT_KEYS.has(k) && typeof v === 'string') return [k, `«${Buffer.byteLength(v)} bytes, sha256 ${createHash('sha256').update(v).digest('hex').slice(0, 16)}»`]
        return [k, SENSITIVE_KEY.test(k) && k !== 'key' ? '«redacted»' : redactValue(v)]
      }),
    )
  }
  return value
}

/**
 * Texto que vai para o agente dentro de <untrusted>: sem como fechar a marcação por dentro.
 * "<" vira o escape JSON (\u003c), que o modelo lê igual mas não forma tag.
 */
export function escapeUntrusted(text: string): string {
  return text.replace(/</g, '\\u003c')
}
