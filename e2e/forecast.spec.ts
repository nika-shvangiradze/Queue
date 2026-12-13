import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const shots = resolve('artifacts/forecast');

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('ელფოსტა').fill(email);
  await page.locator('#login-password').fill('DemoPass123!');
  await page.getByRole('button', { name: 'შესვლა' }).click();
  await expect(page.getByRole('link', { name: 'რიგი' })).toBeVisible();
}

function seed() {
  execFileSync('node', ['scripts/seed-forecast-local.mjs'], { stdio: 'inherit' });
}

test.beforeAll(() => {
  mkdirSync(shots, { recursive: true });
  seed();
});

test('join dialog asks for estimated duration and stays compact on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'mariam.demo@damteni.local');
  await page.getByRole('link', { name: 'რიგი' }).click();
  await expect(page.getByRole('button', { name: 'რიგში ჩადგომა' })).toBeVisible();
  await page.getByRole('button', { name: 'რიგში ჩადგომა' }).click();
  const dialog = page.getByRole('dialog', { name: 'რიგში ჩადგომა' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('რამდენი ხანი გჭირდებათ ავტომობილის დასატენად?')).toBeVisible();
  await expect(dialog.getByLabel('საათი')).toBeVisible();
  await expect(dialog.getByLabel('წუთი')).toBeVisible();
  await expect(dialog).not.toContainText(/\b(AM|PM)\b/);
  await expect(dialog.getByRole('button', { name: 'გაუქმება' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
  await page.screenshot({ path: resolve(shots, 'join-dialog-mobile-390.png'), fullPage: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: resolve(shots, 'join-dialog-desktop-1440.png'), fullPage: true });
  await dialog.getByRole('button', { name: 'გაუქმება' }).click();
  await expect(dialog).toHaveCount(0);
});

test('waiting queue shows duration forecasts without changing the active charging card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'nino.demo@damteni.local');
  await page.getByRole('link', { name: 'რიგი' }).click();
  await expect(page.locator('.status-card')).toBeVisible();
  await expect(page.locator('.queue-item').first()).toBeVisible();
  await expect(page.locator('.queue-forecast').first()).toBeVisible();
  await expect(page.getByText('თქვენი სავარაუდო დრო')).toHaveCount(0);
  await expect(page.getByText('თქვენი ადგილი')).toHaveCount(0);
  await expect(page.locator('.queue-item.is-mine .queue-forecast')).toBeVisible();
  await expect(page.locator('.queue-item.is-mine .call-button')).toHaveCount(0);
  await expect(page.locator('.queue-item.is-mine').getByRole('button', { name: 'ხანგრძლივობის შეცვლა' })).toHaveCount(0);
  await expect(page.locator('.upcoming-reservation')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\b(AM|PM)\b/);
  await page.screenshot({ path: resolve(shots, 'waiting-queue-desktop-1440.png'), fullPage: true });

  for (const width of [320, 360, 375, 390, 414, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    const phone = page.locator('.queue-call .call-button').first();
    if (await phone.count()) {
      await expect(phone).toBeVisible();
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: resolve(shots, 'waiting-queue-mobile-390.png'), fullPage: true });
});

test('duration updates stay synchronized across two browser sessions', async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const pageA = await first.newPage();
  const pageB = await second.newPage();
  await signIn(pageA, 'nino.demo@damteni.local');
  await signIn(pageB, 'ana.demo@damteni.local');
  await pageA.getByRole('link', { name: 'რიგი' }).click();
  await pageB.getByRole('link', { name: 'რიგი' }).click();
  await expect(pageA.getByRole('button', { name: 'ხანგრძლივობის შეცვლა' })).toBeVisible();
  await pageA.getByRole('button', { name: 'ხანგრძლივობის შეცვლა' }).click();
  const dialog = pageA.getByRole('dialog', { name: 'ხანგრძლივობის შეცვლა' });
  await dialog.getByLabel('საათი').selectOption('2');
  await dialog.getByLabel('წუთი').selectOption('30');
  await dialog.getByRole('button', { name: 'ხანგრძლივობის შეცვლა' }).click();
  await expect(pageB.locator('.queue-item').first()).toContainText('2 სთ 30 წთ', { timeout: 15_000 });
  await first.close();
  await second.close();
});

test('healthy idle queue page makes no repetitive RPC requests for 120 seconds', async ({ page }) => {
  const rpcCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/rest/v1/rpc/')) rpcCalls.push(request.url());
  });
  await signIn(page, 'nino.demo@damteni.local');
  await page.getByRole('link', { name: 'რიგი' }).click();
  await expect(page.locator('.status-card')).toBeVisible();
  await page.waitForTimeout(4000);
  const baseline = rpcCalls.length;
  await page.waitForTimeout(120_000);
  expect(rpcCalls.length).toBe(baseline);
});
