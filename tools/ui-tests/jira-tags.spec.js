const { test, expect } = require('@playwright/test');
const path = require('node:path');

// Exercise the production Jira widget with a fake agent. No work browser or real Jira case is opened.
async function preview(page, theme = '01') {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript((theme) => {
    localStorage.clear();
    localStorage.setItem('federano.ftheme', theme);
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [],
      display: { idleReturnSec: 0, homePage: 'chamados' }, pages: [{ id: 'chamados', title: 'JIRA', enabled: true,
        widgets: [{ id: 'j', type: 'jira', x: 0, y: 0, w: 12, h: 6, options: {} }] }] }));
  }, theme);
  await page.route('**/demo.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + `
      (() => {
        const c = (key, status) => ({ key, title: 'Chamado de exemplo ' + key, client: 'Cliente de exemplo', status,
          cat: 'indeterminate', pri: 'Medium', updated: '2026-12-01T18:00:00Z' });
        const open = [c('SUP-10', 'AGUARDANDO MEET'), c('SUP-20', 'AGUARDANDO PRODUTO'), c('SUP-30', 'AGUARDANDO PRODUTO')];
        window.__jiraData = { ok: true, at: Date.now(), open, today: [open[0]], handled: open, events: [] };
        window.__groupCalls = [];
        const original = window.fetch;
        window.fetch = async (input, options) => {
          const u = new URL(typeof input === 'string' ? input : input.url, location.href);
          if (u.pathname.endsWith('/api/jira')) return new Response(JSON.stringify(window.__jiraData), { headers: { 'Content-Type': 'application/json' } });
          if (u.pathname.endsWith('/api/jira/group')) {
            window.__groupCalls.push({ tag: u.searchParams.get('tag'), scope: u.searchParams.get('scope'), project: u.searchParams.get('project'), method: options.method });
            if (window.__groupDelay) await new Promise((resolve) => { window.__finishGroup = resolve; });
            return new Response(JSON.stringify(window.__groupResult || { ok: true, count: 2 }));
          }
          return original(input, options);
        };
      })();` });
  });
  await page.goto('/panel/');
  const w = page.locator('.w-jira');
  await expect(w.locator('.jr-r')).toHaveCount(3);
  await expect(w.locator('.jr-groupbar')).toHaveCount(1);
  return { w, errors };
}

test.use({ viewport: { width: 1280, height: 800 } });

test('bar appears for a tag, collapses and opens all its cases in the named group', async ({ page }) => {
  const { w, errors } = await preview(page);
  await expect(w.locator('.jr-groupbar')).toBeHidden();
  await expect(w.locator('.jr-group-toggle')).toBeHidden();
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO PRODUTO' }).click();
  await expect(w.locator('.jr-r')).toHaveCount(2);
  await expect(w.locator('.jr-group-open')).toHaveText('AGUARDANDO PRODUTO · 2 chamados');
  await w.locator('.jr-group-close').click();
  await expect(w.locator('.jr-groupbar')).toBeHidden();
  await w.locator('.jr-group-toggle').click();
  await expect(w.locator('.jr-groupbar')).toBeVisible();
  await page.screenshot({ path: path.join(__dirname, '../previews/jira-tags/barra-tablet.png') });
  await w.locator('.jr-lupa').click();
  await w.locator('input[type=search]').fill('SUP-20');
  await expect(w.locator('.jr-r')).toHaveCount(1);
  await expect(w.locator('.jr-group-open')).toContainText('2 chamados');
  await w.locator('.jr-group-open').click();
  await expect(page.locator('#toast')).toContainText('grupo AGUARDANDO PRODUTO');
  expect(await page.evaluate(() => window.__groupCalls)).toEqual([{ tag: 'AGUARDANDO PRODUTO', scope: 'all', project: '', method: 'POST' }]);
  await w.locator('.jr-clear').click();
  await expect(w.locator('.jr-groupbar')).toBeHidden();
  expect(errors).toEqual([]);
});

test('selected tags have separate groups and switching tabs clears the bar', async ({ page }) => {
  const { w } = await preview(page, '00');
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO PRODUTO' }).click();
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO MEET' }).click();
  await expect(w.locator('.jr-group-open')).toHaveCount(2);
  await w.locator('.jr-f[data-f=handled]').click();
  await expect(w.locator('.jr-groupbar')).toBeHidden();
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO MEET' }).click();
  await w.locator('.jr-group-open').click();
  expect(await page.evaluate(() => window.__groupCalls[0].scope)).toBe('handled');
});

test('pending opens cannot duplicate requests and errors permit a retry', async ({ page }) => {
  const { w } = await preview(page);
  await page.evaluate(() => { window.__groupDelay = true; window.__groupResult = { ok: false, error: 'Sem conexão com o PC.' }; });
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO PRODUTO' }).click();
  await w.locator('.jr-group-open').click();
  await expect(w.locator('.jr-group-open')).toBeDisabled();
  expect(await page.evaluate(() => window.__groupCalls.length)).toBe(1);
  await page.evaluate(() => window.__finishGroup());
  await expect(w.locator('.jr-group-open')).toBeEnabled();
  await expect(page.locator('#toast')).toContainText('Sem conexão');
});

test('a tag that disappears on refresh removes its opening action', async ({ page }) => {
  const { w } = await preview(page);
  await w.locator('.jr-tag2', { hasText: 'AGUARDANDO PRODUTO' }).click();
  await page.evaluate(async () => {
    window.__jiraData.open.forEach((t) => { t.status = 'AGUARDANDO MEET'; });
    const { onJira } = await import('/panel/widgets/jira.js'); onJira(() => {});
  });
  await expect(w.locator('.jr-groupbar')).toBeHidden();
  await expect(w.locator('.jr-tag2', { hasText: 'AGUARDANDO PRODUTO' })).toHaveCount(0);
});
