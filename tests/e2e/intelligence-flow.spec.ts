import { expect, test } from '@playwright/test';
import { apiJson, login, runAction } from './helpers';

/**
 * Golden demo (spec §9.4): the radar flags BRG-6205 at Pune, the optimiser recommends 220 from
 * Bengaluru, the what-if shows the impact, the Pune manager confirms a proposal (creating a
 * REQUESTED transfer only), the Bengaluru manager approves and dispatches, and Pune receives and
 * completes. Requires a freshly seeded database.
 */
test('shortage → optimise → simulate → propose → confirm → approve → execute', async ({ page }) => {
  await login(page, 'pune.manager@veyra.demo');
  const bearing = (await apiJson<{ items: { id: string }[] }>(page, '/materials?q=BRG-6205')).items[0]!;
  const pune = (await apiJson<{ items: { id: string }[] }>(page, '/warehouses?q=PNQ-01')).items[0]!;
  const puneStock = async () => (await apiJson<{ items: { onHand: number; available: number }[] }>(page, `/inventory?warehouseId=${pune.id}&materialId=${bearing.id}`)).items[0]!;
  expect(await puneStock()).toMatchObject({ onHand: 80 });

  // Detection
  await page.goto('/intelligence');
  const alert = page.getByRole('button').filter({ hasText: 'BRG-6205 at PNQ-01 is below safety stock' });
  await expect(alert).toBeVisible();
  await alert.getByRole('link', { name: 'Find donors' }).click();

  // Optimisation (auto-runs from the alert context)
  await expect(page).toHaveURL(/\/intelligence\/rebalance\?/);
  const leg = page.getByRole('row').filter({ hasText: 'BLR-01' }).filter({ hasText: '₹1,760' });
  await expect(leg).toBeVisible();
  await expect(page.getByText('Optimal for stated cost model')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'MAA-01' }).first()).toContainText('Not needed');

  // Simulation of an alternative move — read-only
  await page.goto(`/intelligence/simulate?materialId=${bearing.id}`);
  await page.getByRole('combobox').filter({ hasText: 'From' }).click();
  await page.getByRole('option', { name: /BLR-01/ }).click();
  await page.getByRole('combobox').filter({ hasText: 'To' }).click();
  await page.getByRole('option', { name: /PNQ-01/ }).click();
  await page.getByPlaceholder('0').first().fill('400');
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.getByText(/BLR-01 would drop to 250 available, below its safety stock/)).toBeVisible();
  expect(await puneStock()).toMatchObject({ onHand: 80 });

  // Proposal from the optimiser plan, then human confirmation
  await page.goto(`/intelligence/rebalance?materialId=${bearing.id}&destinationWarehouseId=${pune.id}`);
  await expect(page.getByRole('row').filter({ hasText: '₹1,760' })).toBeVisible();
  await page.getByRole('button', { name: /Create proposal/ }).click();
  await expect(page).toHaveURL(/\/intelligence\/proposals\/[a-f0-9]{24}$/);
  await expect(page.getByText(/Expires in/)).toBeVisible();
  await page.getByRole('button', { name: /Confirm & create transfer request/ }).click();
  await expect(page.getByText(/each awaits approval by its source manager/)).toBeVisible();
  const transferLink = page.getByRole('link', { name: /TR-\d{4}-\d{6}/ }).first();
  const transferHref = await transferLink.getAttribute('href');
  expect(await puneStock()).toMatchObject({ onHand: 80 });

  // Pune cannot approve its own inbound request; Bengaluru approves and dispatches
  await page.goto(transferHref!);
  await expect(page.getByRole('button', { name: 'Approve & reserve' })).toHaveCount(0);
  await login(page, 'blr.manager@veyra.demo');
  await page.goto(transferHref!);
  await runAction(page, 'Approve & reserve');
  await runAction(page, 'Mark dispatched');
  await expect(page.getByText('In transit', { exact: true }).first()).toBeVisible();

  // Pune receives and completes
  await login(page, 'pune.manager@veyra.demo');
  await page.goto(transferHref!);
  await runAction(page, 'Record receipt');
  await runAction(page, 'Complete & reconcile');
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  expect(await puneStock()).toMatchObject({ onHand: 300, available: 300 });

  // Copilot is honest when no AI provider is reachable (local/CI environments without Bedrock)
  await page.goto('/copilot');
  await expect(page.getByRole('heading', { name: 'Operations Copilot' })).toBeVisible();
});
