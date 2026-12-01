// Federano extension, on Jira Cloud pages (*.atlassian.net): tells the background which Jira site you use, and puts a
// case opened for the daily meeting ("#federano-daily") into the "MEET DIARIA" tab group. Reads nothing on the page.
(() => {
  try {
    chrome.runtime.sendMessage({ type: 'federano-jira-site', site: location.origin, daily: location.hash === '#federano-daily' });
  } catch (_) {}
})();
