import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive the real UI against a running, freshly seeded stack:
 *   docker compose up -d && docker compose run --rm seed   (or pnpm dev:db + pnpm seed + pnpm dev)
 *   pnpm test:e2e
 * Tests mutate demo data — reseed afterwards (`pnpm seed -- --reset`).
 */
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]],
  outputDir: '../../test-results/e2e',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
