const { test, expect: expect0 } = require('@playwright/test');
const expect = expect0.configure({ timeout: 10000 });

// Federano "Sistema": four metric buttons, the chosen one fills the big chart, an overview on the side.
test.use({ viewport: { width: 1280, height: 800 } });

test('the system page shows the metrics, switches the chart and the overview', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/panel/');
  await page.evaluate(() => {
    localStorage.clear(); localStorage.setItem('federano.ftheme', '01');
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [], display: { idleReturnSec: 0 }, pages: [
      { id: 'system', title: 'Sistema', enabled: true, widgets: [{ id: 's', type: 'fsystem', x: 0, y: 0, w: 12, h: 6, options: {} }] }] }));
  });
  await page.reload();
  const w = page.locator('.w-fsys');
  await expect(w.locator('.fs-metric')).toHaveCount(4);
  await expect(w.locator('.fs-metric.on .fs-lbl')).toHaveText('CPU');
  await expect(w.locator('.fs-big')).toHaveText(/\d+%/);
  await expect(w.locator('.fs-bar')).toHaveCount(5);   // memory, GPU memory, two disks, network
  await w.locator('.fs-metric', { hasText: 'Memória' }).click();
  await expect(w.locator('.fs-name')).toHaveText('Memória RAM');
  await expect(w.locator('.fs-big')).toContainText('GB');
  // the chart draws the last minute (the demo adds a point a second)
  await expect.poll(() => w.locator('.fs-cv').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }), { timeout: 8000 }).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/sistema.png' });
  expect(errors).toEqual([]);
});
