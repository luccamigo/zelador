import { describe, expect, it } from 'vitest'
import { listTags, newerTag, parseImageRef } from '../src/updates/registry.js'

describe('referência de imagem', () => {
  it('Docker Hub, oficial, GHCR, lscr, porta e digest', () => {
    expect(parseImageRef('jellyfin/jellyfin:10.10.7')).toEqual({ registry: 'registry-1.docker.io', repo: 'jellyfin/jellyfin', tag: '10.10.7' })
    expect(parseImageRef('postgres')).toEqual({ registry: 'registry-1.docker.io', repo: 'library/postgres', tag: 'latest' })
    expect(parseImageRef('ghcr.io/gethomepage/homepage:v2.7.0')).toMatchObject({ registry: 'ghcr.io', repo: 'gethomepage/homepage', tag: 'v2.7.0' })
    expect(parseImageRef('lscr.io/linuxserver/sonarr:4.0.15')).toMatchObject({ registry: 'ghcr.io', repo: 'linuxserver/sonarr' })
    expect(parseImageRef('registry.local:5000/app:1')).toMatchObject({ registry: 'registry.local:5000', repo: 'app', tag: '1' })
    expect(parseImageRef('nginx@sha256:abc')).toBeNull()
  })
})

describe('versão mais nova do mesmo jeito', () => {
  const tags = ['10.10.6', '10.10.7', '10.11.0', '10.11.2', '10.11.3-rc1', '11.0.0-beta', 'latest', '10.11', 'v10.12.0', '10.11.2-alpine']
  it('mesma forma, sem pré-lançamento, sem trocar sabor', () => {
    expect(newerTag('10.10.7', tags)).toMatchObject({ tag: '10.11.2', major: false })
    expect(newerTag('10.11.2', tags)).toBeNull()
    expect(newerTag('10.10', ['10.10', '10.11', '10.11.5', '11'])).toMatchObject({ tag: '10.11', major: false })
    expect(newerTag('10.10.7-alpine', tags)).toMatchObject({ tag: '10.11.2-alpine', major: false })
    expect(newerTag('latest', tags)).toBeNull()
    expect(newerTag('stable', tags)).toBeNull()
  })
  it('linuxserver: número de build no sufixo; troca de maior é marcada', () => {
    expect(newerTag('4.0.15.2941-ls290', ['4.0.15.2941-ls290', '4.0.15.2941-ls292', '4.0.16.2944-ls293', '5.0.0.1-ls1'])).toMatchObject({
      tag: '5.0.0.1-ls1',
      major: true,
    })
    expect(newerTag('v2.7.0', ['v2.7.0', 'v2.8.1', '2.9.0'])).toMatchObject({ tag: 'v2.8.1', major: false })
    expect(newerTag('2', ['1', '2', '3', '3.1'])).toMatchObject({ tag: '3', major: true })
    expect(newerTag('1.0.0-rc1', ['1.0.0-rc1', '1.0.0-rc2'])).toMatchObject({ tag: '1.0.0-rc2', major: false })
  })
})

describe('versão maior não esconde a menor', () => {
  it('com 11.0 disponível, a 10.11.2 continua como opção segura', () => {
    expect(newerTag('10.10.7', ['10.11.2', '11.0.0', '10.11.3-rc1'])).toEqual({ tag: '11.0.0', major: true, minorTag: '10.11.2' })
    expect(newerTag('10.11.2', ['10.11.2', '11.0.0'])).toEqual({ tag: '11.0.0', major: true, minorTag: null })
    expect(newerTag('10.10.7', ['10.11.2'])).toEqual({ tag: '10.11.2', major: false, minorTag: '10.11.2' })
  })
})

describe('listar tags', () => {
  it('pega token anônimo pelo desafio e segue a paginação', async () => {
    const calls: string[] = []
    const fake = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push(url)
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization
      if (url.startsWith('https://auth.example.com/token')) return Response.json({ token: 'T' })
      if (!auth) return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://auth.example.com/token",service="reg",scope="repository:a/b:pull"' } })
      if (url.includes('last=2')) return Response.json({ tags: ['3'] })
      return Response.json({ tags: ['1', '2'] }, { headers: { link: '</v2/a/b/tags/list?n=1000&last=2>; rel="next"' } })
    }) as unknown as typeof fetch
    expect(await listTags({ registry: 'reg.example.com', repo: 'a/b', tag: '1' }, fake)).toEqual(['1', '2', '3'])
    expect(calls.some((u) => u.includes('scope=repository%3Aa%2Fb%3Apull'))).toBe(true)
  })
})

describe('Docker Hub', () => {
  it('usa a API do Hub ordenada pela mais recente', async () => {
    const fake = (async (input: string | URL) => {
      const url = String(input)
      if (url.includes('page=2')) return Response.json({ results: [{ name: '1.0' }], next: null })
      return Response.json({ results: [{ name: '1.2' }, { name: 'latest' }], next: 'https://hub.docker.com/v2/repositories/library/x/tags?page=2' })
    }) as unknown as typeof fetch
    expect(await listTags({ registry: 'registry-1.docker.io', repo: 'library/x', tag: '1.0' }, fake)).toEqual(['1.2', 'latest', '1.0'])
  })
})

describe('consulta ao registry não vira porta para a rede interna', () => {
  it('desafio apontando para o proxy do Docker ou para http é recusado', async () => {
    for (const realm of ['http://socket-proxy:2375/containers/create', 'https://192.168.0.1/token', 'https://evil.com/token']) {
      const fake = (async (input: string | URL, init?: RequestInit) => {
        if (!(init?.headers as Record<string, string> | undefined)?.authorization) {
          return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer realm="${realm}",service="x"` } })
        }
        return Response.json({ tags: [] })
      }) as unknown as typeof fetch
      await expect(listTags({ registry: 'ghcr.io', repo: 'a/b', tag: '1' }, fake)).rejects.toThrow(/recusado|pede login/)
    }
  })
})

