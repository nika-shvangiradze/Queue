import { expect, test } from '@playwright/test';

async function expectSignIn(page: import('@playwright/test').Page) {
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
  await expect(page.getByLabel('დამიმახსოვრე')).toBeChecked();
  await expect(page.getByRole('link', { name: 'რიგი' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'სტატისტიკა' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'პროფილი' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'ადმინისტრირება' })).toHaveCount(0);
  await expect(page.getByText('ახლა იტენება')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'რიგში ჩადგომა' })).toHaveCount(0);
}

test('unauthenticated visitors see the sign-in page and no queue data', async ({ page }) => {
  await page.goto('/');
  await expectSignIn(page);
  await expect(page.getByRole('link', { name: 'დაგავიწყდათ პაროლი?' })).toHaveCount(0);
  await expect(page.getByText('დავიწყებული პაროლი ავტომატურად ვერ აღდგება.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'რეგისტრაცია' })).toBeVisible();
  await expect(page.locator('#login-password')).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'პაროლის ჩვენება' }).click();
  await expect(page.locator('#login-password')).toHaveAttribute('type', 'text');
});

test('direct protected URLs redirect unauthenticated visitors to sign-in', async ({ page }) => {
  for (const path of ['/queue', '/dashboard', '/profile', '/admin', '/account-status', '/legacy-session']) {
    await page.goto(path);
    if (path === '/legacy-session') {
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
      continue;
    }
    await expectSignIn(page);
  }
});

test('registration asks for the five required fields', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'რეგისტრაცია' })).toBeVisible();
  await expect(page.getByLabel('სახელი')).toBeVisible();
  await expect(page.getByLabel('გვარი')).toBeVisible();
  await expect(page.getByLabel('ავტომობილის ნომერი')).toBeVisible();
  await expect(page.getByLabel('ელფოსტა')).toBeVisible();
  await expect(page.locator('#register-password')).toBeVisible();
  await expect(page.locator('input')).toHaveCount(5);
  await expect(page.getByRole('link', { name: 'ადმინისტრირება' })).toHaveCount(0);
});

test('admin route uses the shared login and the public page has no admin link', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'ადმინისტრირება' })).toHaveCount(0);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
  await expect(page.getByLabel('დამიმახსოვრე')).toBeChecked();
});
