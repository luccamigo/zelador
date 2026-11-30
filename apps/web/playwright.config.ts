import { defineConfig, devices } from '@playwright/test'

// Testes de ponta a ponta: a UI construída (dist) servida pelo core de verdade, com Docker falso.
//   npm -w @capataz/web run e2e
// Navegador: o do Playwright (`npx playwright install chromium-headless-shell`) ou outro já
// instalado, apontado em PW_CHROMIUM_PATH.
const executablePath = process.env.PW_CHROMIUM_PATH || undefined
const port = Number(process.env.PW_PORT ?? 4811)

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    launchOptions: { executablePath },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /setup\.ts/ },
    {
      name: 'painel',
      testMatch: /\.spec\.ts/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'], storageState: 'e2e/.auth/admin.json', launchOptions: { executablePath } },
    },
  ],
  webServer: {
    command: process.platform === 'win32' ? 'node ../../scripts/windows-sandbox.mjs core' : 'npx tsx ../core/test/e2e-server.ts',
    url: `http://127.0.0.1:${port}/api/setup`,
    env: { PORT: String(port) },
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
