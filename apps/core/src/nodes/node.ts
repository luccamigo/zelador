import { createHash, createHmac, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto'
import type { Db } from '../db.js'
import { ApiFailure } from '../errors.js'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const PAIR_TTL_MS = 10 * 60 * 1000

/** Impressão SHA-256 de um certificado PEM ('' sem certificado: só em HTTP, nos testes). */
export const caFingerprint = (pem: string | null) => (pem ? new X509Certificate(pem).fingerprint256 : '')

const normalize = (code: string) => code.trim().toUpperCase().replace(/[^0-9A-F]/g, '')

/**
 * Prova de posse do código, amarrada à CA que o painel enxergou. O código nunca trafega:
 * um intermediário na rede veria uma prova calculada sobre a CA dele, que o nó recusa,
 * e o código tem 80 bits (força bruta na prova não cabe nos 10 minutos de validade).
 */
export const pairingProof = (code: string, fingerprint: string) => createHmac('sha256', normalize(code)).update(fingerprint).digest('hex')

/** HMAC com a prova como chave: quem não sabe o código (e a CA certa) não calcula nem confere. */
export const pairingMac = (proof: string, label: 'hub' | 'node', ...parts: string[]) =>
  createHmac('sha256', proof).update([label, ...parts].join('|')).digest('hex')

/**
 * Lado do nó: código de pareamento (só no terminal do servidor), já amarrado à CA dele.
 * Guarda a prova (não o código) por 10 minutos: ela é a chave da troca mútua abaixo.
 */
export function createPairingCode(db: Db, ownCaFingerprint: string, now = Date.now()): string {
  const code = randomBytes(10).toString('hex').toUpperCase().match(/.{4}/g)!.join('-')
  db.prepare('delete from node_pairing where expires_at <= ?').run(now)
  db.prepare('insert into node_pairing (code_hash, expires_at) values (?, ?)').run(pairingProof(code, ownCaFingerprint), now + PAIR_TTL_MS)
  return code
}

/**
 * Pareamento mútuo. O painel manda HMAC(prova, "hub", nonce, nome) — nunca a prova —, o nó confere com a prova
 * que guardou (calculada sobre a CA DELE) e responde HMAC(prova, "node", nonce, token). Assim:
 *  - um intermediário que trocou a CA não tem a prova certa para enganar o nó;
 *  - um servidor falso que responde sozinho não sabe calcular a resposta, e o painel recusa.
 */
export function redeemPairingCode(db: Db, nonce: string, mac: string, hubName: string, now = Date.now()): { token: string; nodeMac: string } {
  const rows = db.prepare('select code_hash, expires_at from node_pairing where expires_at > ?').all(now) as { code_hash: string; expires_at: number }[]
  const want = Buffer.from(mac, 'hex')
  const match = rows.find((r) => {
    const got = Buffer.from(pairingMac(r.code_hash, 'hub', nonce, hubName), 'hex')
    return got.length === want.length && timingSafeEqual(got, want)
  })
  if (!match) {
    throw new ApiFailure(
      'forbidden',
      'código inválido ou expirado, ou o certificado que o painel viu não é o deste servidor (possível interceptação)',
    )
  }
  db.prepare('delete from node_pairing where code_hash = ?').run(match.code_hash)
  const token = `cpn_${randomBytes(32).toString('base64url')}`
  db.prepare('insert into node_tokens (token_hash, hub_name, created_at) values (?, ?, ?)').run(hash(token), hubName, now)
  return { token, nodeMac: pairingMac(match.code_hash, 'node', nonce, token) }
}

export function resolveNodeToken(db: Db, token: string, now = Date.now()): { hubName: string } | null {
  if (!token.startsWith('cpn_')) return null
  const row = db
    .prepare('select hub_name, last_used_at from node_tokens where token_hash = ? and revoked_at is null')
    .get(hash(token)) as { hub_name: string; last_used_at: number | null } | undefined
  if (!row) return null
  if (!row.last_used_at || now - row.last_used_at > 60_000) {
    db.prepare('update node_tokens set last_used_at = ? where token_hash = ?').run(now, hash(token))
  }
  return { hubName: row.hub_name }
}

export function revokeAllNodeTokens(db: Db, now = Date.now()) {
  return db.prepare('update node_tokens set revoked_at = ? where revoked_at is null').run(now).changes
}

/**
 * CA raiz deste servidor, servida pelo Caddy ao lado (só o certificado público).
 * Sem URL configurada (dev/testes em HTTP), não há CA.
 */
export async function ownCaPem(caUrl: string | null): Promise<string | null> {
  if (!caUrl) return null
  const res = await fetch(caUrl, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`não consegui ler a CA em ${caUrl} (HTTP ${res.status})`)
  const pem = await res.text()
  new X509Certificate(pem) // valida
  return pem
}
