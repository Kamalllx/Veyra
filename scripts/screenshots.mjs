/**
 * Captures screenshots of the running application for review and documentation.
 *   BASE_URL=http://localhost:3000 node scripts/screenshots.mjs [pageFilter]
 * Requires the API (seeded) and web app to be running.
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const OUT = process.env.OUT_DIR ?? 'docs/screenshots';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Veyra@Demo2026';
const filter = process.argv[2];
mkdirSync(OUT, { recursive: true });

const pages = [
  { name: '01-login', path: '/login', auth: false },
  { name: '02-control-tower', path: '/dashboard', wait: 2500 },
  { name: '03-transfers', path: '/transfers' },
  { name: '04-new-transfer', path: '/transfers/new' },
  { name: '05-inventory', path: '/inventory' },
  { name: '06-warehouses', path: '/warehouses' },
  { name: '07-materials', path: '/materials' },
  { name: '08-shortage-radar', path: '/intelligence', wait: 2500 },
  { name: '09-rebalancer', path: '/intelligence/rebalance', resolve: 'rebalance', wait: 2500 },
  { name: '10-what-if', path: '/intelligence/simulate' },
  { name: '11-proposals', path: '/intelligence/proposals' },
  { name: '12-copilot', path: '/copilot' },
  { name: '13-discrepancies', path: '/discrepancies' },
  { name: '14-traceability', path: '/traceability', resolve: 'trace' },
  { name: '15-analytics', path: '/analytics', wait: 2000 },
  { name: '16-audit', path: '/audit' },
  { name: '17-access', path: '/admin/users' },
  { name: '18-settings', path: '/settings' },
  { name: '19-transfer-detail', path: 'TRANSFER', wait: 1500 },
  { name: '20-warehouse-detail', path: 'WAREHOUSE' },
];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url()}: console ${m.text()}`));

await page.goto(`${BASE}/login`);
await page.fill('#email', process.env.DEMO_EMAIL ?? 'admin@veyra.demo');
await page.fill('#password', PASSWORD);
await page.click('button[type=submit]');
await page.waitForURL('**/dashboard');

const api = async (path) => page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path);
const bearing = (await api('/materials?q=BRG-6205')).items[0];
const pune = (await api('/warehouses?q=PNQ-01')).items[0];
const discrepancy = (await api('/transfers?status=DISCREPANCY&limit=1')).items[0];
const anyTransfer = discrepancy ?? (await api('/transfers?limit=1')).items[0];

for (const p of pages) {
  if (filter && !p.name.includes(filter)) continue;
  let path = p.path;
  if (path === 'TRANSFER') path = `/transfers/${anyTransfer.id}`;
  if (path === 'WAREHOUSE') path = `/warehouses/${pune.id}`;
  if (p.resolve === 'rebalance') path = `${path}?materialId=${bearing.id}&destinationWarehouseId=${pune.id}`;
  if (p.resolve === 'trace') path = `${path}?materialId=${bearing.id}`;
  if (p.auth === false) {
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await ctx2.newPage();
    await p2.goto(`${BASE}${path}`);
    await p2.waitForTimeout(800);
    await p2.screenshot({ path: `${OUT}/${p.name}.png` });
    await ctx2.close();
    continue;
  }
  await page.goto(`${BASE}${path}`);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(p.wait ?? 1200);
  await page.screenshot({ path: `${OUT}/${p.name}.png`, fullPage: false });
  console.log(`captured ${p.name}`);
}

if (!filter || filter === 'mobile') {
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, storageState: await context.storageState() });
  const mp = await mobile.newPage();
  await mp.goto(`${BASE}/dashboard`);
  await mp.waitForTimeout(2500);
  await mp.screenshot({ path: `${OUT}/21-mobile-dashboard.png` });
  await mobile.close();
}

if (!filter || filter === 'dark') {
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await context.storageState() });
  const dp = await dark.newPage();
  await dp.goto(`${BASE}/dashboard`);
  await dp.waitForTimeout(3000);
  await dp.screenshot({ path: `${OUT}/22-dark-dashboard.png` });
  await dark.close();
}

await browser.close();
if (errors.length) {
  console.log('\nBrowser errors:');
  for (const e of [...new Set(errors)]) console.log(` - ${e}`);
}
