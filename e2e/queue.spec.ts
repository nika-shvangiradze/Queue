import { expect, test } from '@playwright/test';

test('public visitors can view the queue and are sent to login before joining', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'დატენვის რიგი' })).toBeVisible();
  await expect(page.getByText('იტვირთება...')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'რიგი' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'სტატისტიკა' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'პროფილი' })).toBeVisible();

  const join = page.getByRole('button', { name: 'რიგში ჩადგომა' });
  if (await join.isVisible().catch(() => false)) {
    await join.click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
    await expect(page.getByLabel('დამიმახსოვრე')).toBeChecked();
    await expect(page.getByRole('link', { name: 'დაგავიწყდათ პაროლი?' })).toHaveCount(0);
    await expect(page.getByText('დავიწყებული პაროლი ავტომატურად ვერ აღდგება.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'რეგისტრაცია' })).toBeVisible();
    await expect(page.locator('#login-password')).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'პაროლის ჩვენება' }).click();
    await expect(page.locator('#login-password')).toHaveAttribute('type', 'text');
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
});

test('protected dashboard and profile redirect unauthenticated visitors', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/profile');
  await expect(page).toHaveURL(/\/login/);
});

test('admin page still asks for administrator credentials', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'ადმინისტრირება' })).toBeVisible();
  await expect(page.getByLabel('ელფოსტა')).toBeVisible();
  await expect(page.getByLabel('პაროლი')).toBeVisible();
});
