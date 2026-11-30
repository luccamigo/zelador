import { AppTemplate } from '@capataz/shared'
import type { z } from 'zod'

/**
 * Modelos de apps comuns de homelab. Versões fixas (conferidas no registry em 2026-11-07);
 * o assistente deixa trocar a tag. Portas do host longe de 3000/8080 (rota antiga do Cloudflare Tunnel).
 * `{{host}}` vira o IP do Tailscale do servidor (ou localhost).
 */
const TEMPLATES: z.input<typeof AppTemplate>[] = [
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Monitora sites e serviços (HTTP, ping, portas) e avisa quando caem.',
    website: 'https://github.com/louislam/uptime-kuma',
    notes: ['Na primeira visita você cria o usuário de admin.'],
    spec: {
      name: 'uptime-kuma',
      source: { type: 'image', image: 'louislam/uptime-kuma:2.5.9' },
      env: [],
      ports: [{ container: 3001, host: 3001, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [{ target: '/app/data', kind: 'volume' }],
    },
  },
  {
    id: 'vaultwarden',
    name: 'Vaultwarden',
    description: 'Gerenciador de senhas compatível com os apps do Bitwarden.',
    website: 'https://github.com/dani-garcia/vaultwarden',
    notes: [
      'O cofre web só funciona em HTTPS (o navegador exige). Pelo IP do Tailscale em http ele não abre: use `tailscale serve` ou um proxy com TLS.',
      'Cadastro aberto para você criar a sua conta; depois mude SIGNUPS_ALLOWED para false e reinicie.',
      'ADMIN_TOKEN é gerado pelo servidor: é a senha da página /admin.',
    ],
    spec: {
      name: 'vaultwarden',
      source: { type: 'image', image: 'vaultwarden/server:1.37.5' },
      env: [
        { key: 'SIGNUPS_ALLOWED', value: 'true', secret: false },
        { key: 'ADMIN_TOKEN', generate: true, secret: true },
      ],
      ports: [{ container: 80, host: 8222, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [{ target: '/data', kind: 'volume' }],
    },
  },
  {
    id: 'freshrss',
    name: 'FreshRSS',
    description: 'Leitor de RSS e notícias, com app no celular (API compatível com Google Reader/Fever).',
    website: 'https://freshrss.org',
    notes: ['A instalação termina no navegador (escolha SQLite).'],
    spec: {
      name: 'freshrss',
      source: { type: 'image', image: 'freshrss/freshrss:1.30.4' },
      env: [
        { key: 'TZ', value: 'America/Sao_Paulo', secret: false },
        { key: 'CRON_MIN', value: '*/20', secret: false },
      ],
      ports: [{ container: 80, host: 8281, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [
        { target: '/var/www/FreshRSS/data', kind: 'volume' },
        { target: '/var/www/FreshRSS/extensions', kind: 'volume' },
      ],
    },
  },
  {
    id: 'gitea',
    name: 'Gitea',
    description: 'Seu próprio GitHub: repositórios git com interface web, issues e pull requests.',
    website: 'https://about.gitea.com',
    notes: ['Na instalação web, escolha SQLite3 e ajuste a URL base para http://{{host}}:3300/.', 'SSH dos repositórios na porta 2222.'],
    spec: {
      name: 'gitea',
      source: { type: 'image', image: 'gitea/gitea:28.3.0' },
      env: [
        { key: 'USER_UID', value: '1000', secret: false },
        { key: 'USER_GID', value: '1000', secret: false },
      ],
      ports: [
        { container: 3000, host: 3300, bind: 'tailscale', protocol: 'tcp' },
        { container: 22, host: 2222, bind: 'tailscale', protocol: 'tcp' },
      ],
      volumes: [{ target: '/data', kind: 'volume' }],
    },
  },
  {
    id: 'syncthing',
    name: 'Syncthing',
    description: 'Sincroniza pastas entre computador, celular e o servidor, sem nuvem.',
    website: 'https://syncthing.net',
    notes: ['Defina usuário e senha da interface no primeiro acesso (Ações → Configurações → GUI).'],
    spec: {
      name: 'syncthing',
      source: { type: 'image', image: 'syncthing/syncthing:2.1.7' },
      env: [
        { key: 'PUID', value: '1000', secret: false },
        { key: 'PGID', value: '1000', secret: false },
      ],
      ports: [
        { container: 8384, host: 8384, bind: 'tailscale', protocol: 'tcp' },
        { container: 22000, host: 22000, bind: 'tailscale', protocol: 'tcp' },
        { container: 22000, host: 22000, bind: 'tailscale', protocol: 'udp' },
      ],
      volumes: [{ target: '/var/syncthing', kind: 'volume' }],
    },
  },
  {
    id: 'homepage',
    name: 'Homepage',
    description: 'Página inicial do homelab, com atalhos e widgets dos seus serviços.',
    website: 'https://gethomepage.dev',
    notes: ['A configuração é em YAML na pasta /app/config (dá para editar pelo Arquivos, raiz Stacks, se escolher pasta no stack).'],
    spec: {
      name: 'homepage',
      source: { type: 'image', image: 'ghcr.io/gethomepage/homepage:v2.7.0' },
      env: [{ key: 'HOMEPAGE_ALLOWED_HOSTS', value: '{{host}}:3010', secret: false }],
      ports: [{ container: 3000, host: 3010, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [{ target: '/app/config', kind: 'dir' }],
    },
  },
  {
    id: 'changedetection',
    name: 'changedetection.io',
    description: 'Avisa quando uma página muda (preço, estoque, edital, notícia).',
    website: 'https://changedetection.io',
    notes: [],
    spec: {
      name: 'changedetection',
      source: { type: 'image', image: 'dgtlmoon/changedetection.io:0.70.2' },
      env: [],
      ports: [{ container: 5000, host: 5000, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [{ target: '/datastore', kind: 'volume' }],
    },
  },
  {
    id: 'stirling-pdf',
    name: 'Stirling PDF',
    description: 'Ferramentas de PDF no navegador: juntar, dividir, comprimir, OCR, assinar.',
    website: 'https://www.stirlingpdf.com',
    notes: ['Imagem grande (~1,5 GB).'],
    spec: {
      name: 'stirling-pdf',
      source: { type: 'image', image: 'stirlingtools/stirling-pdf:3.3.0' },
      env: [],
      ports: [{ container: 8080, host: 8090, bind: 'tailscale', protocol: 'tcp' }],
      volumes: [{ target: '/configs', kind: 'volume' }],
    },
  },
]

/** Os modelos com o IP já preenchido. Passam pelo schema: um modelo inválido quebra o teste, não o deploy. */
export function listTemplates(tailscaleIp: string | null): z.output<typeof AppTemplate>[] {
  const host = tailscaleIp ?? 'localhost'
  const fill = (s: string) => s.replaceAll('{{host}}', host)
  return TEMPLATES.map((t) =>
    AppTemplate.parse({
      ...t,
      notes: t.notes.map(fill),
      spec: { ...t.spec, env: (t.spec.env ?? []).map((e) => (e.value ? { ...e, value: fill(e.value) } : e)) },
    }),
  )
}
