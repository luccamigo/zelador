import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'

const headers = { 'x-capataz-request': '1' }
const password = 'integracao-zelador-12345'

async function userContext(page: Page, browser: Browser, username: string, role: 'viewer' | 'operator') {
  const created = await page.request.post('/api/users', { headers, data: { username, password, role } })
  expect(created.status()).toBe(201)
  const context = await browser.newContext({ storageState: undefined, baseURL: test.info().project.use.baseURL })
  const login = await context.request.post('/api/auth/login', { headers, data: { username, password } })
  expect(login.status()).toBe(200)
  return context
}

async function importJellyfin(request: APIRequestContext) {
  const listed = await request.post('/api/ops/stacks.list', { headers, data: {} })
  expect(listed.status()).toBe(200)
  if ((await listed.json()).some((s: { name: string }) => s.name === 'jellyfin')) return
  const imported = await request.post('/api/ops/stack.import', { headers, data: { project: 'jellyfin' } })
  expect(imported.status()).toBe(202)
  const { confirmation } = await imported.json()
  const approved = await request.post(`/api/confirmations/${confirmation.id}/approve`, {
    headers,
    data: { typed: confirmation.typeToConfirm },
  })
  expect(approved.status()).toBe(200)
}

test('security merge: update checks follow the real viewer/operator permission on both screens', async ({
  page,
  browser,
}) => {
  for (const role of ['viewer', 'operator'] as const) {
    const context = await userContext(page, browser, `security-check-${role}`, role)
    try {
      const p = await context.newPage()
      for (const path of ['/atividade?tab=alertas', '/servidor?tab=atualizacoes']) {
        await p.goto(path)
        await expect(
          p.getByRole('heading', { name: path.startsWith('/atividade') ? 'Alertas' : 'Atualizações' }),
        ).toBeVisible()
        await expect(p.getByRole('button', { name: 'Verificar agora', exact: true })).toHaveCount(
          role === 'viewer' ? 0 : 1,
        )
      }
      const checked = await context.request.post('/api/ops/images.check_updates', { headers, data: {} })
      expect(checked.status()).toBe(role === 'viewer' ? 403 : 200)
    } finally {
      await context.close()
    }
  }
})

test('security merge: dangerous compose save opens the Farol confirmation and cancellation keeps the original', async ({
  page,
}) => {
  await importJellyfin(page.request)
  const before = await page.request.post('/api/ops/stack.read', { headers, data: { name: 'jellyfin' } })
  const original = (await before.json()).compose
  await page.goto('/stacks/jellyfin')
  const editor = page.getByRole('textbox', { name: 'Compose do stack jellyfin' })
  await expect(editor).toContainText('services:')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('services:\n  app:\n    image: jellyfin/jellyfin:10.10.7\n    privileged: true\n')
  await page.getByRole('textbox', { name: 'Mensagem do commit' }).fill('não salvar: confirmação de segurança')
  const pending = page.waitForResponse((r) => r.url().endsWith('/api/ops/stack.save') && r.status() === 202)
  await page.getByRole('button', { name: 'Salvar sem aplicar', exact: true }).click()
  const { confirmation } = await (await pending).json()
  expect(confirmation.adminOnly).toBe(true)
  const dialog = page.getByRole('dialog', { name: 'Salvar compose', exact: true })
  await expect(dialog.getByRole('note')).toContainText('só um Admin aprova')
  await expect(dialog.getByRole('button', { name: 'Confirmar', exact: true })).toBeDisabled()
  const cancelled = page.waitForResponse((r) => r.url().endsWith(`/confirmations/${confirmation.id}/cancel`))
  await dialog.getByRole('button', { name: 'Cancelar ação', exact: true }).click()
  expect((await cancelled).status()).toBe(204)
  await expect(dialog).toBeHidden()
  const after = await page.request.post('/api/ops/stack.read', { headers, data: { name: 'jellyfin' } })
  expect((await after.json()).compose).toBe(original)
})

test('security merge: operator sees the Admin warning on a confirmation link and the core refuses approval', async ({
  page,
  browser,
}) => {
  const context = await userContext(page, browser, 'security-confirm-operator', 'operator')
  try {
    const pending = await context.request.post('/api/ops/app.create', {
      headers,
      data: {
        spec: {
          name: 'security-pending',
          source: { type: 'compose', compose: 'services:\n  app:\n    image: exemplo:1\n    privileged: true\n' },
        },
      },
    })
    expect(pending.status()).toBe(202)
    const { confirmation } = await pending.json()
    expect(confirmation.adminOnly).toBe(true)
    const p = await context.newPage()
    await p.goto(`/confirmations/${confirmation.id}`)
    await expect(p.getByRole('note')).toContainText('só um Admin aprova')
    await p.getByLabel(`Digite ${confirmation.typeToConfirm} para confirmar`).fill(confirmation.typeToConfirm)
    const refused = p.waitForResponse((r) => r.url().endsWith(`/confirmations/${confirmation.id}/approve`))
    await p.getByRole('button', { name: 'Aprovar', exact: true }).click()
    expect((await refused).status()).toBe(403)
    await expect(p.getByRole('alert')).toContainText('só um Admin aprova')
    await page.goto(`/confirmations/${confirmation.id}`)
    await expect(page.getByRole('note')).toContainText('só um Admin aprova')
    await page.getByRole('button', { name: 'Cancelar ação', exact: true }).click()
    await expect(page.getByText('Cancelada.', { exact: true })).toBeVisible()
  } finally {
    await context.close()
  }
})

test('security merge: viewer receives masked compose in the stack editor and cannot save it', async ({
  page,
  browser,
}) => {
  await importJellyfin(page.request)
  const compose =
    'services:\n  app:\n    image: jellyfin/jellyfin:10.10.7\n    environment:\n      DB_PASSWORD: segredo-ficticio-integracao\n'
  const saved = await page.request.post('/api/ops/stack.save', {
    headers,
    data: { name: 'jellyfin', compose, message: 'segredo fictício para testar máscara', apply: false },
  })
  expect(saved.status()).toBe(200)
  const context = await userContext(page, browser, 'security-redact-viewer', 'viewer')
  try {
    const response = await context.request.post('/api/ops/stack.read', { headers, data: { name: 'jellyfin' } })
    expect(response.status()).toBe(200)
    expect(await response.json()).toMatchObject({ composeRedacted: true })
    const p = await context.newPage()
    await p.goto('/stacks/jellyfin')
    const editor = p.getByRole('textbox', { name: 'Compose do stack jellyfin' })
    await expect(editor).toContainText('«redacted»')
    await expect(editor).not.toContainText('segredo-ficticio-integracao')
    await expect(editor).toHaveAttribute('contenteditable', 'false')
    await expect(p.getByRole('button', { name: 'Salvar sem aplicar', exact: true })).toHaveCount(0)
  } finally {
    await context.close()
  }
})
