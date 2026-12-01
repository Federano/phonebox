const { test, expect: expect0 } = require('@playwright/test');
const expect = expect0.configure({ timeout: 15000 });

// Federano "Chamados": the Jira cases (demo agent), the tabs, opening a case, and the alert over another page.
test.use({ viewport: { width: 1280, height: 800 } });

test('lists the cases, filters them, opens one and alerts an update on any page', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/panel/');
  await page.evaluate(() => {
    localStorage.clear(); localStorage.setItem('federano.ftheme', '01');
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [], display: { idleReturnSec: 0 }, pages: [
      { id: 'inicio', title: 'Início', enabled: true, widgets: [{ id: 'c', type: 'clock', x: 0, y: 0, w: 12, h: 6, options: {} }] },
      { id: 'chamados', title: 'Chamados', enabled: true, widgets: [{ id: 'j', type: 'jira', x: 0, y: 0, w: 12, h: 6, options: {} }] }] }));
    // an update from the client is waiting (and this tablet already looked at Jira once)
    localStorage.setItem('federano.jiraAlerted', '[]');
    localStorage.setItem('pb-demo-jira-ev', JSON.stringify([{ id: 'SUP-2481|x', key: 'SUP-2481', title: 'Erro ao emitir nota fiscal', kind: 'comment', who: 'client', by: 'Ana', text: 'O erro continua com mais de 10 itens.' }]));
  });
  await page.reload();
  // the alert comes over the start page, with who wrote it and the text
  const alert = page.locator('.jr-alert.in');
  await expect(alert).toBeVisible({ timeout: 20000 });
  await expect(alert.locator('.jr-who')).toContainText('Cliente comentou');
  await expect(alert.locator('.jr-tag')).toHaveText('Público');
  await expect(alert.locator('.jr-text')).toHaveText('O erro continua com mais de 10 itens.');
  expect(await alert.evaluate((a) => [...a.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= a.getBoundingClientRect().right + 1))).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/jira-alert.png' });
  // centred, it stays 30 s, with "Lembrar de novo" and "Ok, vi"
  await expect(alert.locator('.jr-btn')).toHaveText(['Abrir no navegador', 'Lembrar de novo', 'Ok, vi']);
  await expect(alert.locator('.jr-left')).toContainText('some em');
  await alert.locator('.jr-btn', { hasText: 'Ok, vi' }).click();
  await expect(page.locator('.jr-alert')).toHaveCount(0);
  await page.locator('.f-rail-i[data-k="jira"]').click();
  // the page: three counters, the list, the tabs
  const w = page.locator('.w-jira');
  await expect(w.locator('.jr-r')).toHaveCount(3);
  await expect(w.locator('.jr-stats b').first()).toHaveText('3');
  await expect(w.locator('.jr-stats .wt b')).toHaveText('1');
  // every status tag has its own colour, and the daily button just says MEET DIARIA
  const tagColors = await w.locator('.jr-st').evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
  expect(new Set(tagColors).size).toBe(3);
  // the tags filter the list; the magnifier searches it
  await w.locator('.jr-tag2', { hasText: 'Em andamento' }).click();
  await expect(w.locator('.jr-r')).toHaveCount(1);
  await w.locator('.jr-clear').click();
  await w.locator('.jr-lupa').click();
  await w.locator('.jr-search input').fill('banco');
  await expect(w.locator('.jr-r')).toHaveCount(1);
  await expect(w.locator('.jr-r mark')).toHaveText('banco');
  await w.locator('.jr-lupa').click();
  await expect(w.locator('.jr-r')).toHaveCount(3);
  // every OP and SUP handled, open or closed
  await w.locator('.jr-f[data-f="handled"]').click();
  await expect(w.locator('.jr-r')).toHaveCount(4);
  await expect(w.locator('.jr-r .jr-key', { hasText: 'OP-1201' })).toHaveCount(1);
  // the finished SUPs and OPs, and SUP or OP only
  await expect(w.locator('.jr-f[data-f="new"]')).toHaveCount(0);
  await expect(w.locator('.jr-f[data-f="today"]')).toContainText('MEET DO DIA');
  await expect(w.locator('.jr-proj')).toHaveCount(0);   // SUP / OP only on FINALIZADOS
  await w.locator('.jr-f[data-f="done"]').click();
  await expect(w.locator('.jr-r')).toHaveCount(3);
  await w.locator('.jr-proj', { hasText: 'OP' }).click();
  await expect(w.locator('.jr-r')).toHaveCount(1);
  await w.locator('.jr-proj', { hasText: 'OP' }).click();
  await expect(w.locator('.jr-r')).toHaveCount(3);
  await w.locator('.jr-f[data-f="wait"]').click();
  await expect(w.locator('.jr-r')).toHaveCount(1);
  await w.locator('.jr-f[data-f="today"]').click();
  await expect(w.locator('.jr-r')).toHaveCount(2);
  await expect(w.locator('.jr-st.done')).toHaveCount(1);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/jira-today.png' });
  await expect(w.locator('.jr-daily')).toHaveText('MEET DIARIA');
  await w.locator('.jr-daily').click();
  await expect(page.locator('#toast')).toContainText('MEET DIARIA');
  await w.locator('.jr-f[data-f="all"]').click();
  await w.locator('.jr-r').first().click();
  await expect(page.locator('#toast')).toContainText('Chrome do trabalho');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/jira.png' });
  expect(errors).toEqual([]);
});
