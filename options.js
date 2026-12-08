/* Comment Shield — options page. */
(function () {
  'use strict';
  var DEFAULTS = {
    api_base: '',
    model: '',
    api_key: '',
    cloudEnabled: false,
    redactMode: 'redact',
    batch: 15,
    tone: 'warm',
    vocab: '',
  };

  function $(id) { return document.getElementById(id); }

  // Ready-made providers so nobody has to guess a base URL. Selecting one fills the
  // base and a sensible model id; the key is always the user's own.
  var PRESETS = {
    // The Agent Zero gateway. Its /models list is public, so this model id is verified
    // to exist there. It still needs the user's own key, like every other provider.
    agentzero: { base: 'https://llm.agent-zero.ai/v1', model: 'e2ee-deepseek-v4-1-flash-1017-abliterated' },
    openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    openrouter: { base: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
    groq: { base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    deepseek: { base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    together: { base: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
    mistral: { base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
    ollama: { base: 'http://localhost:11434/v1', model: 'llama3.1' },
    // Venice exposes a public OpenAI-compatible /models list; venice-uncensored-1-2
    // is its long-standing text model and is safe to prefill.
    venice: { base: 'https://api.venice.ai/api/v1', model: 'venice-uncensored-1-2' },
    // Mordiem's model catalogue needs an account to read (/models returns 401 without
    // a key), so the base is filled and the model id is left for the user's dashboard.
    mordiem: { base: 'https://api.mordiem.com/api/v1', model: '' },
  };

  var presetEl = $('preset');
  if (presetEl) {
    presetEl.addEventListener('change', function () {
      var p = PRESETS[presetEl.value];
      if (!p) return;
      $('api_base').value = p.base;
      var known = Object.keys(PRESETS).some(function (k) { return PRESETS[k].model && PRESETS[k].model === $('model').value.trim(); });
      // A preset with no published model id leaves whatever the user already typed.
      if (p.model && (!$('model').value.trim() || known)) $('model').value = p.model;
      status('Filled in ' + p.base + (p.model ? ' with model ' + p.model :
        ' — enter the exact model id from your account dashboard') +
        ', then paste your own API key, Save, and Allow this provider.', 'ok');
    });
  }

  function status(message, kind) {
    var el = $('status');
    el.textContent = message;
    el.className = 'status ' + (kind || '');
  }

  function load() {
    chrome.storage.local.get(['cs_settings'], function (got) {
      var cfg = Object.assign({}, DEFAULTS, (got && got.cs_settings) || {});
      $('api_base').value = cfg.api_base || '';
      $('model').value = cfg.model || '';
      $('api_key').value = cfg.api_key || '';
      $('cloudEnabled').checked = cfg.cloudEnabled === true;
      $('batch').value = cfg.batch || 15;
      $('redactMode').value = cfg.redactMode === 'hide' ? 'hide' : 'redact';
      $('tone').value = cfg.tone || 'warm';
      $('vocab').value = cfg.vocab || '';
    });
  }

  function collect() {
    return {
      api_base: $('api_base').value.trim(),
      model: $('model').value.trim(),
      cloudEnabled: $('cloudEnabled').checked,
      api_key: $('api_key').value.trim(),
      batch: Math.max(3, Math.min(20, parseInt($('batch').value, 10) || 15)),
      redactMode: $('redactMode').value === 'hide' ? 'hide' : 'redact',
      tone: $('tone').value || 'warm',
      vocab: $('vocab').value.trim(),
    };
  }

  function provider() {
    var raw = $('api_base').value.trim();
    if (!raw) throw new Error('Choose a provider above, or paste an OpenAI-compatible base URL such as https://api.openai.com/v1.');
    var url = new URL(raw);
    var local = ['localhost', '127.0.0.1'].indexOf(url.hostname) !== -1;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
      throw new Error('Use HTTPS, or a local provider on localhost or 127.0.0.1.');
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error('The base URL cannot include credentials, a query, or a fragment.');
    }
    return url;
  }

  function providerMessage(type) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ type: type, base: $('api_base').value.trim() }, function (res) {
        resolve(res || { ok: false, error: 'No answer from the extension worker.' });
      });
    });
  }

  async function ensureProviderAccess() {
    var url = provider();
    var origin = url.protocol + '//' + url.hostname + '/*';
    var granted = await chrome.permissions.contains({ origins: [origin] });
    if (!granted) throw new Error('Click Allow this provider first.');
    var res = await providerMessage('provider-granted');
    if (!res || !res.ok) throw new Error((res && res.error) || 'Could not enable the provider.');
    return true;
  }

  $('grant').addEventListener('click', async function () {
    try {
      var origin = provider().protocol + '//' + provider().hostname + '/*';
      var granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) throw new Error('Provider access was not granted.');
      var res = await providerMessage('provider-granted');
      status(res.ok ? 'Provider access granted. Save to use it.' : res.error, res.ok ? 'ok' : 'bad');
    } catch (e) { status(e.message, 'bad'); }
  });

  $('save').addEventListener('click', async function () {
    try {
      provider();
      if ($('cloudEnabled').checked && !$('model').value.trim()) {
        throw new Error('Enter the model id your provider expects.');
      }
      var needsPermission = $('cloudEnabled').checked;
      var granted = needsPermission ? await chrome.permissions.contains({ origins: [provider().protocol + '//' + provider().hostname + '/*'] }) : true;
      chrome.storage.local.set({ cs_settings: collect() }, function () {
        if (chrome.runtime.lastError) { status('Could not save settings.', 'bad'); return; }
        status(granted ? 'Saved.' : 'Saved. Click Allow this provider to finish cloud setup.', granted ? 'ok' : 'bad');
      });
    } catch (e) { status(e.message, 'bad'); }
  });

  $('test').addEventListener('click', async function () {
    try {
      status('Testing…');
      provider();
      if (!$('model').value.trim()) throw new Error('Enter the model id your provider expects.');
      await ensureProviderAccess();
      chrome.storage.local.set({ cs_settings: collect() }, function () {
        if (chrome.runtime.lastError) { status('Could not save settings.', 'bad'); return; }
        chrome.runtime.sendMessage({ type: 'test' }, function (res) {
          if (chrome.runtime.lastError) { status(chrome.runtime.lastError.message, 'bad'); return; }
          if (res && res.ok) status('Model answered: ' + (res.reply || 'ok'), 'ok');
          else status((res && res.error) || 'No answer.', 'bad');
        });
      });
    } catch (e) { status(e.message, 'bad'); }
  });


  // Backing up settings matters because an unpacked extension keeps its storage in
  // the browser profile; losing the profile loses the API key.
  $('export').addEventListener('click', function () {
    chrome.storage.local.get(['cs_settings'], function (got) {
      var copy = Object.assign({}, got.cs_settings);
      delete copy.api_key;
      delete copy.cloudEnabled;
      var blob = new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'comment-shield-settings.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      status('Exported without the API key.', 'ok');
    });
  });

  $('import').addEventListener('click', function () { $('importFile').click(); });

  $('importFile').addEventListener('change', function (ev) {
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var cfg = JSON.parse(String(fr.result));
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('Invalid settings');
        var next = collect();
        ['model', 'batch', 'redactMode', 'tone', 'vocab'].forEach(function (key) {
          if (typeof cfg[key] === typeof next[key]) next[key] = cfg[key];
        });
        chrome.storage.local.set({ cs_settings: next }, function () {
          load();
          status('Imported.', 'ok');
        });
      } catch (e) {
        status('That file is not valid settings JSON.', 'bad');
      }
    };
    fr.readAsText(file);
  });

  $('clearHistory').addEventListener('click', function () {
    if (!confirm('Clear local verdicts, drafts and reply history? Settings and your API key will be kept.')) return;
    chrome.runtime.sendMessage({ type: 'clear-history' }, function (res) {
      if (chrome.runtime.lastError || !res?.ok) { status('Could not clear local history.', 'bad'); return; }
      status('Local history cleared. Open YouTube pages may build a new cache.', 'ok');
    });
  });

  load();
})();
