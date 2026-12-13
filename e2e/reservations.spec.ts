import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

test.beforeAll(() => {
  execFileSync('node', ['scripts/seed-reservations-local.mjs', 'default'], { stdio: 'inherit' });
});

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('ელფოსტა').fill(email);
  await page.locator('#login-password').fill('DemoPass123!');
  await page.getByRole('button', { name: 'შესვლა' }).click();
  await expect(page.getByRole('link', { name: 'კალენდარი' })).toBeVisible();
}

async function openCalendar(page: Page) {
  await page.getByRole('link', { name: 'კალენდარი' }).click();
  await expect(page.getByRole('heading', { name: 'კალენდარი' })).toBeVisible();
  await expect(page.locator('.allowance-card')).toBeVisible();
  await expect(page.locator('.cycle-day').first()).toBeVisible();
  await expect(page.locator('.allowance-counter')).not.toHaveText('—');
}

async function openBookingIfPossible(page: Page) {
  const bookable = page.locator('.cycle-day.is-available, .cycle-day.is-partial').first();
  if (await bookable.count()) {
    await bookable.click();
  }
  const book = page.getByRole('button', { name: 'დროის დაჯავშნა' });
  try {
    await expect(book).toBeEnabled({ timeout: 4000 });
  } catch {
    return false;
  }
  await book.click();
  await expect(page.getByRole('dialog', { name: 'დროის დაჯავშნა' })).toBeVisible();
  return true;
}

test('calendar uses Georgian dates, 24-hour times, and a prominent allowance card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'mariam.demo@damteni.local');
  await openCalendar(page);
  await expect(page.locator('.allowance-card')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'დაჯავშნის უფლება' })).toBeVisible();
  await expect(page.locator('.allowance-counter')).toHaveText('1/1');
  await expect(page.getByText('მომდევნო პერიოდის გახსნა')).toHaveCount(0);
  await expect(page.locator('.cycle-day').first().locator('small')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\d{4}-\d{2}-\d{2}/);
  await expect(page.locator('body')).not.toContainText(/\b(AM|PM)\b/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
});

test('booking modal uses a custom 24-hour picker and shows overnight end times', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, 'mariam.demo@damteni.local');
  await openCalendar(page);
  const opened = await openBookingIfPossible(page);
  expect(opened).toBe(true);
  const dialog = page.getByRole('dialog', { name: 'დროის დაჯავშნა' });
  if (opened) {
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('input[type="time"]')).toHaveCount(0);
    await expect(dialog).not.toContainText(/\b(AM|PM)\b/);
    await page.locator('#booking-start').click();
    await expect(page.locator('#booking-start-hour-13')).toBeVisible();
    await page.locator('#booking-start-hour-13').click();
    await page.locator('#booking-start-minute-00').click();
    await expect(page.locator('#booking-start')).toHaveAttribute('aria-expanded', 'false');
    await page.locator('#booking-end').click();
    await page.locator('#booking-end-hour-21').click();
    await page.locator('#booking-end-minute-00').click();
    await expect(dialog.getByText('13:00').first()).toBeVisible();
    await expect(dialog.getByText('21:00').first()).toBeVisible();
    await expect(dialog.getByText('დატენვის ხანგრძლივობა: 8 სთ')).toBeVisible();
    await page.locator('#booking-end').click();
    await page.locator('#booking-end-hour-06').click();
    await page.locator('#booking-end-minute-00').click();
    await expect(dialog.getByText(/დასრულების დრო ეკუთვნის მომდევნო დღეს/)).toBeVisible();
    await expect(dialog.getByText('დასრულება: 06:00 · მომდევნო დღე')).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('calendar and booking modal remain usable on a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'mariam.demo@damteni.local');
  await openCalendar(page);
  await expect(page.locator('.allowance-card')).toBeVisible();
  await expect(page.locator('.cycle-calendar')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  expect(overflow).toBe(false);
  if (await openBookingIfPossible(page)) {
    await expect(page.locator('input[type="time"]')).toHaveCount(0);
  }
});

const calendarViewports = [320, 360, 375, 390, 414, 430, 768, 1024, 1440];

test('calendar layout stays within the viewport without overlapping dates', async ({ page }) => {
  await signIn(page, 'mariam.demo@damteni.local');
  await openCalendar(page);

  for (const width of calendarViewports) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await expect(page.locator('.cycle-day')).toHaveCount(14);
    const layout = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('.cycle-day')].map((node) => {
        const rect = node.getBoundingClientRect();
        const label = node.querySelector('strong');
        const labelRect = label?.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
          clipped:
            !label ||
            !labelRect ||
            label.scrollWidth > label.clientWidth + 1 ||
            labelRect.left < rect.left - 0.5 ||
            labelRect.right > rect.right + 0.5 ||
            labelRect.top < rect.top - 0.5 ||
            labelRect.bottom > rect.bottom + 0.5,
        };
      });
      const overlaps: number[] = [];
      for (let index = 0; index < cells.length; index += 1) {
        for (let other = index + 1; other < cells.length; other += 1) {
          const a = cells[index];
          const b = cells[other];
          if (!a || !b) continue;
          const separated = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
          if (!separated) overlaps.push(index);
        }
      }
      const widths = cells.map((cell) => cell.width);
      const heights = cells.map((cell) => cell.height);
      const counter = document.querySelector('.allowance-counter');
      const counterStyle = counter ? getComputedStyle(counter) : null;
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        bodyOverflow: document.body.scrollWidth > document.documentElement.clientWidth + 1,
        overlaps: overlaps.length,
        clipped: cells.filter((cell) => cell.clipped).length,
        widthSpread: Math.max(...widths) - Math.min(...widths),
        heightSpread: Math.max(...heights) - Math.min(...heights),
        counterWrap: counterStyle ? counterStyle.whiteSpace !== 'nowrap' || counterStyle.flexShrink !== '0' : true,
        counterHeight: counter?.getBoundingClientRect().height ?? 0,
        weekdayHeaders: document.querySelectorAll('.cycle-weekdays span').length,
      };
    });
    expect(layout.overflow, `horizontal overflow at ${width}px`).toBe(false);
    expect(layout.bodyOverflow, `body overflow at ${width}px`).toBe(false);
    expect(layout.overlaps, `overlapping dates at ${width}px`).toBe(0);
    expect(layout.clipped, `clipped dates at ${width}px`).toBe(0);
    expect(layout.widthSpread).toBeLessThanOrEqual(1.5);
    expect(layout.heightSpread).toBeLessThanOrEqual(1.5);
    expect(layout.counterWrap).toBe(false);
    expect(layout.counterHeight).toBeLessThan(28);
    expect(layout.weekdayHeaders).toBe(7);
  }
});

test('captures updated desktop and mobile calendar screenshots', async ({ page }) => {
  mkdirSync(resolve('artifacts/reservations'), { recursive: true });
  await signIn(page, 'mariam.demo@damteni.local');
  await openCalendar(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('.cycle-day').first()).toBeVisible();
  await page.screenshot({ path: 'artifacts/reservations/allowance-calendar-desktop-1440.png', fullPage: true });
  expect(await openBookingIfPossible(page)).toBe(true);
  await page.screenshot({ path: 'artifacts/reservations/allowance-booking-desktop-1440.png', fullPage: true });
  await page.locator('#booking-start').click();
  await page.screenshot({ path: 'artifacts/reservations/allowance-booking-picker-desktop-1440.png', fullPage: true });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'გაუქმება' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'artifacts/reservations/allowance-calendar-mobile-390.png', fullPage: true });
  for (const width of [320, 360, 390, 430, 1440]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await page.screenshot({ path: `artifacts/reservations/calendar-after-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await openBookingIfPossible(page)).toBe(true);
  await page.screenshot({ path: 'artifacts/reservations/allowance-booking-mobile-390.png', fullPage: true });
  await page.locator('#booking-start').click();
  await page.screenshot({ path: 'artifacts/reservations/allowance-booking-picker-mobile-390.png', fullPage: true });
});
