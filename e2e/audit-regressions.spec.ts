import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('ელფოსტა').fill(email);
  await page.locator('#login-password').fill('DemoPass123!');
  await page.getByRole('button', { name: 'შესვლა' }).click();
  await expect(page.getByRole('link', { name: 'რიგი' })).toBeVisible();
}

test('login fields stay inside a 320px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'შესვლა' })).toBeVisible();
  const overflow = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    return [...document.querySelectorAll('.field, .field input, .password-wrap, .primary-action')].some((element) => {
      const rect = element.getBoundingClientRect();
      return rect.right > viewport + 1 || rect.left < -1;
    });
  });
  expect(overflow).toBe(false);
});

test('estimated duration dialog closes with Escape', async ({ page }) => {
  await signIn(page, 'mariam.demo@damteni.local');
  await page.getByRole('link', { name: 'რიგი' }).click();
  const join = page.getByRole('button', { name: 'რიგში ჩადგომა' });
  if ((await join.count()) === 0) {
    test.skip(true, 'Join button is unavailable for this local queue state.');
    return;
  }
  await join.click();
  await expect(page.getByRole('dialog', { name: 'რიგში ჩადგომა' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'რიგში ჩადგომა' })).toHaveCount(0);
});

test('calendar info dialog keeps its title visible on a short mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, 'mariam.demo@damteni.local');
  await page.getByRole('link', { name: 'კალენდარი' }).click();
  await page.getByRole('button', { name: 'დაჯავშნის ინფორმაცია' }).click();
  const title = page.locator('#calendar-info-title');
  await expect(title).toBeVisible();
  const box = await title.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(await page.locator('#calendar-info').evaluate((element) => element.scrollTop)).toBe(0);
});

test('evening booking slot opens with a valid default duration', async ({ page }) => {
  await signIn(page, 'mariam.demo@damteni.local');
  await page.getByRole('link', { name: 'კალენდარი' }).click();
  await expect(page.locator('.cycle-calendar')).toBeVisible();
  const days = page.locator('.cycle-day');
  let found = false;
  for (let index = 0; index < (await days.count()); index += 1) {
    await days.nth(index).click();
    const evening = page.locator('.timeline-slot.is-available:not([disabled])').filter({ hasText: /2[0-3]:/ });
    if (await evening.count()) {
      await evening.first().click();
      found = true;
      break;
    }
  }
  if (!found) {
    test.skip(true, 'No evening availability in the current local calendar.');
    return;
  }
  const dialog = page.getByRole('dialog', { name: 'დროის დაჯავშნა' });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('დატენვის ხანგრძლივობა მაქსიმუმ 9 საათია.');
  await expect(page.getByRole('button', { name: 'ჯავშნის დადასტურება' })).toBeEnabled();
  await page.keyboard.press('Escape');
});
