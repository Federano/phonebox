// Federano extension, on Jira pages (*.atlassian.net or jira.polibrasnet.com.br): tells the background which Jira site you use, and puts a
// case opened for the daily meeting ("#federano-daily") into the "MEET DIARIA" tab group. Reads nothing on the page; makes the background's read-only API calls as the page when asked.
(() => {
  const announce = () => {
    try {
      chrome.runtime.sendMessage({ type: 'federano-jira-site', site: location.origin,
        daily: location.hash === '#federano-daily', group: new URLSearchParams(location.hash.slice(1)).get('federano-tag') });
    } catch (_) {}
  };
  announce();
  window.addEventListener('hashchange', announce);
  // a read for the background, made as this page (with its login): only GETs of Jira's REST API on this same site
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m?.type !== 'federano-jira-get' || typeof m.path !== 'string' || !m.path.startsWith('/rest/api/2/')) return false;
    fetch(m.path, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(async (r) => reply(r.ok ? { ok: true, json: await r.json() } : { ok: false, status: r.status }))
      .catch(() => reply({ ok: false, status: 0 }));
    return true;
  });
})();
