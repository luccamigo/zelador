import http from 'node:http'
import { X509Certificate } from 'node:crypto'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import https from 'node:https'
import { ApiFailure } from '../errors.js'

/** Como falar com um nó: URL, CA raiz fixada no pareamento e token. */
export type NodeTarget = { url: string; caPem: string | null; token?: string }

export type NodeResponse = { status: number; body: unknown }

const MAX_JSON_BYTES = 2 * 1024 * 1024

function requestOpts(t: NodeTarget, allowHttp: boolean) {
  const url = new URL(t.url)
  if (url.protocol === 'http:' && !allowHttp) throw new ApiFailure('invalid_input', 'use https:// para outros servidores')
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ApiFailure('invalid_input', 'URL de servidor inválida')
  return url
}

/**
 * Chamada HTTP a um nó. Em HTTPS, só aceita a cadeia que termina na CA fixada (rejectUnauthorized + ca),
 * então o token nunca sai para outro servidor.
 */
export function nodeRequest(
  t: NodeTarget,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  opts: { allowHttp?: boolean; timeoutMs?: number } = {},
): Promise<NodeResponse> {
  const url = requestOpts(t, opts.allowHttp ?? false)
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const lib = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path,
        method,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
          ...(t.token ? { authorization: `Bearer ${t.token}` } : {}),
          'x-capataz-request': '1',
          ...headers,
        },
        ...(url.protocol === 'https:'
          ? { ca: t.caPem ?? undefined, rejectUnauthorized: true, servername: url.hostname.match(/^[\d.]+$/) ? undefined : url.hostname }
          : {}),
        timeout: opts.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          // Resposta de API de nó é pequena: um nó não enche a memória do painel.
          if (size > MAX_JSON_BYTES) return req.destroy(new Error('resposta grande demais do servidor'))
          chunks.push(c)
        })
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed: unknown = text
          try {
            parsed = text ? JSON.parse(text) : null
          } catch {
            // resposta não-JSON (ex.: proxy no caminho): devolve o texto
          }
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('o servidor não respondeu a tempo')))
    // Prazo total (não só de silêncio): um nó que pinga 1 byte a cada poucos segundos não segura a conexão.
    const deadline = setTimeout(() => req.destroy(new Error('o servidor demorou demais')), (opts.timeoutMs ?? 15_000) * 2)
    deadline.unref()
    req.on('close', () => clearTimeout(deadline))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

export type NodeStream = { status: number; headers: IncomingHttpHeaders; body: IncomingMessage }

/**
 * Como nodeRequest, mas em stream nos dois sentidos (arquivos, pacotes): nada fica em memória no painel.
 * O tempo limite é de inatividade (60 s sem bytes), não do total: um upload de 2 GB pode levar minutos.
 */
export function nodeStream(
  t: NodeTarget,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: ReadableStream<Uint8Array> | null,
  opts: { allowHttp?: boolean } = {},
): Promise<NodeStream> {
  const url = requestOpts(t, opts.allowHttp ?? false)
  const lib = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path,
        method,
        headers: { ...(t.token ? { authorization: `Bearer ${t.token}` } : {}), 'x-capataz-request': '1', ...headers },
        ...(url.protocol === 'https:'
          ? { ca: t.caPem ?? undefined, rejectUnauthorized: true, servername: url.hostname.match(/^[\d.]+$/) ? undefined : url.hostname }
          : {}),
      },
      (res) => resolve({ status: res.statusCode ?? 502, headers: res.headers, body: res }),
    )
    req.setTimeout(60_000, () => req.destroy(new Error('o servidor parou de responder')))
    req.on('error', reject)
    if (body) Readable.fromWeb(body as import('node:stream/web').ReadableStream).on('error', (e) => req.destroy(e)).pipe(req)
    else req.end()
  })
}

/** Onde o Caddy de cada servidor publica o certificado (público) da CA raiz dele. */
export const CA_PATH = '/.well-known/capataz-ca.pem'

/**
 * Primeiro contato (pareamento): ainda não há CA fixada. Lê a CA raiz publicada pelo nó sem verificar
 * o TLS (confiança no primeiro uso). Quem amarra essa CA ao servidor certo é a prova do código
 * (ver pairingProof): um intermediário que trocasse a CA não teria a prova aceita pelo nó.
 * A chamada seguinte (o pareamento) já exige que a cadeia apresentada termine nesta CA.
 */
export function fetchRootCa(urlText: string, allowHttp = false): Promise<string | null> {
  const url = requestOpts({ url: urlText, caPem: null }, allowHttp)
  if (url.protocol === 'http:') return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: url.hostname, port: url.port || 443, path: CA_PATH, method: 'GET', rejectUnauthorized: false, timeout: 10_000 },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          // Resposta de API de nó é pequena: um nó não enche a memória do painel.
          if (size > MAX_JSON_BYTES) return req.destroy(new Error('resposta grande demais do servidor'))
          chunks.push(c)
        })
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`o servidor não publica a CA em ${CA_PATH} (HTTP ${res.statusCode})`))
          const pem = Buffer.concat(chunks).toString('utf8')
          try {
            new X509Certificate(pem)
          } catch {
            return reject(new Error(`${CA_PATH} não contém um certificado válido`))
          }
          resolve(pem)
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('o servidor não respondeu a tempo')))
    req.on('error', reject)
    req.end()
  })
}
