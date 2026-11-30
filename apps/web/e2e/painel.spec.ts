import { expect, test, type Page } from '@playwright/test'
import { PASSWORD } from './constants'

const row = (page: Page, name: string) => page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) })

test.describe.configure({ mode: 'serial' })

test('reiniciar um container e ver na auditoria; protegido não para', async ({ page }) => {
  await page.goto('/apps?sel=capataz')
  await expect(row(page, 'capataz').getByRole('button', { name: 'Parar' })).toBeDisabled()
  await page.goto('/apps?sel=jellyfin')
  await row(page, 'jellyfin').getByRole('button', { name: 'Reiniciar' }).click()
  // Mudança simples: o painel confirma com um clique (sem digitar)
  const done = page.waitForResponse((r) => r.url().includes('/api/ops/container.restart') && r.status() === 200)
  await page.getByRole('dialog', {name:'Reiniciar container', exact:true}).getByRole('button', { name: 'Reiniciar' }).click()
  await done
  await page.goto('/atividade?tab=auditoria')
  await expect(page.getByRole('row').filter({ hasText: 'container.restart' }).filter({ hasText: 'jellyfin' }).first()).toBeVisible()
})

test('remover container parado só depois de digitar o nome', async ({ page }) => {
  await page.goto('/apps?ct=parado')
  await row(page, 'parado').getByRole('button', { name: 'Remover' }).click()
  const dialog = page.getByRole('dialog').last()
  await expect(dialog).toBeVisible()
  const confirm = dialog.getByRole('button', { name: /remover|confirmar|aprovar/i }).last()
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('textbox').fill('parado')
  await confirm.click()
  await expect(page.getByRole('link', { name: 'parado', exact: true })).toHaveCount(0)
})

test('importar o projeto como stack e ver o commit no histórico', async ({ page }) => {
  await page.goto('/apps')
  await page.getByRole('button', { name: 'Importar projeto' }).click()
  await page.getByRole('button', { name: 'Importar', exact:true }).click()
  // importar sempre pede confirmação no core, com o nome do projeto digitado
  const dialog = page.getByRole('dialog').last()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox').fill('jellyfin')
  await dialog.getByRole('button', { name: /importar|confirmar|aprovar/i }).last().click()
  await expect(dialog).toBeHidden()
  await page.goto('/stacks/jellyfin')
  await expect(page.getByRole('heading', { name: 'jellyfin', level: 1 })).toBeVisible()

  // editar o compose e salvar sem aplicar vira um commit com a mensagem
  await page.getByRole('textbox', { name: 'Compose do stack jellyfin' }).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('# editado pelo teste e2e\n')
  await page.getByRole('textbox', { name: 'Mensagem do commit' }).fill('teste e2e: comentário no compose')
  await page.getByRole('button', { name: 'Salvar sem aplicar' }).click()
  await page.getByRole('tab', { name: 'Histórico' }).click()
  await expect(page.getByText('teste e2e: comentário no compose').first()).toBeVisible()
  await expect(page.getByText(/Importa jellyfin/).first()).toBeVisible()
})

test('arquivos: editar e salvar, excluir para a lixeira e restaurar', async ({ page }) => {
  await page.goto('/files')
  await page.getByRole('button', { name: 'config', exact: true }).click()
  await page.getByText('app.conf', { exact: true }).dblclick()
  const editor = page.locator('.cm-content')
  await expect(editor).toContainText('porta = 8096')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('\nlog = debug')
  await page.getByRole('button', { name: /^Salvar/ }).click()
  await expect(page.getByText('app.conf salvo.')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByText('app.conf', { exact: true }).click()
  await page.getByRole('button', { name: 'Excluir' }).click()
  // excluir não pergunta: vai para a lixeira e dá para desfazer
  await expect(page.getByText('app.conf', { exact: true })).toHaveCount(0)

  await page.getByRole('button', { name: 'Ver lixeira' }).click()
  await page.getByRole('button', { name: /Restaurar/ }).first().click()
  await page.goto('/files')
  await page.getByRole('button', { name: 'config', exact: true }).click()
  await page.getByText('app.conf', { exact: true }).dblclick()
  await expect(page.locator('.cm-content')).toContainText('log = debug')
})

test('token do agente: aparece uma vez e pode ser revogado', async ({ page }) => {
  await page.goto('/ajustes?tab=tokens')
  await page.getByRole('button', { name: 'Novo token' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').first().fill('claude-code')
  await dialog.getByRole('button', { name: /criar/i }).click()
  await expect(page.getByText(/cpz_[A-Za-z0-9_-]{20,}/).first()).toBeVisible()
  await expect(page.getByText(/claude mcp add --transport http capataz/).first()).toBeVisible()
  await page.getByRole('button', { name: /fechar|já copiei|pronto|ok/i }).last().click()
  await expect(page.getByText(/cpz_[A-Za-z0-9_-]{20,}/)).toHaveCount(0)
  await page.getByRole('button', { name: /revogar/i }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: /revogar/i }).last().click()
  await expect(page.getByText(/revogado/i).first()).toBeVisible()
})

test('alertas: situação do backup e verificação de imagens com versão nova', async ({ page }) => {
  await page.goto('/atividade?tab=alertas')
  const backup = page.getByRole('region').filter({ has: page.getByRole('heading', { name: 'Backup' }) }).or(page.locator('section').filter({ has: page.getByRole('heading', { name: 'Backup', exact: true }) }))
  await expect(backup.first()).toContainText('em dia')
  await page.getByRole('button', { name: 'Verificar agora' }).click()
  await expect(page.getByText('2 imagem(ns) com versão nova.')).toBeVisible()
  // jellyfin fixo numa versão (o registry oferece a 10.11.2) e capataz:latest com build nova da mesma tag
  await expect(page.getByText('jellyfin/jellyfin:10.10.7').first()).toBeVisible()
  await expect(page.getByText('capataz:latest').first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ver atualizações' }).first()).toBeVisible()
  // informativo: aparece na lista, mas não acende o contador vermelho da navegação
  await page.reload()
  await expect(page.getByText('Imagem com versão nova').first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByLabel(/alertas disparando/)).toHaveCount(0)
})

test('container: aba Arquivos lista, abre texto, mostra binário e baixa', async ({ page }) => {
  await page.goto('/containers/jellyfin')
  await page.getByRole('tab', { name: 'Arquivos' }).click()
  await expect(page).toHaveURL(/tab=files/)
  // raiz: pastas primeiro
  await page.getByRole('button', { name: 'config', exact: true }).click()
  await expect(page).toHaveURL(/path=%2Fconfig/)
  await expect(page.getByRole('button', { name: 'com|barra.txt', exact: true })).toBeVisible()

  // abrir um arquivo de texto: somente leitura, no editor
  await page.getByRole('button', { name: 'app.yaml', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.cm-content')).toContainText('porta: 8096')
  await expect(dialog.getByText('somente leitura')).toBeVisible()

  // baixar pelo visualizador: o arquivo vem cru, com o nome dele
  const download = page.waitForEvent('download')
  await dialog.getByRole('link', { name: 'Baixar', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('app.yaml')
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click()
  await expect(dialog).toBeHidden()

  // ir direto por um caminho; binário não é mostrado
  await page.getByLabel('Ir para o caminho').fill('/bin/programa')
  await page.getByRole('button', { name: 'Ir', exact: true }).click()
  await expect(page.getByRole('dialog').getByText('binário', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog').getByText('Arquivo binário: não dá para mostrar aqui.')).toBeVisible()
  await page.keyboard.press('Escape')

  // pasta inteira vem como .tar
  await page.getByRole('button', { name: '/', exact: true }).click()
  const tar = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Baixar config' }).click()
  expect((await tar).suggestedFilename()).toBe('config.tar')

  // caminho que não existe: 404 claro
  await page.getByLabel('Ir para o caminho').fill('/nao/existe')
  await page.getByRole('button', { name: 'Ir', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('não existe')
})

test('novo app a partir de um modelo chega na revisão com a imagem do modelo', async ({ page }) => {
  await page.goto('/apps/new')
  await page.getByRole('radio', { name: /^Modelo/ }).click()
  await page.getByRole('radio', { name: /Uptime Kuma/ }).click()
  // o modelo preenche a origem (com a tag fixa, editável) e mostra as notas
  await expect(page.getByLabel('Imagem')).toHaveValue('louislam/uptime-kuma:2.5.9')
  const notes = page.getByRole('region', { name: 'Notas do modelo Uptime Kuma' })
  await expect(notes).toContainText('Na primeira visita você cria o usuário de admin.')
  await expect(notes.getByRole('link')).toHaveAttribute('href', 'https://github.com/louislam/uptime-kuma')

  await page.getByRole('button', { name: 'Próximo →' }).click()
  await expect(page.getByLabel('Nome', { exact: true })).toHaveValue('uptime-kuma')
  await page.getByRole('button', { name: 'Próximo →' }).click() // variáveis
  await page.getByRole('button', { name: 'Próximo →' }).click() // portas
  await expect(page.getByRole('textbox', { name: 'Servidor', exact: true })).toHaveValue('3001')
  await page.getByRole('button', { name: 'Próximo →' }).click()

  await expect(page.getByRole('heading', { name: 'Revisar' })).toBeVisible()
  await expect(page.getByRole('complementary', { name: 'Resumo' })).toContainText('louislam/uptime-kuma:2.5.9')
  await expect(page.getByRole('region', { name: 'Notas do modelo Uptime Kuma' })).toBeVisible()
})

test('servidor: período das métricas e histórico vazio', async ({ page }) => {
  await page.goto('/servidor?tab=metricas')
  const periods = page.getByRole('radiogroup', { name: 'Período dos gráficos' })
  await expect(periods.getByRole('radio', { name: '1 h' })).toHaveAttribute('aria-checked', 'true')
  const req = page.waitForRequest((r) => r.url().includes('/api/metrics/host?range=7d'))
  await periods.getByRole('radio', { name: '7 dias' }).click()
  await req
  // o servidor de teste não grava histórico: aviso amigável no lugar do gráfico
  await expect(page.getByRole('note').filter({ hasText: 'histórico' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('radiogroup', { name: 'Período dos gráficos' }).getByRole('radio', { name: '7 dias' })).toHaveAttribute('aria-checked', 'true')
})

test('celular: nenhuma tela principal rola para o lado', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  for (const path of ['/', '/files', '/stacks', '/stacks/jellyfin', '/containers/jellyfin?tab=details', '/containers/jellyfin?tab=files&path=%2Fconfig', '/apps/new', '/tokens', '/alerts', '/updates', '/hosts', '/audit', '/account', '/disk', '/routes', '/stacks/jellyfin?tab=data', '/stacks/jellyfin?tab=routes', '/host-terminal', '/os', '/servidor?tab=diagnostico', '/servidor?tab=processos', '/servidor?tab=rede', '/atividade?tab=linha-do-tempo']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, path).toBeLessThanOrEqual(0)
  }
})

test('atualizações: fixa a versão nova do jellyfin e o commit aparece no histórico', async ({ page }) => {
  await page.goto('/updates')
  await expect(page.getByRole('heading', { name: 'Atualizações', level: 2 })).toBeVisible()
  // contador da navegação: só o que dá para atualizar pelo painel (o jellyfin, que é stack)
  await page.goto('/')
  await expect(page.getByText('1 atualização disponível', {exact:true})).toBeVisible()
  await page.goto('/servidor?tab=atualizacoes')
  const jellyfin = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'jellyfin', exact: true }) })
  await expect(jellyfin.getByText('versão 10.11.2')).toBeVisible()
  // capataz não está num stack: só orienta a importar
  await expect(page.getByText('importe como stack para atualizar pelo painel')).toBeVisible()

  await jellyfin.getByRole('button', { name: 'Atualizar para 10.11.2' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('90 s')
  await expect(dialog).toContainText('volta sozinho')
  await expect(dialog).toContainText('03:00')
  // cópia dos dados antes: ligada por padrão, com o tamanho estimado e a promessa de voltar os dados também
  await expect(dialog.getByRole('checkbox', { name: 'Copiar os dados antes (recomendado)' })).toBeChecked()
  await expect(dialog).toContainText(/Cerca de .+ em 1 pasta\/volume/)
  await expect(dialog).toContainText('voltam a imagem e os dados de antes')
  const done = page.waitForResponse((r) => r.url().includes('/api/ops/stack.set_image'))
  await dialog.getByRole('button', { name: 'Atualizar agora' }).click()
  await expect(dialog).toBeHidden()
  const res = await done
  expect(res.status()).toBe(200)
  expect(res.request().postDataJSON()).toMatchObject({ snapshot: true, image: 'jellyfin/jellyfin:10.11.2' })
  const ok = page.getByRole('status').filter({ hasText: 'app de jellyfin atualizado: jellyfin/jellyfin:10.10.7 → 10.11.2.' })
  await expect(ok).toBeVisible()

  await ok.getByRole('link', { name: 'Histórico (Voltar)' }).click()
  await expect(page.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('Atualiza app de jellyfin: jellyfin/jellyfin:10.10.7 → jellyfin/jellyfin:10.11.2').first()).toBeVisible()
})

test('dados do stack: o que entra na cópia, copiar agora e restaurar', async ({ page }) => {
  await page.goto('/stacks/jellyfin?tab=data')
  await expect(page.getByRole('tab', { name: 'Dados' })).toHaveAttribute('aria-selected', 'true')
  // a pasta do stack entra; a mídia, fora da pasta do stack, fica de fora com o motivo
  const inside = page.getByRole('list', { name: 'Entram na cópia' })
  await expect(inside.getByRole('listitem').filter({ hasText: '/config' })).toBeVisible()
  const outside = page.getByRole('list', { name: 'Ficam de fora da cópia' })
  const media = outside.getByRole('listitem').filter({ hasText: '/media' })
  await expect(media).toContainText('fora do stack')
  await expect(media.getByRole('checkbox', { name: 'incluir na cópia' })).not.toBeChecked()
  await expect(page.getByLabel('Tamanho da cópia')).toContainText('Limite por cópia')

  await page.getByRole('button', { name: 'Copiar agora' }).click()
  await expect(page.getByText(/Dados de jellyfin copiados \(/)).toBeVisible({ timeout: 30_000 })
  const copy = page.getByRole('list', { name: 'Cópias dos dados' }).getByRole('listitem').filter({ hasText: 'manual (Copiar agora)' }).first()
  await expect(copy).toContainText('por admin')
  await expect(copy).toContainText(/\d+(,\d+)? (B|KiB|MiB)/)

  // restaurar apaga os dados atuais: só com o nome do stack digitado
  await copy.getByRole('button', { name: 'Restaurar' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('APAGAR')
  const confirm = dialog.getByRole('button', { name: 'Confirmar' })
  await expect(confirm).toBeDisabled()
  await dialog.getByRole('textbox').fill('jellyfin')
  await confirm.click()
  await expect(dialog).toBeHidden({ timeout: 30_000 })
  await expect(page.getByText(/Dados de jellyfin restaurados da cópia de/)).toBeVisible()
})

test('espaço: remove uma imagem sem uso e um volume órfão, um de cada vez', async ({ page }) => {
  await page.goto('/disk')
  await expect(page.getByRole('heading', { name: 'Espaço', level: 2 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Discos' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Discos' })).toContainText('Sistema')
  await expect(page.getByRole('button', { name: /remover tud|limpar tud|apagar tud/i })).toHaveCount(0)

  const images = page.getByRole('list', { name: 'Imagens', exact: true })
  const inUse = images.getByRole('listitem').filter({ hasText: 'jellyfin/jellyfin:10.10.7' })
  await expect(inUse).toContainText('em uso')
  await expect(inUse.getByRole('button', { name: 'Remover' })).toHaveCount(0)
  const old = images.getByRole('listitem').filter({ hasText: 'jellyfin/jellyfin:10.9.0' })
  await expect(old).toContainText('sem uso')
  await old.getByRole('button', { name: 'Remover' }).click()
  let dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('jellyfin/jellyfin:10.9.0')
  await dialog.getByRole('textbox').fill('jellyfin/jellyfin')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText('Imagem jellyfin/jellyfin:10.9.0 removida.')).toBeVisible()

  const volumes = page.getByRole('list', { name: 'Volumes', exact: true })
  const locked = volumes.getByRole('listitem').filter({ hasText: 'capataz_capataz-data' })
  await expect(locked.getByLabel('Protegido')).toBeVisible()
  await expect(locked).toContainText('não sai pelo painel')
  await expect(locked.getByRole('button', { name: 'Apagar' })).toHaveCount(0)
  const orphan = volumes.getByRole('listitem').filter({ hasText: 'orfao_dados' })
  await orphan.getByRole('button', { name: 'Apagar' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('TODOS os dados')
  await dialog.getByRole('textbox').fill('orfao_dados')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText('Volume orfao_dados apagado.')).toBeVisible()
  await expect(volumes.getByRole('listitem').filter({ hasText: 'orfao_dados' })).toHaveCount(0)

  // cache de build: limpar também pede a palavra
  await page.getByRole('region', { name: 'Cache de build' }).getByRole('button', { name: 'Limpar' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('imagens, containers e volumes não são tocados')
  await dialog.getByRole('textbox').fill('limpar')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText(/Cache de build limpo: .* liberados\./)).toBeVisible()

  // pastas dos apps: só aparecem depois de medir
  await expect(page.getByText('Ainda não medido.')).toBeVisible()
  await page.getByRole('button', { name: 'Medir agora' }).click()
  const folders = page.getByRole('list', { name: 'Pastas dos apps' })
  await expect(folders.getByRole('listitem').filter({ hasText: '/midia' })).toContainText('Usada por jellyfin')
  await expect(folders.getByRole('listitem').filter({ hasText: '/jellyfin/config' })).toBeVisible()
  await expect(page.getByText(/Medido agora|Medido há|Medido em/)).toBeVisible()
})

test('endereços: jellyfin ganha https e porta só em 127.0.0.1 explica o erro', async ({ page }) => {
  await page.goto('/stacks/jellyfin?tab=routes')
  await page.getByLabel('Nome', { exact: true }).fill('jellyfin')
  await page.getByLabel('Porta', { exact: true }).fill('8096')
  await expect(page.getByText('https://jellyfin.100-64-0-10.sslip.io').first()).toBeVisible()
  await page.getByRole('button', { name: 'Adicionar' }).click()
  const link = page.getByRole('link', { name: 'https://jellyfin.100-64-0-10.sslip.io', exact: true })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', 'https://jellyfin.100-64-0-10.sslip.io')

  await page.getByLabel('Nome', { exact: true }).fill('teste')
  await page.getByLabel('Porta', { exact: true }).fill('10300')
  await page.getByRole('button', { name: 'Adicionar' }).click()
  await expect(page.getByRole('alert').filter({ hasText: '127.0.0.1' })).toBeVisible()
  await expect(page.getByRole('link', { name: /teste\./ })).toHaveCount(0)

  // a página geral lista o endereço e ensina a confiar no certificado
  await page.goto('/routes')
  await expect(page.getByRole('link', { name: 'https://jellyfin.100-64-0-10.sslip.io', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Baixar o certificado da CA' })).toHaveAttribute('href', '/.well-known/capataz-ca.pem')
  await expect(page.getByText('Sempre confiar', { exact: false }).first()).toBeVisible()
  await expect(page.getByText(/Ajustes de Certificados Confiáveis/)).toBeVisible()
  await expect(page.getByText('HOMEPAGE_ALLOWED_HOSTS')).toBeVisible()
  await page.goto('/stacks/jellyfin?tab=routes')
})

test('atualização automática: liga build nova e versão menor no jellyfin e roda agora', async ({ page }) => {
  await page.goto('/updates')
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Atualização automática' }) })
  await expect(section).toContainText('04:30')
  const select = page.getByLabel('Atualização automática de jellyfin')
  await expect(select).toHaveValue('off')
  await select.selectOption({ label: 'Build nova e versão menor' })
  await expect(page.getByText('Atualização automática de jellyfin: build nova e versão menor.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Atualização automática de jellyfin')).toHaveValue('minor')

  await section.getByRole('button', { name: 'Rodar agora' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('atualiza de verdade')
  const done = page.waitForResponse((r) => r.url().includes('/api/ops/updates.auto_run'))
  await dialog.getByRole('button', { name: 'Rodar agora' }).click()
  expect((await done).status()).toBe(200)
  const report = page.getByRole('region', { name: 'Último relatório da atualização automática' })
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()).split('-')
  await expect(report).toContainText(`${d}/${m}/${y}`)
  // uma linha por mudança tentada (✅/❌/⏸), ou o aviso de que não havia nada
  await expect(report).toContainText(/Nada para atualizar|jellyfin/)
})

test('terminal do servidor: Admin abre a sessão root gravada', async ({ page }) => {
  await page.goto('/host-terminal')
  await expect(page.getByRole('heading', { name: 'Terminal do servidor' })).toBeVisible()
  await expect(page.getByText(/Você está como/)).toBeVisible()
  await expect(page.locator('.xterm-rows')).toContainText('TERMINAL ROOT DO SERVIDOR', { timeout: 10_000 })
})

test('sistema operacional: avisa do Docker, instala com o nome do servidor e mexe em serviços', async ({ page }) => {
  await page.goto('/os')
  await expect(page.getByRole('heading', { name: 'Sistema operacional' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Máquina' })).toContainText('Ubuntu 26.04 LTS')
  const pkgs = page.getByRole('list', { name: 'Pacotes com atualização' })
  await expect(pkgs.getByRole('listitem')).toHaveCount(3)
  await expect(pkgs.getByRole('listitem').first()).toContainText('openssl') // segurança primeiro
  await expect(page.getByRole('note').filter({ hasText: 'Inclui o Docker' })).toBeVisible()

  await page.getByRole('button', { name: 'Instalar 3' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('TODOS os apps param')
  await dialog.getByRole('textbox').fill('lab-teste')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText('Atualização do sistema iniciada')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Última atualização do sistema' })).toContainText('instalando')
  await expect(page.getByRole('button', { name: 'Reiniciar o servidor' })).toBeDisabled()

  const services = page.getByRole('list', { name: 'Serviços do sistema' })
  const ssh = services.getByRole('listitem').filter({ hasText: 'ssh.service' })
  await expect(ssh).toContainText('essencial')
  await expect(ssh.getByRole('button', { name: 'Parar' })).toHaveCount(0)
  const smbd = services.getByRole('listitem').filter({ hasText: 'smbd.service' })
  await expect(smbd).toContainText('failed')
  await smbd.getByRole('button', { name: 'Iniciar' }).click()
  await expect(page.getByText('smbd.service: active')).toBeVisible()
  await ssh.getByRole('button', { name: 'Log' }).click()
  await expect(page.getByRole('region', { name: 'Serviços' }).getByLabel('Log de ssh.service')).toContainText('Accepted publickey')
})

test('movimento: sistema pedindo menos movimento desliga; "Sempre animar" liga só no painel', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/ajustes?tab=conta')
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-motion', 'reduce')
  await expect(page.getByText('Seu sistema está pedindo menos movimento, então as animações do painel estão desligadas')).toBeVisible()
  await page.getByRole('radio', { name: 'Sempre', exact: true }).or(page.getByRole('button', { name: 'Sempre', exact: true })).click()
  await expect(html).toHaveAttribute('data-motion', 'full')
  await page.reload()
  await expect(html).toHaveAttribute('data-motion', 'full') // fica guardado neste navegador
  await page.getByRole('link', { name: 'Apps', exact: true }).first().click()
  await expect(page).toHaveURL(/\/apps$/)
  // A transição de página (ou a entrada do conteúdo) está rodando, não foi zerada.
  const names = await page.evaluate(() => document.getAnimations().map((a) => (a as CSSAnimation).animationName))
  expect(names.some((n) => /^(vt-in|view-enter|icon-bounce)/.test(n))).toBe(true)
  await page.goto('/ajustes?tab=conta')
  await page.getByRole('radio', { name: 'Reduzido' }).or(page.getByRole('button', { name: 'Reduzido' })).click()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(html).toHaveAttribute('data-motion', 'reduce') // escolha vence o sistema
  await page.getByRole('radio', { name: 'Sistema', exact: true }).or(page.getByRole('button', { name: 'Sistema', exact: true })).click()
  await expect(html).toHaveAttribute('data-motion', 'full')
})

test('resolver problemas: diagnóstico, processos, rede e linha do tempo', async ({ page }) => {
  await page.goto('/servidor?tab=diagnostico')
  const problems = page.getByRole('list', { name: 'Problemas encontrados' })
  await expect(problems.getByRole('listitem').first()).toContainText('Espaço em /')
  await expect(problems).toContainText('smbd.service')
  await problems.getByRole('button', { name: /Limpar logs antigos/ }).click()
  let dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('500 MB')
  await dialog.getByRole('textbox').fill('limpar')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText(/Limpar logs antigos do sistema .*: feito/)).toBeVisible()

  await page.goto('/servidor?tab=processos')
  const procs = page.getByRole('list', { name: 'Processos' })
  await expect(procs.getByRole('listitem').first()).toContainText('jellyfin')
  await expect(procs.getByRole('listitem').first()).toContainText('150.0% CPU')
  const sshd = procs.getByRole('listitem').filter({ hasText: 'ssh.service' })
  await expect(sshd).toContainText('essencial')
  await expect(sshd.getByRole('button', { name: 'Encerrar' })).toHaveCount(0)
  const stress = procs.getByRole('listitem').filter({ hasText: 'stress.service' })
  await stress.getByRole('button', { name: 'Encerrar' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('pid 3000')
  await dialog.getByRole('textbox').fill('stress')
  await dialog.getByRole('button', { name: 'Confirmar' }).click()
  await expect(page.getByText('stress (3000) encerrado.')).toBeVisible()
  await expect(procs.getByRole('listitem').filter({ hasText: 'stress.service' })).toHaveCount(0)

  await page.goto('/servidor?tab=rede')
  const ports = page.getByRole('list', { name: 'Portas abertas' })
  await expect(ports.getByRole('listitem').filter({ hasText: '8080/tcp' })).toContainText('Cloudflare')
  await expect(ports.getByRole('listitem').filter({ hasText: '8096/tcp' })).toContainText('jellyfin')
  await page.getByLabel('Endereço').fill('1.1.1.1')
  await page.getByRole('button', { name: 'Testar' }).click()
  await expect(page.getByRole('status').filter({ hasText: '1.1.1.1 responde' })).toBeVisible()

  await page.goto('/atividade?tab=linha-do-tempo')
  await expect(page.getByText('Servidor ligou', { exact: true })).toBeVisible()
  await expect(page.getByText('ficou desligado por 24 h')).toBeVisible()
  await page.getByRole('radio', { name: 'Só problemas' }).or(page.getByRole('button', { name: 'Só problemas' })).click()
  await expect(page.getByText('Servidor ligou', { exact: true })).toHaveCount(0)
  await expect(page.getByText('smbd.service falhou')).toBeVisible()
})

// Por último: trocar a senha encerra a sessão que os outros testes reaproveitam.
test('minha conta: sessões abertas e troca de senha', async ({ page, browser }) => {
  // um segundo navegador entra com a mesma conta
  const other = await browser.newContext({ storageState: undefined })
  const p2 = await other.newPage()
  await p2.goto('/login')
  await p2.getByLabel('Usuário').fill('admin')
  await p2.getByLabel('Senha').fill(PASSWORD)
  await p2.getByRole('button', { name: /Entrar/ }).click()
  await expect(p2.getByRole('heading', { name: /Tudo em ordem|Quase tudo em ordem|Precisa de atenção/ })).toBeVisible()

  await page.goto('/')
  await page.getByRole('button', { name: 'Conta de admin' }).click()
  await page.getByRole('menuitem', {name:'Minha conta'}).click()
  await expect(page.getByRole('heading', { name: 'Minha conta' })).toBeVisible()
  await expect(page.getByText('esta', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Encerrar', exact: true })).toHaveCount(1)

  await page.getByLabel('Senha atual').fill('errada-de-proposito')
  await page.getByLabel('Nova senha (mínimo 12 caracteres)').fill('outra-senha-bem-longa')
  await page.getByLabel('Repita a nova senha').fill('outra-senha-bem-longa')
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'senha atual' })).toBeVisible()

  await page.getByLabel('Senha atual').fill(PASSWORD)
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await expect(page.getByText('Senha trocada.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Encerrar', exact: true })).toHaveCount(0) // a outra caiu
  await p2.reload()
  await expect(p2.getByRole('button', { name: /Entrar/ })).toBeVisible()
  await other.close()
  // The password endpoint rotates the current session cookie. Later specs need the new one.
  await page.context().storageState({ path:'e2e/.auth/admin.json' })
})

