import { expect, test } from '@playwright/test';
import { apiJson, choose, chooseMaterial, login, runAction, uid } from './helpers';

/**
 * The assignment's mandatory flow, end to end through the UI:
 * login → warehouse → material → stock → request → approve/reserve → dispatch → receive →
 * complete → balances → history → ledger → audit.
 */
test('complete stock transfer lifecycle with correct balances and audit trail', async ({ page }) => {
  const id = uid();
  const code = `TST-${id}`;
  const sku = `E2E-${id}`;

  await login(page, 'admin@veyra.demo');

  // Warehouse creation
  await page.goto('/warehouses');
  await page.getByRole('button', { name: 'New warehouse' }).click();
  await page.locator('#w-code').fill(code);
  await page.locator('#w-name').fill(`E2E Test Store ${id}`);
  await page.locator('#w-city').fill('Nashik');
  await page.locator('#w-state').fill('Maharashtra');
  await page.getByRole('button', { name: 'Create warehouse' }).click();
  await expect(page.getByText(`${code} created`)).toBeVisible();
  await expect(page.getByRole('cell', { name: code })).toBeVisible();

  // Material creation
  await page.goto('/materials');
  await page.getByRole('button', { name: 'New material' }).click();
  await page.locator('#m-sku').fill(sku);
  await page.locator('#m-name').fill(`E2E spacer ${id}`);
  await page.getByRole('button', { name: 'Create material' }).click();
  await expect(page.getByText(`${sku} created`)).toBeVisible();

  // Stock initialisation (opening balance 1,000 at the new warehouse)
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await choose(page, 'adj-w', new RegExp(code));
  await chooseMaterial(page, 'adj-m', sku);
  await choose(page, 'adj-t', 'Opening balance');
  await page.locator('#adj-q').fill('1000');
  await page.locator('#adj-reason').fill('E2E opening stock');
  await page.getByRole('button', { name: 'Post adjustment' }).click();
  await expect(page.getByText('Opening balance posted')).toBeVisible();

  // Transfer request: new site → BLR-01, 300 units
  await page.goto('/transfers/new');
  await choose(page, 'src', new RegExp(code));
  await choose(page, 'dst', /BLR-01/);
  await chooseMaterial(page, 'm-0', sku);
  await page.locator('#q-0').fill('300');
  await expect(page.getByText(/1,000\s*pcs available/)).toBeVisible();
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page).toHaveURL(/\/transfers\/[a-f0-9]{24}$/);
  await expect(page.getByText('Requested', { exact: true }).first()).toBeVisible();
  const transferId = page.url().split('/').pop()!;

  const position = async (warehouseCode: string) => {
    const wh = (await apiJson<{ items: { id: string; code: string }[] }>(page, `/warehouses?q=${warehouseCode}&status=ALL`)).items.find((w) => w.code === warehouseCode)!;
    const mat = (await apiJson<{ items: { id: string }[] }>(page, `/materials?q=${sku}`)).items[0]!;
    const rows = (await apiJson<{ items: { onHand: number; reserved: number; available: number }[] }>(page, `/inventory?warehouseId=${wh.id}&materialId=${mat.id}`)).items;
    return rows[0] ?? { onHand: 0, reserved: 0, available: 0 };
  };
  expect(await position(code)).toMatchObject({ onHand: 1000, reserved: 0 });

  // Approve → reservation
  await runAction(page, 'Approve & reserve');
  await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
  expect(await position(code)).toMatchObject({ onHand: 1000, reserved: 300, available: 700 });

  // Dispatch
  await runAction(page, 'Mark dispatched', async (d) => {
    await d.locator('#carrier').fill('E2E Carriers');
    await d.locator('#tracking').fill(`LR-${id}`);
  });
  await expect(page.getByText('In transit', { exact: true }).first()).toBeVisible();
  expect(await position(code)).toMatchObject({ onHand: 1000, reserved: 300 });

  // Receipt (full quantity, prefilled)
  await runAction(page, 'Record receipt');
  await expect(page.getByText('Received', { exact: true }).first()).toBeVisible();

  // Completion → atomic reconciliation
  await runAction(page, 'Complete & reconcile');
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  expect(await position(code)).toMatchObject({ onHand: 700, reserved: 0, available: 700 });
  expect(await position('BLR-01')).toMatchObject({ onHand: 300, reserved: 0 });

  // Ledger and audit on the transfer page
  await page.getByRole('tab', { name: /Ledger/ }).click();
  await expect(page.getByRole('cell', { name: 'Transfer Out' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Transfer In' })).toBeVisible();
  await page.getByRole('tab', { name: /Audit/ }).click();
  await expect(page.getByRole('cell', { name: 'transfer.complete' })).toBeVisible();

  // Transfer history
  await page.goto(`/transfers?q=${sku}`);
  await expect(page.getByRole('row').filter({ hasText: 'Completed' }).filter({ hasText: code })).toHaveCount(1);

  // Replay safety: the API refuses a second completion
  const detail = await apiJson<{ version: number }>(page, `/transfers/${transferId}`);
  const replay = await page.evaluate(
    async ({ id, version }) => {
      const me = await (await fetch('/api/v1/auth/me')).json();
      const res = await fetch(`/api/v1/transfers/${id}/actions/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ expectedVersion: version }),
      });
      return res.status;
    },
    { id: transferId, version: detail.version },
  );
  expect(replay).toBe(409);
  expect(await position(code)).toMatchObject({ onHand: 700 });
});
