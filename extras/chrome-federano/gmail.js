// Federano extension, on Gmail (mail.google.com): when the unread count in the tab title goes up (a new e-mail, such as
// Jira's "SUP-123 updated"), asks the background to read Jira now, so the tablet hears about it in seconds.
// Reads only the tab title's number: no e-mail is opened or read.
(() => {
  const unread = () => Number((document.title.match(/\((\d+)\)/) || [])[1] || 0);
  let last = unread();
  new MutationObserver(() => {
    const n = unread();
    if (n > last) { try { chrome.runtime.sendMessage({ type: 'federano-jira-now' }); } catch (_) {} }
    last = n;
  }).observe(document.querySelector('title') || document.head, { childList: true, subtree: true, characterData: true });
})();
