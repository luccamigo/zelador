// Linux-only filesystem/process contracts are tested in the local Ubuntu WSL distribution.
// This copies sources into a disposable cache; it never loads deployment configuration.
import { spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const mode = process.argv[2] ?? 'test'
const port = process.env.PORT ?? '4810'
if (!/^\d+$/.test(port) || Number(port)<1 || Number(port)>65535) throw new Error('Invalid local port')
if (!['test', 'core', 'preview', 'prepare'].includes(mode)) throw new Error('Use test, core, preview or prepare')
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_CONFIG_|^GIT_ASKPASS$/.test(key)))
if (process.platform !== 'win32') {
  if (mode === 'prepare') { console.log('Local source ready.'); process.exit(0) }
  if (mode === 'preview') env.CAPATAZ_LOCAL_PREVIEW = '1'
  const args = mode === 'test' ? ['-w', '@capataz/core', 'test'] : ['exec', '--', 'tsx', 'apps/core/test/e2e-server.ts']
  const child = spawn('npm', args, { cwd: root, stdio: 'inherit', env })
  child.on('exit', (code) => process.exit(code ?? 1))
} else {
  const converted = spawnSync('wsl', ['-d', 'Ubuntu-24.04', '--', 'wslpath', '-a', root.replaceAll('\\', '/')], { encoding: 'utf8', env })
  if (converted.status !== 0) throw new Error('Local tests require the Ubuntu-24.04 WSL distribution on this PC.')
  const source = converted.stdout.trim()
  const child = spawn('wsl', ['-d', 'Ubuntu-24.04', '--', 'bash', `${source}/scripts/windows-sandbox.sh`, source, mode, port], { stdio: 'inherit', env })
  child.on('exit', (code) => process.exit(code ?? 1))
}
