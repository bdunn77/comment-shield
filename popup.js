/* Comment Shield - toolbar popup.
 *
 * No "tabs" permission on purpose: requesting it made Chrome disable the whole
 * extension pending approval. Chrome only hands over tab.url with that permission,
 * so instead of inspecting the URL we just message the page and treat silence as
 * "no content script here", which means not a YouTube watch page.
 */
(function () {
  'use strict';

  var statusEl = document.getElementById('status');
  var judgeBtn = document.getElementById('judge');
  var panelBtn = document.getElementById('panel');
  var settingsBtn = document.getElementById('settings');

  function setStatus(text, warn) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (warn ? ' warn' : '');
  }

  function talk(type, cb) {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      var tab = tabs && tabs[0];
      if (!tab || !tab.id) { cb({ ok: false, error: 'No active tab.' }); return; }
      chrome.tabs.sendMessage(tab.id, { type: type }, function (res) {
        if (chrome.runtime.lastError) {
          cb({ ok: false, error: 'no-page-script' });
          return;
        }
        cb(res || { ok: true });
      });
    });
  }

  // Ask the page whether the shield is alive here.
  talk('cs-ping', function (res) {
    if (res.ok) {
      setStatus('Ready. ' + (res.count ? res.count + ' comments on this page.' : 'Scroll to the comments to load them.'));
      return;
    }
    setStatus('Open a YouTube video or Short, then open its comments to get started.', true);
    judgeBtn.disabled = true;
    panelBtn.disabled = true;
  });

  judgeBtn.addEventListener('click', function () {
    setStatus('Judging this page...');
    judgeBtn.disabled = true;
    talk('cs-judge', function (res) {
      judgeBtn.disabled = false;
      if (res.ok) setStatus('Judging. Results appear in the panel.');
      else setStatus('No page script here. Open a YouTube video first.', true);
    });
  });

  panelBtn.addEventListener('click', function () {
    talk('cs-open-panel', function (res) {
      if (res.ok) window.close();
      else setStatus('No page script here. Open a YouTube video first.', true);
    });
  });

  settingsBtn.addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });
})();
