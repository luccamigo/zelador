import { describe, expect, it } from 'vitest'
import { demux, DockerHost, mapContainer, parseHealth } from '../src/docker/host.js'
import { parseCpu, parseMem } from '../src/metrics.js'

describe('respostas do Docker', () => {
  it('aceita Ports e Labels null (achado 1 do spike)', () => {
    const c = mapContainer({
      Id: 'abcdef1234567890',
      Names: ['/jellyfin'],
      Image: 'jellyfin/jellyfin:latest',
      State: 'running',
      Status: 'Up 2 hours (healthy)',
      Created: 1700000000,
      Labels: null,
      Ports: null,
    })
    expect(c).toMatchObject({ id: 'abcdef123456', name: 'jellyfin', health: 'healthy', ports: [], stack: null })
  })

  it('mapeia portas publicadas, stack e protegido', () => {
    const c = mapContainer({
      Id: 'x',
      Names: ['/capataz'],
      Image: 'capataz',
      State: 'running',
      Status: 'Up',
      Created: 1,
      Labels: { 'com.docker.compose.project': 'capataz', 'capataz.protected': 'true' },
      Ports: [
        { PrivatePort: 8080, Type: 'tcp' },
        { IP: '127.0.0.1', PrivatePort: 443, PublicPort: 9443, Type: 'tcp' },
      ],
    })
    expect(c.ports).toEqual([{ ip: '127.0.0.1', publicPort: 9443, privatePort: 443, type: 'tcp' }])
    expect(c).toMatchObject({ stack: 'capataz', protected: true })
  })

  it('lê a saúde a partir do texto de status', () => {
    expect(parseHealth('Up 3 minutes (health: starting)')).toBe('starting')
    expect(parseHealth('Up 3 minutes (unhealthy)')).toBe('unhealthy')
    expect(parseHealth('Exited (0) 2 days ago')).toBe('none')
  })

  it('separa stdout/stderr multiplexados', () => {
    const frame = (stream: number, text: string) => {
      const body = Buffer.from(text)
      const header = Buffer.alloc(8)
      header[0] = stream
      header.writeUInt32BE(body.length, 4)
      return Buffer.concat([header, body])
    }
    expect(demux(Buffer.concat([frame(1, 'olá\n'), frame(2, 'erro\n')]))).toBe('olá\nerro\n')
  })
})

describe('detalhes do container', () => {
  it('mascara env, segredos no comando e rótulos sensíveis (revisão de segurança do commit 8cc3504)', async () => {
    const raw = {
      Id: 'abcdef1234567890',
      Name: '/app',
      Created: '2026-01-01T00:00:00Z',
      Config: {
        Image: 'app:1',
        Labels: {
          'com.docker.compose.project': 'app',
          'traefik.http.middlewares.auth.basicauth.users': 'admin:$apr1$abc$def',
          'app.db-url': 'postgres://app:s3nha@db/app',
        },
        Env: ['DB_PASSWORD=hunter2', 'TZ=America/Sao_Paulo'],
        Entrypoint: ['server'],
        Cmd: ['--db-password', 'hunter2', '--auth-token=tok123', '--port', '8080'],
      },
      State: { Status: 'running', Running: true, StartedAt: '2026-01-01T00:00:00Z' },
      HostConfig: { RestartPolicy: { Name: 'always' }, NetworkMode: 'bridge', Privileged: false },
      Mounts: null,
      NetworkSettings: { Networks: { bridge: {} } },
    }
    const fakeDocker = { getContainer: () => ({ inspect: async () => raw }) }
    const detail = await new DockerHost('local', fakeDocker as never).inspect('app')
    const json = JSON.stringify(detail)
    expect(json).not.toContain('hunter2')
    expect(json).not.toContain('tok123')
    expect(json).not.toContain('s3nha')
    expect(json).not.toContain('$apr1$')
    expect(detail.command).toBe('server --db-password «redacted» --auth-token=«redacted» --port 8080')
    expect(detail.env).toEqual([
      { key: 'DB_PASSWORD', value: '••••••' },
      { key: 'TZ', value: '••••••' },
    ])
    expect(detail.labels['com.docker.compose.project']).toBe('app')
  })
})

describe('/proc', () => {
  it('soma CPU e calcula RAM usada pelo MemAvailable', () => {
    expect(parseCpu('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3')).toEqual({ total: 1000, idle: 850 })
    expect(parseMem('MemTotal:       8000 kB\nMemFree:  100 kB\nMemAvailable:   6000 kB\n')).toEqual({
      totalBytes: 8000 * 1024,
      usedBytes: 2000 * 1024,
    })
  })
})
