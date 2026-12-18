import { expect, type Page } from '@playwright/test';

export const PASSWORD = process.env.DEMO_PASSWORD ?? 'Veyra@Demo2026';

export async function login(page: Page, email: string): Promise<void> {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Control tower' })).toBeVisible();
}

/** Chooses an option from a Radix Select identified by its trigger id or label. */
export async function choose(page: Page, triggerId: string, option: RegExp | string): Promise<void> {
  await page.locator(`#${triggerId}`).click();
  await page.getByRole('option', { name: option }).first().click();
}

export async function chooseMaterial(page: Page, triggerId: string, sku: string): Promise<void> {
  await page.locator(`#${triggerId}`).click();
  await page.getByPlaceholder('Type to search…').fill(sku);
  await page.getByRole('option', { name: new RegExp(sku) }).first().click();
}

/** Runs a workflow action from the transfer page: opens the dialog and confirms it. */
export async function runAction(page: Page, label: string, fill?: (dialog: ReturnType<Page['getByRole']>) => Promise<void>): Promise<void> {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  if (fill) await fill(dialog);
  await dialog.getByRole('button', { name: label, exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function apiJson<T>(page: Page, path: string): Promise<T> {
  return page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path) as Promise<T>;
}

export const uid = () => Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
