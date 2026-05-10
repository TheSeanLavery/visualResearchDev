import { test, expect } from '@playwright/test';

test('has title, renders canvas, and runs without errors', async ({ page }) => {
  let consoleErrors = [];
  page.on('console', msg => {
      if (msg.type() === 'error' && !msg.text().includes('favicon')) {
          consoleErrors.push(msg.text());
      }
  });
  
  let pageErrors = [];
  page.on('pageerror', exception => {
      pageErrors.push(exception.message);
  });

  await page.goto('/');

  await expect(page).toHaveTitle(/Visual Research Dev: Parallax Occlusion Mapping/);

  const canvas = page.locator('canvas').last();
  await expect(canvas).toBeVisible();

  // Let it render for 3 seconds so the user can visually confirm it
  await page.waitForTimeout(3000);
  
  await page.screenshot({ path: 'screenshot.png' });
  
  expect(consoleErrors).toHaveLength(0);
  expect(pageErrors).toHaveLength(0);
});
