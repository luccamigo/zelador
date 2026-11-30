import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { ApiFailure } from '../errors.js'

// scrypt (nativo do Node) no lugar do argon2id: sem dependência nativa na imagem Alpine.
// N=2^15, r=8 → ~32 MB por hash; parâmetros vão no próprio hash para permitir subir depois.
const PARAMS = { N: 2 ** 15, r: 8, p: 1 }
const KEY_LEN = 32

// Cada scrypt usa ~32 MB e uma thread do libuv: no máximo 2 ao mesmo tempo, e uma fila curta.
// Uma enxurrada de logins não trava o resto do core (arquivos, terminal, uploads).
let running = 0
const waiting: (() => void)[] = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) {
    if (waiting.length >= 32) throw new ApiFailure('rate_limited', 'muitas tentativas de login ao mesmo tempo; tente de novo em instantes')
    await new Promise<void>((r) => waiting.push(r))
  }
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

function derive(password: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> {
  return slot(() => deriveNow(password, salt, opts))
}

function deriveNow(password: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LEN, { ...opts, maxmem: 128 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    )
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS)
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$')
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, saltB64, keyB64] = stored.split('$')
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false
  const expected = Buffer.from(keyB64, 'base64')
  const key = await derive(password, Buffer.from(saltB64, 'base64'), { N: Number(n), r: Number(r), p: Number(p) })
  return key.length === expected.length && timingSafeEqual(key, expected)
}

// Usado quando o usuário não existe, para o login levar o mesmo tempo e não revelar quais nomes existem.
let dummyHash: Promise<string> | undefined
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'))
  return dummyHash
}
