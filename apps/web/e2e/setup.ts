import { expect, test as setup } from '@playwright/test'

import { PASSWORD } from './constants'

setup('primeiro acesso: cria o Admin com o código do log', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Código de configuração').fill('código-errado')
  await page.getByLabel('Usuário').fill('admin')
  await page.getByLabel('Senha (mínimo 12 caracteres)').fill(PASSWORD)
  await page.getByLabel('Repita a senha').fill(PASSWORD)
  await page.getByRole('button', { name: 'Criar Admin e entrar' }).click()
  await expect(page.getByRole('alert')).toBeVisible()

  await page.getByLabel('Código de configuração').fill('E2E0-0000-0001')
  await page.getByRole('button', { name: 'Criar Admin e entrar' }).click()
  await expect(page.getByRole('heading', { name: /Tudo em ordem|Quase tudo em ordem|Precisa de atenção/ })).toBeVisible()
  await page.context().storageState({ path: 'e2e/.auth/admin.json' })
})
