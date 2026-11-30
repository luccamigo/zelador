import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Cadeia como a do Caddy `tls internal`: raiz → intermediária → folha (127.0.0.1). A raiz não vai no TLS. */
export function makeChain(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `capataz-tls-${name}-`))
  const f = (n: string) => join(dir, n)
  const ssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' })
  writeFileSync(f('ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n')
  writeFileSync(f('leaf.ext'), 'basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n')
  const key = (n: string) => ssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', f(`${n}.key`))
  key('root')
  ssl('req', '-x509', '-new', '-key', f('root.key'), '-subj', `/CN=${name} Root`, '-days', '3650', '-out', f('root.crt'), '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign')
  key('int')
  ssl('req', '-new', '-key', f('int.key'), '-subj', `/CN=${name} Intermediate`, '-out', f('int.csr'))
  ssl('x509', '-req', '-in', f('int.csr'), '-CA', f('root.crt'), '-CAkey', f('root.key'), '-CAcreateserial', '-days', '30', '-extfile', f('ca.ext'), '-out', f('int.crt'))
  key('leaf')
  ssl('req', '-new', '-key', f('leaf.key'), '-subj', '/CN=127.0.0.1', '-out', f('leaf.csr'))
  ssl('x509', '-req', '-in', f('leaf.csr'), '-CA', f('int.crt'), '-CAkey', f('int.key'), '-CAcreateserial', '-days', '7', '-extfile', f('leaf.ext'), '-out', f('leaf.crt'))
  const read = (n: string) => readFileSync(f(n), 'utf8')
  return { rootPem: read('root.crt'), key: read('leaf.key'), cert: read('leaf.crt') + read('int.crt') }
}
