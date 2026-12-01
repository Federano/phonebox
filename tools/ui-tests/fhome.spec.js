const { test, expect: expect0 } = require('@playwright/test');
const expect = expect0.configure({ timeout: 10000 });

// Federano "Início" for work (option 2): clock and date, small "tocando agora", the next meeting, today's meetings as a
// strip, the newest open SUPs as cards; a SUP tapped goes to Chamados (marked) and opens on the PC.
test.use({ viewport: { width: 1280, height: 800 } });

test('the work start page shows the meetings, the SUPs and the song, and a SUP goes to Chamados', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/panel/');
  await page.evaluate(() => {
    localStorage.clear(); localStorage.setItem('federano.ftheme', '01');
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [], display: { idleReturnSec: 0 }, pages: [
      { id: 'inicio', title: 'Início', enabled: true, widgets: [{ id: 'fh', type: 'fhome', x: 0, y: 0, w: 12, h: 6, options: {} }] },
      { id: 'reunioes', title: 'Reuniões', enabled: true, widgets: [{ id: 'mt', type: 'meetings', x: 0, y: 0, w: 12, h: 6, options: { alertMin: 0 } }] },
      { id: 'chamados', title: 'Chamados', enabled: true, widgets: [{ id: 'j', type: 'jira', x: 0, y: 0, w: 12, h: 6, options: {} }] }] }));
  });
  await page.reload();
  const home = page.locator('.w-fhome');
  await expect(home.locator('.fh-time')).toHaveText(/^\d\d:\d\d$/);
  await expect(home.locator('.fh-clock .fh-date b')).not.toBeEmpty();
  // no PC metrics on the work page
  await expect(home.locator('.fh-pill, .fh-st, canvas')).toHaveCount(0);
  // today's meetings as a strip, with "agora" and the next meeting at the top
  await expect(home.locator('.fh-strip .fh-ev')).toHaveCount(3);
  await expect(home.locator('.fh-strip .fh-now')).toHaveCount(1);
  await expect(home.locator('.fh-next b')).toHaveText('Revisão do projeto Federano');
  await expect(home.locator('.fh-np b')).not.toHaveText('');
  // the SUPs as cards, newest first, each status in its own colour
  await expect(home.locator('.fh-sup')).toHaveCount(3);
  await expect(home.locator('.fh-sup .k').first()).toHaveText('SUP-2481');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/inicio.png' });
  // a SUP tapped: the Chamados page with it marked, and it opens on the PC
  await home.locator('.fh-sup', { hasText: 'SUP-2475' }).click();
  await expect(page.locator('.w-jira .jr-r.focus')).toContainText('SUP-2475');
  await expect(page.locator('#toast')).toContainText('Chrome do trabalho');
  expect(errors).toEqual([]);
});
