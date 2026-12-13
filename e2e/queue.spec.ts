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
  for (const path of ['/queue', '/calendar', '/dashboard', '/profile', '/admin', '/account-status', '/legacy-session']) {
    await page.goto(path);
    if (path === '/legacy-session') {
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
      continue;
    }
    await expectSignIn(page);
  }
});

test('registration asks for the six required fields', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'რეგისტრაცია' })).toBeVisible();
  await expect(page.getByLabel('სახელი')).toBeVisible();
  await expect(page.getByLabel('გვარი')).toBeVisible();
  await expect(page.getByLabel('ავტომობილის ნომერი')).toBeVisible();
  await expect(page.getByLabel('ელფოსტა')).toBeVisible();
  await expect(page.getByLabel('ტელეფონის ნომერი')).toBeVisible();
  await expect(page.locator('.phone-prefix')).toHaveText('+995');
  await expect(page.getByText('თქვენი საკონტაქტო ნომერი ხელმისაწვდომი იქნება დამტკიცებული მომხმარებლებისთვის')).toBeVisible();
  await expect(page.locator('#register-password')).toBeVisible();
  await expect(page.locator('input')).toHaveCount(6);
  await expect(page.getByRole('link', { name: 'ადმინისტრირება' })).toHaveCount(0);
});

test('registration rejects an invalid Georgian phone number', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('სახელი').fill('ნინო');
  await page.getByLabel('გვარი').fill('ბერიძე');
  await page.getByLabel('ავტომობილის ნომერი').fill('AA123BB');
  await page.getByLabel('ელფოსტა').fill('driver@example.com');
  await page.getByLabel('ტელეფონის ნომერი').fill('12345');
  await page.locator('#register-password').fill('TestPass123');
  await page.getByRole('button', { name: 'რეგისტრაცია' }).click();
  await expect(page.getByRole('alert')).toHaveText('შეიყვანეთ სწორი ქართული მობილურის ნომერი.');
});

test('registration form stays usable on a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/register');
  await expect(page.getByLabel('ტელეფონის ნომერი')).toBeVisible();
  await expect(page.locator('.phone-prefix')).toHaveText('+995');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
});

test('admin route uses the shared login and the public page has no admin link', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'ადმინისტრირება' })).toHaveCount(0);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
  await expect(page.getByLabel('დამიმახსოვრე')).toBeChecked();
});
