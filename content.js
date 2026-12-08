/* Comment Shield — content script for youtube.com.
 *
 * Runs inside the page, so YouTube's own logged-in session is used for replies.
 * That is the whole reason this is an extension: posting a comment through the
 * YouTube API needs OAuth2 with youtube.force-ssl, but clicking Reply and filling
 * YouTube's own editor needs no credentials at all.
 *
 * Rules enforced here:
 *  1. harsh and spam comments are never shown. They are withheld in place (or
 *     removed, per settings) and there is no toggle that reveals them.
 *  2. every comment is judged with its thread context, so banter is not
 *     mistaken for nastiness.
 *  3. the panel is a reading and reply queue, not a wall of text: short noise is
 *     filtered, long comments collapse, and replies are tracked so nothing is
 *     answered twice.
 */
(function () {
  'use strict';

  var BUILD = '1.3.3';
  var VERDICT_KEY = 'cs_verdicts';
  var REPLIED_KEY = 'cs_replied';
  var PENDING_KEY = 'cs_pending';
  var PANEL_ID = 'cs-ext-panel';
  var HIDE_ATTR = 'data-cs-hidden';
  var CLASSIFIED_ATTR = 'data-cs-done';
  var VISIBLE = ['kind', 'neutral', 'critical'];
  var WITHHELD = ['harsh', 'spam'];
  var PANEL_LABELS = ['kind', 'neutral'];
  function supportedPage() { return location.pathname === '/watch' || /^\/shorts\/[^/]+/.test(location.pathname); }
  function videoKey() { return location.pathname + '|' + (new URL(location.href).searchParams.get('v') || ''); }

  // 'redact' keeps the comment's space on the page and blacks out the text, so the
  // layout never shifts (display:none used to yank the page upward). 'hide' removes
  // it entirely. Redact is the default because it is calmer to read.
  var redactMode = 'redact';

  var memory = {};      // commentId -> verdict, mirror of storage
  var replied = {};     // commentId -> ms timestamp when a reply was sent
  var settings = {};    // full cs_settings object
  var stats = { shown: 0, hidden: 0 };
  var panelOpen = false;
  var POS_KEY = 'cs_panel_pos';   // { x, y } of the panel's top-left corner, viewport px
  var panelPos = null;            // null means: use the CSS default corner
  var dragState = null;
  var panelSizeObserver = null;
  var busy = false;
  var judgeStatus = '';
  var queuedJudge = 0;

  // Panel viewing state. Sorting and chip filtering are per-session UI choices and
  // deliberately not persisted: a fresh video should start calm.
  // 'critical' is deliberately absent: those comments must never appear in the panel.
  var ui = { mode: 'list', chips: { kind: true, neutral: true }, sort: 'likes', queueIndex: 0 };

  /* ------------------------------------------------------------ storage -- */

  function loadSettings() {
    return new Promise(function (resolve) {
      chrome.storage.local.get(['cs_settings'], function (got) {
        settings = (got && got.cs_settings) || {};
        if (settings.redactMode === 'hide' || settings.redactMode === 'redact') {
          redactMode = settings.redactMode;
        }
        resolve(settings);
      });
    });
  }

  function loadCache() {
    return new Promise(function (resolve) {
      chrome.storage.local.get([VERDICT_KEY, REPLIED_KEY, PENDING_KEY], function (got) {
        memory = (got && got[VERDICT_KEY]) || {};
        replied = (got && got[REPLIED_KEY]) || {};
        pendingReplies = (got && got[PENDING_KEY]) || {};
        resolve(true);
      });
    });
  }

  function loadPanelPos() {
    return new Promise(function (resolve) {
      chrome.storage.local.get([POS_KEY], function (got) {
        var v = got && got[POS_KEY] && got[POS_KEY].pos;
        if (v && typeof v.x === 'number' && typeof v.y === 'number' && isFinite(v.x) && isFinite(v.y)) {
          panelPos = { x: v.x, y: v.y };
        }
        resolve(true);
      });
    });
  }

  function persistEntry(key, id, value) {
    send({ type: 'save-entry', key: key, id: id, value: value }).catch(function () {
      judgeStatus = 'Could not save a local change. It may be lost on reload.';
      updateStats();
    });
  }

  /* ------------------------------------------------------------- helpers -- */

  function send(message) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage(message, function (res) {
        if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
        if (!res) { reject(new Error('No answer from the extension worker.')); return; }
        if (res.ok === false) { reject(new Error(res.error || 'Request failed')); return; }
        resolve(res);
      });
    });
  }

  function textOf(el) {
    return el ? (el.innerText || el.textContent || '').trim() : '';
  }

  // YouTube ships two comment element shapes depending on rollout: the classic
  // ytd-comment-renderer and the newer ytd-comment-view-model. Support both, or
  // the extension silently does nothing on half the site.
  var RENDERER_SELECTOR = 'ytd-comment-renderer, ytd-comment-view-model';

  function commentIdOf(renderer) {
    var holder = renderer.querySelector('[data-comment-id]');
    if (holder) {
      var raw = holder.getAttribute('data-comment-id') || '';
      if (raw) return raw.replace(/^comment-/, '');
    }
    var link = renderer.querySelector('a[href*="lc="]');
    if (link) {
      var id = new URL(link.href, location.href).searchParams.get('lc');
      if (id) return id;
    }
    // Fallback: hash of author + text keeps the cache stable across reloads.
    var author = textOf(renderer.querySelector('#author-text'));
    var body = textOf(renderer.querySelector('#content-text'));
    if (!body) return '';
    var s = videoKey() + '|' + author + '|' + body;
    var h = 0;
    for (var i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
    return 'h' + Math.abs(h).toString(36);
  }

  function threadOf(thread) {
    var root = thread.querySelector('#comment-container #content-text');
    return textOf(root).slice(0, 300);
  }

  // Who am I? Not the video owner - using that flagged the CHANNEL's comments as mine
  // and left my own replies listed as comments to answer. The display name in the
  // comment box ('Short King Shorts') also never equals the comment handle
  // ('@ShortKingShortsReal'), so name matching alone is unreliable too. The avatar
  // image is the same account-wide, so match on its source plus the alt text.
  function normThumb(src) { return String(src || '').split('=')[0]; }

  function myIdentity() {
    // Only cache a REAL identity. The comment box often has not rendered at
    // document_idle, and caching that empty result made `mine` false forever.
    var img = document.querySelector('ytd-comment-simplebox-renderer #author-thumbnail img') ||
              document.querySelector('#avatar-btn img');
    var alt = img && img.getAttribute('alt');
    var ident = {
      thumb: normThumb(img && img.src),
      name: (alt && alt !== 'Avatar image') ? String(alt).trim().toLowerCase() : '',
    };
    return ident;
  }

  var pendingReplies = Object.create(null);
  var submitAttempt = null;

  function itemsFromPage() {
    var out = [];
    var seen = Object.create(null);
    var me = myIdentity();
    var threads = document.querySelectorAll('ytd-comment-thread-renderer');
    if (!threads.length) return itemsFromPanel();
    for (var t = 0; t < threads.length; t++) {
      var thread = threads[t];
      var context = threadOf(thread);
      var renderers = thread.querySelectorAll(RENDERER_SELECTOR);
      var rootNode = renderers[0] || null;
      var rootId = rootNode ? commentIdOf(rootNode) : '';
      for (var r = 0; r < renderers.length; r++) {
        var node = renderers[r];
        var bodyEl = node.querySelector('#content-text');
        if (!bodyEl) continue;
        var id = commentIdOf(node);
        if (!id) continue;
        // YouTube nests ytd-comment-view-model inside ytd-comment-renderer, so the
        // selector matched the SAME comment twice. Every count was inflated and each
        // reply appeared as two identical cards.
        if (seen[id]) continue;
        seen[id] = true;
        var inReplies = !!node.closest('#replies');
        var author = textOf(node.querySelector('#author-text'));
        var timg = node.querySelector('#author-thumbnail img');
        var tthumb = timg ? normThumb(timg.src) : '';
        var talt = (timg && timg.getAttribute('alt')) ? String(timg.getAttribute('alt')).trim().toLowerCase() : '';
        var isMine = (!!me.thumb && !!tthumb && tthumb === me.thumb) ||
                     (!!me.name && !!talt && talt === me.name);
        out.push({
          id: id,
          node: node,
          text: textOf(bodyEl),
          author: author,
          likes: textOf(node.querySelector('#vote-count-middle')),
          liked: likedState(node),
          heartable: !!heartButtonIn(node),
          hearted: heartedState(node),
          thread: inReplies ? context : '',
          isRoot: !inReplies,
          rootId: rootId,
          mine: isMine,
        });
      }
    }
    return out;
  }

  // Shorts render each comment directly inside the engagement panel, with no
  // ytd-comment-thread-renderer wrapper, so the watch-page walk above finds nothing
  // and every counter reads zero. Treat the outermost renderer as the root here.
  function itemsFromPanel() {
    var out = [];
    var seen = Object.create(null);
    var me = myIdentity();
    var nodes = document.querySelectorAll(RENDERER_SELECTOR);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var bodyEl = node.querySelector('#content-text');
      if (!bodyEl) continue;
      var id = commentIdOf(node);
      if (!id || seen[id]) continue;
      seen[id] = true;
      var author = textOf(node.querySelector('#author-text'));
      var timg = node.querySelector('#author-thumbnail img');
      var tthumb = timg ? normThumb(timg.src) : '';
      var talt = (timg && timg.getAttribute('alt')) ? String(timg.getAttribute('alt')).trim().toLowerCase() : '';
      var parentRenderer = node.parentElement && node.parentElement.closest(RENDERER_SELECTOR);
      var rootNode = parentRenderer || node;
      out.push({
        id: id,
        node: node,
        text: textOf(bodyEl),
        author: author,
        likes: textOf(node.querySelector('#vote-count-middle')),
        liked: likedState(node),
        heartable: !!heartButtonIn(node),
        hearted: heartedState(node),
        thread: parentRenderer ? textOf(rootNode.querySelector('#content-text')).slice(0, 300) : '',
        isRoot: !parentRenderer,
        rootId: commentIdOf(rootNode) || id,
        mine: (!!me.thumb && !!tthumb && tthumb === me.thumb) || (!!me.name && !!talt && talt === me.name),
      });
    }
    return out;
  }

  function likeCount(item) {
    return parseInt((item.likes || '0').replace(/[^0-9]/g, ''), 10) || 0;
  }

  // One word, an emoji, or a bare 'Um' adds nothing to a reading list, but it is
  // still a real comment on the page and still worth a like count. Filter it from
  // the list only.
  var NOISE_WORDS = ['um', 'uh', 'ok', 'okay', 'nice', 'wow', 'yes', 'no', 'lol', 'first', 'hi', 'hey'];
  function isNoise(item) {
    var t = (item.text || '').trim();
    if (!t) return true;
    var stripped = t.replace(/[\s!?.~,;:'"()\-\u2014\u2026]/g, '');
    if (!stripped) return true;
    if (stripped.length <= 12 && !/\s/.test(t.replace(/^\s+|\s+$/g, ''))) {
      // A single short token, e.g. 'Um', '🔥', 'wow'. Allow it only if it is a
      // multi-word-free sentence with real content length.
      if (NOISE_WORDS.indexOf(stripped.toLowerCase()) !== -1) return true;
      if (stripped.length <= 4) return true;
    }
    // Repeated words such as 'lovely, lovely, lovely!!!!' carry one idea.
    var words = t.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean);
    if (words.length) {
      // 'lol nice wow' is three different words that together say nothing, so a
      // comment made entirely of filler words is noise regardless of length.
      var allFiller = true;
      for (var f = 0; f < words.length; f++) {
        if (NOISE_WORDS.indexOf(words[f]) === -1) { allFiller = false; break; }
      }
      if (allFiller) return true;
    }
    if (words.length >= 3) {
      var uniq = {};
      for (var i = 0; i < words.length; i++) { uniq[words[i]] = 1; }
      var distinct = Object.keys(uniq).length;
      // 'lovely, lovely, lovely!!!!' is one idea, not three. Pure repetition is
      // always noise; heavy repetition is noise once the comment is long enough
      // that a real sentence would have shown more variety.
      if (distinct === 1) return true;
      if (words.length >= 6 && distinct <= Math.floor(words.length / 3)) return true;
    }
    return false;
  }

  /* --------------------------------------------------------- hide / show -- */

  function applyVerdict(item, verdict) {
    var node = item.node;
    var thread = node.closest('ytd-comment-thread-renderer');
    node.setAttribute(CLASSIFIED_ATTR, verdict.label);

    if (WITHHELD.indexOf(verdict.label) !== -1) {
      node.setAttribute(HIDE_ATTR, verdict.label);
      node.setAttribute('data-cs-label', verdict.label + ' comment hidden');
      var target = (item.isRoot && thread) ? thread : node;
      if (item.isRoot && thread) {
        thread.setAttribute(HIDE_ATTR, verdict.label);
        thread.setAttribute('data-cs-label', verdict.label + ' comment hidden');
      }
      node.style.display = '';
      if (thread) thread.style.display = '';
      target.classList.add('cs-ext-withheld');
      target.classList.toggle('cs-ext-removed', redactMode === 'hide');
    } else {
      node.removeAttribute(HIDE_ATTR);
      node.removeAttribute('data-cs-label');
      node.style.display = '';
      node.classList.remove('cs-ext-withheld', 'cs-ext-removed');
      if (item.isRoot && thread) {
        thread.removeAttribute(HIDE_ATTR);
        thread.removeAttribute('data-cs-label');
        thread.style.display = '';
        thread.classList.remove('cs-ext-withheld', 'cs-ext-removed');
      }
    }
  }

  // A comment can carry a verdict attribute without this tab having it in memory:
  // the verdict was written by an earlier pass and memory was reloaded since. That
  // made the panel say '20 waiting' and 'nothing judged' at the same time. Reading
  // the attribute back fills the gap so every counter sees the same truth.
  function hydrateFromPage() {
    var nodes = document.querySelectorAll(':is(' + RENDERER_SELECTOR + ')[' + CLASSIFIED_ATTR + ']');
    for (var i = 0; i < nodes.length; i++) {
      var id = commentIdOf(nodes[i]);
      if (!id || memory[id]) continue;
      var label = nodes[i].getAttribute(CLASSIFIED_ATTR);
      if (VISIBLE.indexOf(label) === -1 && WITHHELD.indexOf(label) === -1) continue;
      memory[id] = { label: label, toxicity: 0, reason: '' };
    }
  }

  function confirmReply(id) {
    if (!id) return false;
    var changed = !replied[id] || !!pendingReplies[id];
    if (submitAttempt && submitAttempt.id === id) submitAttempt = null;
    if (!changed) return false;
    if (!replied[id]) replied[id] = Date.now();
    delete pendingReplies[id];
    persistEntry(REPLIED_KEY, id, replied[id]);
    persistEntry(PENDING_KEY, id, null);
    return true;
  }

  function syncRepliedFromPage(items) {
    var changed = false;
    items.forEach(function (it) {
      if (!it.mine || it.isRoot || !it.rootId || it.rootId === it.id) return;
      if (submitAttempt && submitAttempt.video === videoKey() && Date.now() - submitAttempt.at < 20000 &&
          submitAttempt.rootId === it.rootId && !submitAttempt.existing.has(it.id) &&
          normalizeReply(it.text) === submitAttempt.text) {
        changed = confirmReply(submitAttempt.id) || changed;
      } else if (!pendingReplies[it.rootId]) {
        changed = confirmReply(it.rootId) || changed;
      }
    });
    return changed;
  }

  function recount() {
    hydrateFromPage();
    var items = itemsFromPage();
    syncRepliedFromPage(items);
    stats.shown = items.filter(panelEligible).length;
    stats.hidden = items.filter(function (it) {
      var v = memory[it.id];
      return v && WITHHELD.indexOf(v.label) !== -1;
    }).length;
    renderBadge();
    if (panelOpen) {
      updateStats();
      updateDigest();
      updateTrend();
      renderPanel();
    }
  }

  /* -------------------------------------------------------------- badge -- */

  // Shorts render comments inside ytd-engagement-panel-section-list-renderer and give
  // ytd-comments no #header, so the old watch-page selector found nothing and no badge
  // was ever created there. Mount into whatever container the layout actually offers.
  function badgeMount() {
    var header = document.querySelector('#comments #header, ytd-comments #header');
    if (header) return { el: header, prepend: false };
    var panel = document.querySelector(
      'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"] ytd-comments');
    if (panel) return { el: panel, prepend: true };
    var anyComments = document.querySelector('ytd-comments#comments') ||
      document.querySelector('ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]') ||
      document.querySelector('ytd-comments');
    if (anyComments) return { el: anyComments, prepend: true };
    var headerRenderer = document.querySelector('ytd-comments-header-renderer');
    if (headerRenderer) return { el: headerRenderer, prepend: false };
    return null;
  }

  function ensureBadge() {
    var mount = badgeMount();
    if (!mount) return null;
    var host = mount.el;
    var badge = document.querySelector('.cs-ext-badge');
    if (badge && badge.isConnected && badge.parentElement === host) return badge;
    if (!badge) {
      badge = document.createElement('div');
      badge.className = 'cs-ext-badge';
      badge.innerHTML = '<span class="cs-ext-dot"></span>' +
        '<span class="cs-ext-badge-text">Comment Shield</span>' +
        '<button class="cs-ext-open" type="button">Open panel</button>';
      badge.querySelector('.cs-ext-open').addEventListener('click', togglePanel);
    }
    if (mount.prepend) host.prepend(badge);
    else host.appendChild(badge);
    return badge;
  }

  function renderBadge() {
    var badge = ensureBadge();
    if (!badge) return;
    var label = badge.querySelector('.cs-ext-badge-text');
    if (!label) return;
    var action = badge.querySelector('.cs-ext-open');
    if (action) {
      var reopen = !!document.getElementById(PANEL_ID);
      action.textContent = reopen ? 'Close panel' : 'Open panel';
    }
    var bits = [];
    if (stats.shown) bits.push(stats.shown + ' readable');
    if (stats.hidden) bits.push(stats.hidden + ' withheld');
    label.textContent = bits.length ? 'Comment Shield · ' + bits.join(' · ') : 'Comment Shield';
  }

  /* --------------------------------------------------------------- judge -- */

  function visibleCommentCount(mode) {
    var all = itemsFromPage().filter(function (it) {
      var v = memory[it.id];
      if (!v) return false;
      if (WITHHELD.indexOf(v.label) !== -1) return false;
      if (isNoise(it)) return false;
      if (mode === 'queue') return !replied[it.id];
      return true;
    });
    return all.length;
  }

  async function judgeAll(force, manual) {
    if (!supportedPage()) return;
    if (busy) {
      if (manual) { queuedJudge = Math.max(queuedJudge, force ? 2 : 1); judgeStatus = 'Judging… ' + (queuedJudge === 2 ? 'Re-judge' : 'Judge') + ' queued'; updateStats(); }
      return;
    }
    var video = videoKey();
    var done = 0, keywords = 0, issue = '';
    var previousStatus = judgeStatus;
    busy = true;
    judgeStatus = 'reading…';
    updateStats();
    renderPanel();
    try {
      var items = itemsFromPage();
      var pending = [];
      items.forEach(function (it) {
        var cached = Object.hasOwn(memory, it.id) ? memory[it.id] : null;
        if (cached && !force) {
          applyVerdict(it, cached);
        } else {
          pending.push(it);
        }
      });
      recount();
      if (!pending.length) {
        judgeStatus = !manual ? previousStatus : items.length
          ? 'all ' + items.length + ' already judged - press Re-judge to redo'
          : 'no comments loaded yet';
        renderPanel();
        updateStats();
        return;
      }
      judgeStatus = 'reading ' + pending.length + '…';
      updateStats();

      var BATCH = 20;
      for (var i = 0; i < pending.length; i += BATCH) {
        var slice = pending.slice(i, i + BATCH);
        var res = await send({
          type: 'classify',
          items: slice.map(function (it) { return { text: it.text, thread: it.thread }; }),
        });
        if (video !== videoKey()) return;
        var results = res.results || [];
        if (results.length !== slice.length) throw new Error('The extension returned an incomplete batch.');
        done += results.length;
        keywords += results.filter(function (v) { return v.source === 'keywords'; }).length;
        issue = issue || res.issue || '';
        judgeStatus = 'Judged ' + done + ' of ' + pending.length + '…';
        slice.forEach(function (it, idx) {
          var v = results[idx] || { label: 'neutral', toxicity: 15, reason: '' };
          memory[it.id] = v;
          if (it.node.isConnected && commentIdOf(it.node) === it.id) applyVerdict(it, v);
        });
        send({ type: 'save-entries', key: VERDICT_KEY, entries: slice.map(function (it) { return [it.id, memory[it.id]]; }) })
          .catch(function () { judgeStatus = 'Verdicts could not be saved.'; updateStats(); });
        recount();
        renderPanel();
      }
      judgeStatus = (force ? 'Re-judged ' : 'Judged ') + done + ' · ' + (done - keywords) + ' AI' +
        (keywords ? ', ' + keywords + ' keyword fallback' : '') + (issue ? ' · ' + issue : '');
    } catch (e) {
      judgeStatus = 'Judging stopped after ' + done + ': ' + String(e.message || e).slice(0, 160);
    } finally {
      busy = false;
      recount();
      var next = queuedJudge;
      queuedJudge = 0;
      if (next) judgeAll(next === 2, true);
    }
  }

  /* --------------------------------------------------------------- panel -- */

  function panelEligible(it) {
    var v = memory[it.id];
    return !!v && PANEL_LABELS.indexOf(v.label) !== -1 && !it.mine &&
      !it.node.closest('.cs-ext-withheld');
  }

  function cardAllowed(it) {
    return panelEligible(it) && ui.chips[memory[it.id].label] &&
      (ui.mode !== 'queue' || !replied[it.id]);
  }

  function goodComments() {
    if (ui.mode === 'mine') {
      // Everything the viewer wrote on this video, in page order. A verdict is NOT
      // required here: your own words are worth re-reading before anyone judged them.
      return itemsFromPage().filter(function (it) { return it.mine; });
    }
    var list = itemsFromPage().filter(cardAllowed);
    if (ui.mode === 'queue') {
      // The queue is optimistic: a person who took the time to write something
      // warm reads before someone who just typed 'nice'.
      list = list.filter(function (it) { return !isNoise(it); });
    }
    var sort = ui.sort;
    list.sort(function (a, b) {
      if (sort === 'newest') {
        return 0; // page order is newest-first as rendered
      }
      if (sort === 'replies') {
        var ra = a.isRoot ? 1 : 0;
        var rb = b.isRoot ? 1 : 0;
        if (ra !== rb) return rb - ra;
        return likeCount(b) - likeCount(a);
      }
      if (sort === 'least') {
        return likeCount(a) - likeCount(b);
      }
      if (sort === 'unanswered') {
        var ua = replied[a.id] ? 1 : 0;
        var ub = replied[b.id] ? 1 : 0;
        if (ua !== ub) return ua - ub;
        return likeCount(b) - likeCount(a);
      }
      return likeCount(b) - likeCount(a);
    });
    return list;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // innerHTML replaces every child of the list, which resets its scrollTop to 0.
  // YouTube loads comments lazily, so a judge pass fires while the user is reading
  // and the panel snapped back to the top each time. Two defences: skip redraws
  // that would produce the same cards, and keep the scroll offset across redraws.
  var gridSig = '';
  function writeGrid(grid, sig, html) {
    if (sig === gridSig && grid.childElementCount) return;
    gridSig = sig;
    var keep = grid.scrollTop;
    grid.innerHTML = html;
    if (keep) grid.scrollTop = keep;
  }

  function timeAgo(ms) {
    if (!ms) return '';
    var d = Math.max(0, Date.now() - ms);
    var m = Math.floor(d / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  function cardHtml(it, i) {
    var v = memory[it.id] || null;
    var long = (it.text || '').length > 220;
    var when = replied[it.id]
      ? '<span class="cs-ext-sent">Replied ' + esc(timeAgo(replied[it.id])) + '</span>'
      : (pendingReplies[it.id] ? '<span class="cs-ext-sent">Drafted — waiting for you to post</span>' : '');
    // The judge fills in a reason for every comment, which means most cards get a
    // filler word like 'unremarkable'. That reads as noise and makes the whole
    // field look broken, so only genuinely informative reasons are shown.
    var GENERIC_REASONS = ['unremarkable', 'none', 'n/a', 'na', 'nothing', 'neutral', 'no reason', 'ordinary', 'generic'];
    var reasonText = String((v && v.reason) || '').trim();
    var reason = (reasonText && GENERIC_REASONS.indexOf(reasonText.toLowerCase()) === -1)
      ? '<div class="cs-ext-reason">' + esc(reasonText) + '</div>'
      : '';
    var body = '<div class="cs-ext-text' + (long ? ' cs-ext-clamp' : '') + '" data-index="' + i + '">' + esc(it.text) + '</div>';
    if (long) body += '<button class="cs-ext-more" data-more="' + i + '" type="button">Read more</button>';
    return '<article class="cs-ext-card' + (replied[it.id] ? ' cs-ext-answered' : '') + '" data-index="' + i + '" data-cid="' + esc(it.id) + '">' +
      '<div class="cs-ext-top"><span class="cs-ext-author">' + esc(it.author || 'viewer') + '</span>' +
      '<span class="cs-ext-likes">' + esc(it.likes || '0') + '</span>' +
      (v ? '<span class="cs-ext-tag ' + esc(v.label) + '">' + esc(v.label) + '</span>' : '') + when + '</div>' +
      body + (it.mine && !it.isRoot && it.thread
        ? '<div class="cs-ext-thread">Replying to: ' + esc(String(it.thread).slice(0, 160)) + '</div>' : '') + reason +
      '<div class="cs-ext-actions">' +
      (it.mine ? '' : '<button class="cs-ext-inline" data-inline="' + esc(it.id) + '" type="button" title="' +
        (pendingReplies[it.id]
          ? 'Generate a different reply and replace the draft in the box'
          : 'Put the draft in the box so you can edit it, then press Reply yourself') +
        '">' + (pendingReplies[it.id] ? 'Redraft' : 'Draft only') + '</button>') +
      (it.mine || replied[it.id] ? '' : '<button class="cs-ext-mark" data-mark="' + esc(it.id) + '" type="button" title="I already posted my reply to this comment">Mark replied</button>') +
      '<button class="cs-ext-like' + (it.liked === true ? ' cs-ext-liked' : '') + '" data-like="' + esc(it.id) + '"' +
        (it.liked === true ? ' title="Unlike this comment"' : ' title="Like this comment on YouTube"') +
        ' type="button" aria-pressed="' + (it.liked === true) + '">' + (it.liked === true ? '👍 Liked' : '👍 Like') + '</button>' +
      (it.heartable ? '<button class="cs-ext-heart' + (it.hearted === true ? ' cs-ext-hearted' : '') + '" data-heart="' + esc(it.id) + '"' +
        (it.hearted === true ? ' title="Remove the heart from this comment"' : ' title="Heart this comment (creator only)"') +
        ' type="button" aria-pressed="' + (it.hearted === true) + '">' + (it.hearted === true ? '❤ Hearted' : '❤ Heart') + '</button>' : '') +
      '<button class="cs-ext-jump" data-jump="'  + esc(it.id) + '" type="button">Find on page</button>' +
      '<span class="cs-ext-status"></span></div></article>';
  }

  function renderPanel() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel || !panelOpen) return;
    var grid = panel.querySelector('.cs-ext-list');
    if (!grid) return;

    var good = goodComments();
    if (busy && !good.length && !grid.querySelector('.cs-ext-card')) {
      writeGrid(grid, 'busy', '<div class="cs-ext-empty"><span class="cs-ext-spin"></span>Reading the comments…</div>');
      return;
    }
    if (!good.length) {
      var items = itemsFromPage();
      var msg = !items.length ? 'No comments loaded. Scroll to the comments first.' :
        ui.mode === 'mine' ? 'You have not commented on this video yet.' :
        !items.some(function (it) { return !!memory[it.id]; }) ? 'Comments are loaded. Press Judge.' :
        !items.some(panelEligible) ? 'No kind or neutral comments are available in the panel.' :
        ui.mode === 'queue' ? 'No matching comments waiting for a reply.' : 'No comments match your selected filters.';
      writeGrid(grid, msg, '<div class="cs-ext-empty">' + msg + '</div>');
      return;
    }
    // Compare rendered content, not only IDs: re-judging can change labels and reasons.
    var html = good.map(cardHtml).join('');
    writeGrid(grid, html, html);
  }

  /* ----------------------------------------------------------- dragging -- */
  // The panel is position:fixed, so the browser's viewport is the only box it can
  // be clamped to. Keep an 8px gutter so the edge is always reachable again.
  var EDGE = 8;

  function clampPos(x, y, panel) {
    var w = panel.offsetWidth || 372;
    var h = panel.offsetHeight || 320;
    var maxX = Math.max(EDGE, window.innerWidth - w - EDGE);
    var maxY = Math.max(EDGE, window.innerHeight - h - EDGE);
    return {
      x: Math.min(Math.max(EDGE, Math.round(x)), maxX),
      y: Math.min(Math.max(EDGE, Math.round(y)), maxY)
    };
  }

  function applyPanelPos(panel) {
    if (!panelPos) return;
    var c = clampPos(panelPos.x, panelPos.y, panel);
    panelPos = c;
    // panel.css pins top/right with !important, so these must be important too.
    panel.style.setProperty('left', c.x + 'px', 'important');
    panel.style.setProperty('top', c.y + 'px', 'important');
    panel.style.setProperty('right', 'auto', 'important');
  }

  function clearPanelPos(panel) {
    panelPos = null;
    panel.style.removeProperty('left');
    panel.style.removeProperty('top');
    panel.style.removeProperty('right');
  }

  function onPanelPointerDown(e) {
    if (dragState) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button, a, select, input, textarea, [contenteditable="true"]')) return;
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var rect = panel.getBoundingClientRect();
    dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: false };
    e.target.classList.add('cs-ext-dragging');
    if (e.preventDefault) e.preventDefault();
    document.addEventListener('pointermove', onPanelPointerMove, true);
    document.addEventListener('pointerup', onPanelPointerUp, true);
    document.addEventListener('pointercancel', onPanelPointerUp, true);
  }

  function onPanelPointerMove(e) {
    if (!dragState) return;
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var c = clampPos(e.clientX - dragState.dx, e.clientY - dragState.dy, panel);
    dragState.moved = true;
    panelPos = c;
    panel.style.setProperty('left', c.x + 'px', 'important');
    panel.style.setProperty('top', c.y + 'px', 'important');
    panel.style.setProperty('right', 'auto', 'important');
    if (e.preventDefault) e.preventDefault();
  }

  function onPanelPointerUp() {
    document.removeEventListener('pointermove', onPanelPointerMove, true);
    document.removeEventListener('pointerup', onPanelPointerUp, true);
    document.removeEventListener('pointercancel', onPanelPointerUp, true);
    var dragged = dragState;
    dragState = null;
    var head = document.querySelector('#cs-ext-panel .cs-ext-head');
    if (head) head.classList.remove('cs-ext-dragging');
    // Persist only real moves, so a plain click on the header costs no write.
    if (dragged && dragged.moved && panelPos) {
      persistEntry(POS_KEY, 'pos', { x: panelPos.x, y: panelPos.y });
    }
  }

  function onHeadDblClick() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    clearPanelPos(panel);
    persistEntry(POS_KEY, 'pos', null);
  }

  // The panel's height changes as cards, digest and status lines appear, which can
  // push a clamped panel past the bottom edge. Re-clamp on every size change.
  function watchPanelSize(panel) {
    if (panelSizeObserver || typeof ResizeObserver === 'undefined' || !panel) return;
    panelSizeObserver = new ResizeObserver(function () {
      var el = document.getElementById(PANEL_ID);
      if (el && panelPos) applyPanelPos(el);
    });
    panelSizeObserver.observe(panel);
  }

  function unwatchPanelSize() {
    if (!panelSizeObserver) return;
    panelSizeObserver.disconnect();
    panelSizeObserver = null;
  }

  window.addEventListener('resize', function () {
    var panel = document.getElementById(PANEL_ID);
    if (panel && panelPos) applyPanelPos(panel);
  });

  function togglePanel() {
    var existing = document.getElementById(PANEL_ID);
    if (existing) {
      existing.remove();
      unwatchPanelSize();
      document.removeEventListener('keydown', onKeydown);
      panelOpen = false;
      renderBadge();
      return;
    }
    panelOpen = true;
    gridSig = '';
    var panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Comment Shield');
    panel.innerHTML = '<div class="cs-ext-head">' +
      '<div class="cs-ext-logo">🛡</div>' +
      '<div class="cs-ext-titles" title="Drag the header to move this panel. Double-click the header to reset its position."><h3>Comment Shield</h3>' +
      '<p>Readable comments · drag header to move</p></div>' +
      '<div class="cs-ext-spacer"></div>' +
      '<button class="cs-ext-btn" data-act="judge" type="button">Judge</button>' +
      '<button class="cs-ext-btn" data-act="rejudge" type="button" title="Judge again, ignoring the cache">Re-judge</button>' +
      '<button class="cs-ext-btn" data-act="themes" type="button" title="Summarise what the good comments are about">Themes</button>' +
      '<button class="cs-ext-btn cs-ext-close" data-act="close" type="button" title="Close panel" aria-label="Close panel">✕ Close</button></div>' +
      '<div class="cs-ext-digest"></div>' +
      '<div class="cs-ext-stats" role="status"></div>' +
      '<div class="cs-ext-bar">' +
      '<button class="cs-ext-mode" data-mode="list" type="button">All</button>' +
      '<button class="cs-ext-mode" data-mode="queue" type="button">Reply queue</button>' +
      '<button class="cs-ext-mode" data-mode="mine" type="button" title="Every comment and reply you wrote on this video">My replies</button>' +
      '<span class="cs-ext-spacer"></span>' +
      '<select class="cs-ext-sort" aria-label="Sort comments"><option value="likes">Most liked</option><option value="least">Least liked</option><option value="unanswered">Unanswered</option><option value="replies">Threaded</option><option value="newest">Page order</option></select>' +
      '</div>' +
      '<div class="cs-ext-chips"></div>' +
      '<div class="cs-ext-trend"></div>' +
      '<div class="cs-ext-list"></div>';
    panel.setAttribute('data-cs-build', BUILD);
    document.body.appendChild(panel);
    applyPanelPos(panel);
    watchPanelSize(panel);
    var headEl = panel.querySelector('.cs-ext-head');
    if (headEl) {
      headEl.addEventListener('pointerdown', onPanelPointerDown);
      headEl.addEventListener('dblclick', onHeadDblClick);
    }

    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('change', onPanelChange);
    document.addEventListener('keydown', onKeydown);
    renderChrome();
    updateStats();
    updateDigest();
    updateTrend();
    renderPanel();
    renderBadge();
  }

  function renderChrome() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    panel.querySelectorAll('.cs-ext-mode').forEach(function (b) {
      b.classList.toggle('cs-ext-on', b.getAttribute('data-mode') === ui.mode);
    });
    // 'My replies' is a review view: the kind/neutral chips and the sort order
    // describe comments to answer, not your own words.
    panel.classList.toggle('cs-ext-mineview', ui.mode === 'mine');
    var sortEl = panel.querySelector('.cs-ext-sort');
    if (sortEl) sortEl.value = ui.sort;
    var chips = panel.querySelector('.cs-ext-chips');
    if (chips) {
      var labels = PANEL_LABELS;
      chips.innerHTML = labels.map(function (l) {
        return '<button class="cs-ext-chip ' + l + (ui.chips[l] ? ' cs-ext-on' : '') + '" aria-pressed="' + !!ui.chips[l] + '" data-chip="' + l + '" type="button">' + l + '</button>';
      }).join('');
    }
  }

  function updateStats() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var el = panel.querySelector('.cs-ext-stats');
    if (!el) return;
    var bits = [];
    if (stats.shown) bits.push(stats.shown + ' readable');
    if (stats.hidden) bits.push(stats.hidden + ' withheld');
    if (judgeStatus) bits.push(judgeStatus);
    var text = bits.length ? bits.join(' · ') : 'Nothing judged yet';
    if (el.textContent !== text) el.textContent = text;
  }

  function updateDigest() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var el = panel.querySelector('.cs-ext-digest');
    if (!el) return;
    if (ui.mode === 'mine') {
      var own = itemsFromPage().filter(function (it) { return it.mine; });
      var ownText = own.length ? '<strong>' + own.length + '</strong> comment' +
        (own.length === 1 ? '' : 's') + ' by you on this video' : '';
      if (el.innerHTML !== ownText) el.innerHTML = ownText;
      return;
    }
    // Count only from memory, the same source the list renders from. Counting from
    // page attributes instead let the digest claim '20 waiting' while the list said
    // 'nothing judged' — three panels disagreeing at once.
    var all = itemsFromPage().filter(function (it) {
      return panelEligible(it) && !isNoise(it) && ui.chips[memory[it.id].label];
    });
    var waiting = all.filter(function (it) { return !replied[it.id]; }).length;
    var done = all.length - waiting;
    if (!all.length) { el.textContent = ''; return; }
    el.innerHTML = '<strong>' + waiting + '</strong> good comment' + (waiting === 1 ? '' : 's') +
      ' waiting' + (done ? ' · <span class="cs-ext-muted">' + done + ' replied</span>' : '');
  }

  function updateTrend() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var el = panel.querySelector('.cs-ext-trend');
    if (!el) return;
    var items = itemsFromPage();
    var all = items.filter(function (it) { return !!memory[it.id]; });
    if (!items.length || all.length < 10) { el.textContent = ''; return; }
    var warm = all.filter(function (it) {
      var l = memory[it.id].label;
      return l === 'kind';
    }).length;
    var pct = Math.round((warm / all.length) * 100);
    el.innerHTML = '<span class="cs-ext-muted">' + all.length + ' judged · ' + pct + '% warm</span>';
  }

  function normalizeReply(text) { return String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim(); }

  var TOAST_SELECTOR = 'tp-yt-paper-toast, yt-notification-text, [role="alert"], [role="status"]';
  function visiblePostToasts() {
    return Array.from(document.querySelectorAll(TOAST_SELECTOR)).filter(function (node) {
      if (node.closest('#' + PANEL_ID + ', ytd-comment-thread-renderer')) return false;
      var text = textOf(node).replace(/\s+/g, ' ');
      return node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
        !node.closest('[aria-hidden="true"], [hidden]') &&
        /^(?:(?:your )?reply (?:was )?(?:posted|published|added)|(?:your )?comment (?:was )?posted)[.!]?$/i.test(text);
    });
  }

  function watchManualReply(event) {
    if (!event.isTrusted) return;
    var elements = event.composedPath().filter(function (node) { return node instanceof Element; });
    var button = elements.find(function (node) { return node.matches('button, [role=button]'); });
    var box = elements.find(function (node) { return node.matches('ytd-commentbox'); });
    if (!button || !box || button.disabled || button.getAttribute('aria-disabled') === 'true' ||
        !elements.slice(0, elements.indexOf(box)).some(function (node) { return node.matches('#submit-button, #submit-button-renderer'); })) return;
    var owner = elements.find(function (node) { return node.matches(RENDERER_SELECTOR); });
    var id = owner && commentIdOf(owner);
    var editor = owner && editorIn(owner);
    var text = editor && normalizeReply(textOf(editor));
    if (!id || !text) return; // Top-level comment composer is never a reply.
    var items = itemsFromPage();
    var item = items.find(function (it) { return it.id === id; });
    if (!item) return;
    submitAttempt = { id: id, rootId: item.rootId, text: text, at: Date.now(), video: videoKey(),
      existing: new Set(items.map(function (it) { return it.id; })), toasts: new Set(visiblePostToasts()) };
  }

  function checkManualReply() {
    if (!submitAttempt) return;
    if (submitAttempt.video !== videoKey() || Date.now() - submitAttempt.at > 20000) { submitAttempt = null; return; }
    var toasts = visiblePostToasts();
    for (var i = 0; i < toasts.length; i++) {
      if (!submitAttempt.toasts.has(toasts[i])) { confirmReply(submitAttempt.id); recount(); return; }
    }
    // Let a reused notification qualify once the old success message has disappeared.
    submitAttempt.toasts.forEach(function (node) {
      if (toasts.indexOf(node) === -1) submitAttempt.toasts.delete(node);
    });
    if (syncRepliedFromPage(itemsFromPage())) recount();
  }

  function onPanelChange(e) {
    if (e.target && e.target.classList && e.target.classList.contains('cs-ext-sort')) {
      ui.sort = e.target.value;
      renderPanel();
    }
  }

  function onKeydown(e) {
    if (!document.getElementById(PANEL_ID)) return;
    var tag = (e.target && e.target.tagName) || '';
    if (e.altKey || e.ctrlKey || e.metaKey || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (e.key === 'Escape') { togglePanel(); return; }
    var grid = document.querySelector('#cs-ext-panel .cs-ext-list');
    if (!grid) return;
    var cards = grid.querySelectorAll('.cs-ext-card');
    if (!cards.length) return;
    var active = grid.querySelector('.cs-ext-card.cs-ext-active');
    var idx = active ? parseInt(active.getAttribute('data-index'), 10) : -1;
    if (e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      idx = Math.min(cards.length - 1, idx + 1);
    } else if (e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      idx = Math.max(0, idx - 1);
    } else if (e.key === 'r' || e.key === 'R') {
      if (active) { e.preventDefault(); var b = active.querySelector('.cs-ext-inline'); if (b) b.click(); }
      return;
    } else {
      return;
    }
    cards.forEach(function (c) { c.classList.remove('cs-ext-active'); });
    var next = cards[idx];
    if (next) {
      next.classList.add('cs-ext-active');
      next.scrollIntoView({ block: 'nearest' });
    }
  }

  async function onPanelClick(e) {
    if (!supportedPage()) return;
    var btn = e.target.closest && e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-act')) {
      var act = btn.getAttribute('data-act');
      if (act === 'close') { togglePanel(); return; }
      if (act === 'judge' || act === 'rejudge') { await judgeAll(act === 'rejudge', true); return; }
      if (act === 'themes') { await showThemes(btn); return; }
    }
    if (btn.hasAttribute('data-mode')) {
      ui.mode = btn.getAttribute('data-mode');
      renderChrome();
      renderPanel();
      return;
    }
    if (btn.hasAttribute('data-chip')) {
      var chip = btn.getAttribute('data-chip');
      if (PANEL_LABELS.indexOf(chip) === -1) return;
      ui.chips[chip] = !ui.chips[chip];
      renderChrome();
      renderPanel();
      updateDigest();
      document.querySelector('.cs-ext-chip[data-chip="' + chip + '"]')?.focus();
      return;
    }
    if (btn.hasAttribute('data-mark')) {
      var mid = btn.getAttribute('data-mark');
      confirmReply(mid);
      recount();
      return;
    }
    if (btn.hasAttribute('data-more')) {
      var cIdx = btn.getAttribute('data-more');
      var card = btn.closest('.cs-ext-card');
      var textEl = card ? card.querySelector('.cs-ext-text') : null;
      if (textEl) { textEl.classList.toggle('cs-ext-clamp'); btn.textContent = textEl.classList.contains('cs-ext-clamp') ? 'Read more' : 'Show less'; }
      return;
    }
    if (btn.hasAttribute('data-like')) {
      if (!e.isTrusted) return;
      var kid = btn.getAttribute('data-like');
      var kstatus = btn.parentElement.querySelector('.cs-ext-status');
      await likeComment(kid, kstatus, btn);
      return;
    }
    if (btn.hasAttribute('data-heart')) {
      if (!e.isTrusted) return;
      var hid = btn.getAttribute('data-heart');
      var hstatus = btn.parentElement.querySelector('.cs-ext-status');
      await heartComment(hid, hstatus, btn);
      return;
    }
    if (btn.hasAttribute('data-jump')) {
      var jid = btn.getAttribute('data-jump');
      var item = itemsFromPage().filter(function (x) { return x.id === jid; })[0];
      if (item) {
        item.node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        item.node.classList.add('cs-ext-flash');
        setTimeout(function () { item.node.classList.remove('cs-ext-flash'); }, 1600);
      }
      return;
    }
    if (btn.hasAttribute('data-inline')) {
      var iid = btn.getAttribute('data-inline');
      var istatus = btn.parentElement.querySelector('.cs-ext-status');
      await replyTo(iid, istatus, btn, 'draft');
      return;
    }
  }

  async function showThemes(btn) {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    var box = panel.querySelector('.cs-ext-trend');
    var texts = itemsFromPage().filter(function (it) {
      var v = memory[it.id];
      return v && v.label === 'kind' && !isNoise(it);
    }).slice(0, 40).map(function (it) { return it.text.slice(0, 200); });
    if (!texts.length) { if (box) box.textContent = 'No kind comments to summarise yet.'; return; }
    if (box) box.textContent = 'Summarising…';
    var old = btn.textContent; btn.disabled = true; btn.textContent = '…';
    try {
      var res = await send({ type: 'themes', texts: texts });
      if (box) box.innerHTML = '<strong>Themes</strong><br>' + res.themes.map(function (t) { return '• ' + esc(t); }).join('<br>');
    } catch (err) {
      if (box) box.textContent = 'Could not summarise: ' + err.message;
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  /* ----------------------------------------------------------------- heart -- */

  // Busy state is per comment and per reaction, not one global flag: a stuck flag
  // used to block every later click, and two different cards could not run at once.
  var busyReactions = Object.create(null);
  var lastPanelReactionAt = 0;

  function reactionBusy(token) { return busyReactions[token] === true; }
  function anyReactionBusy() {
    for (var k in busyReactions) { if (busyReactions[k]) return true; }
    return false;
  }

  // Re-render from page truth. Resetting the signature guarantees the card is rebuilt,
  // so a transitional label like 'Removing…' can never survive a failed action.
  function forcePanelRerender() {
    gridSig = '';
    if (panelOpen) renderPanel();
  }

  async function heartComment(id, statusEl, btn) {
    var token = 'heart:' + id;
    if (reactionBusy(token)) return;
    var item = findNode(id);
    if (!item || !panelEligible(item)) { if (statusEl) statusEl.textContent = 'Comment not available'; return; }
    var pageBtn = heartButtonIn(item.node);
    if (!pageBtn || pageBtn.disabled || pageBtn.getAttribute('aria-disabled') === 'true') { if (statusEl) statusEl.textContent = 'Not your video'; return; }
    // Toggle: an accidental heart can be taken back from the panel.
    var wasHearted = heartedState(item.node) === true;
    busyReactions[token] = true;
    lastPanelReactionAt = Date.now();
    if (btn) { btn.disabled = true; btn.textContent = wasHearted ? 'Removing…' : 'Hearting…'; }
    try {
      pageBtn.click();
      var ok = await waitFor(function () {
        var current = findNode(id);
        return current && heartedState(current.node) === !wasHearted;
      }, 5000);
      if (!ok) throw new Error(wasHearted ? 'YouTube did not remove the heart' : 'YouTube did not register the heart');
      recount();
      var done = cardStatus(id, statusEl);
      if (done) done.textContent = wasHearted ? 'Heart removed' : 'Hearted';
    } catch (e) {
      // Rebuild the card from the page instead of patching a button node that the
      // last redraw may already have thrown away.
      forcePanelRerender();
      var failed = cardStatus(id, statusEl);
      if (failed) failed.textContent = e.message;
    } finally {
      delete busyReactions[token];
    }
  }

  /* ------------------------------------------------- one-click reply -- */

  function findNode(id) {
    return itemsFromPage().filter(function (x) { return x.id === id; })[0] || null;
  }

  // YouTube's like control is a real button inside the comment, so clicking it uses the
  // logged-in session. No OAuth, no tab switching, no leaving the panel.

  function cardStatus(id, fallback) {
    return document.querySelector('.cs-ext-card[data-cid="' + CSS.escape(id) + '"] .cs-ext-status') || fallback;
  }

  async function likeComment(id, statusEl, btn) {
    var token = 'like:' + id;
    if (reactionBusy(token)) return;
    var item = findNode(id);
    if (!item || !panelEligible(item)) { if (statusEl) statusEl.textContent = 'Comment not available'; return; }
    var pageBtn = likeButtonIn(item.node);
    if (!pageBtn || pageBtn.disabled || pageBtn.getAttribute('aria-disabled') === 'true') { if (statusEl) statusEl.textContent = 'No like button on this comment'; return; }
    // One button, both directions: pressing an already-liked comment removes the like,
    // so the panel never sends the user back to YouTube to undo it.
    var wasLiked = likedState(item.node) === true;
    busyReactions[token] = true;
    lastPanelReactionAt = Date.now();
    if (btn) { btn.disabled = true; btn.textContent = wasLiked ? 'Removing…' : 'Liking…'; }
    try {
      pageBtn.click();
      // Confirm against the page instead of assuming the click worked.
      var ok = await waitFor(function () {
        var current = findNode(id);
        return current && likedState(current.node) === !wasLiked;
      }, 5000);
      if (!ok) throw new Error(wasLiked ? 'YouTube did not remove the like' : 'YouTube did not register the like');
      // Re-render first: the liked state changes the card markup, and that recreates the
      // status node. Writing the message before the redraw got it wiped.
      recount();
      var done = cardStatus(id, statusEl);
      if (done) done.textContent = wasLiked ? 'Like removed' : 'Liked';
    } catch (e) {
      forcePanelRerender();
      var failed = cardStatus(id, statusEl);
      if (failed) failed.textContent = e.message;
    } finally {
      delete busyReactions[token];
    }
  }

  // Likes and hearts can also be toggled on YouTube itself while the panel is open, and
  // that never reached the panel: the page observer only watched for added comment
  // nodes. Compare the rendered cards against page truth and rebuild on any drift.
  function syncReactionsFromPage() {
    if (!panelOpen || anyReactionBusy()) return;
    if (Date.now() - lastPanelReactionAt < 1200) return;
    var grid = document.querySelector('#cs-ext-panel .cs-ext-list');
    if (!grid) return;
    var cards = grid.querySelectorAll('.cs-ext-card');
    for (var i = 0; i < cards.length; i++) {
      var cid = cards[i].getAttribute('data-cid');
      var item = cid ? findNode(cid) : null;
      if (!item) continue;
      var domLiked = !!cards[i].querySelector('.cs-ext-like.cs-ext-liked');
      var domHearted = !!cards[i].querySelector('.cs-ext-heart.cs-ext-hearted');
      if (domLiked !== (likedState(item.node) === true) ||
          domHearted !== (heartedState(item.node) === true)) {
        forcePanelRerender();
        return;
      }
    }
  }

  function ownsReaction(node, button) {
    var owner = button.closest(RENDERER_SELECTOR);
    return owner === node || (owner && node.contains(owner) && commentIdOf(owner) === commentIdOf(node));
  }

  function likeButtonIn(node) {
    if (!node) return null;
    var direct = node.querySelector(
      '#like-button button, ytd-comment-action-buttons-renderer #like-button button, ' +
      '#like-button ytd-toggle-button-renderer button, ytd-toggle-button-renderer#like-button button');
    if (direct && ownsReaction(node, direct)) return direct;
    var candidates = node.querySelectorAll('button[aria-label]');
    for (var i = 0; i < candidates.length; i++) {
      if (!ownsReaction(node, candidates[i])) continue;
      var label = String(candidates[i].getAttribute('aria-label') || '').trim();
      if (/^(?:like|unlike)\b/i.test(label) && !/dislike/i.test(label)) return candidates[i];
    }
    return null;
  }

  // true = liked, false = not liked, null = this comment has no like control.
  function likedState(node) {
    var btn = likeButtonIn(node);
    if (!btn) return null;
    var pressed = btn.getAttribute('aria-pressed');
    if (pressed === 'true') return true;
    if (pressed === 'false') return false;
    var label = String(btn.getAttribute('aria-label') || '').toLowerCase();
    return /unlike/.test(label) ? true : false;
  }

  function heartButtonIn(node) {
    if (!node) return null;
    var direct = node.querySelector(
      '#heart-button button, ytd-comment-action-buttons-renderer #heart-button button, ' +
      '#heart-button ytd-toggle-button-renderer button, ytd-toggle-button-renderer#heart-button button');
    if (direct && ownsReaction(node, direct)) return direct;
    var candidates = node.querySelectorAll('button');
    for (var i = 0; i < candidates.length; i++) {
      if (!ownsReaction(node, candidates[i])) continue;
      var label = String(candidates[i].getAttribute('aria-label') || candidates[i].textContent || '').trim();
      if (/^(heart|remove heart)$/i.test(label)) return candidates[i];
    }
    return null;
  }

  // true = hearted, false = not hearted, null = no heart control (not the owner).
  function heartedState(node) {
    var btn = heartButtonIn(node);
    if (!btn) return null;
    if (btn.getAttribute('aria-pressed') === 'true') return true;
    var label = String(btn.getAttribute('aria-label') || btn.textContent || '').toLowerCase();
    return /remove heart/.test(label) ? true : false;
  }

  function replyButtonIn(node) {
    return node.querySelector('#reply-button-end button, ytd-button-renderer#reply-button-end button, #reply-button button') ||
      node.querySelector('ytd-comment-action-buttons-renderer #reply-button button, #reply-button-end');
  }

  function editorIn(owner) {
    if (!owner) return null;
    var id = commentIdOf(owner);
    var editors = owner.querySelectorAll('ytd-commentbox [contenteditable="true"]');
    return Array.from(editors).find(function (editor) {
      var renderer = editor.closest(RENDERER_SELECTOR);
      return editor.getClientRects().length && renderer && commentIdOf(renderer) === id;
    }) || null;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function waitFor(fn, timeout) {
    var end = Date.now() + (timeout || 6000);
    while (Date.now() < end) {
      var v = fn();
      if (v) return v;
      await sleep(120);
    }
    return null;
  }

  var draftBusy = false;
  async function replyTo(id, statusEl, btn) {
    var item = findNode(id);
    if (!item) { if (statusEl) statusEl.textContent = 'Comment not on page'; return; }
    if (!panelEligible(item) || draftBusy) return;
    draftBusy = true;
    var video = videoKey();
    var beforeEditor = editorIn(item.node);
    var beforeText = beforeEditor && textOf(beforeEditor);
    // Sending was removed on request: the creator must always read the AI reply
    // before it can reach YouTube. Every path now stops at a filled-in draft box.
    if (statusEl) statusEl.textContent = 'Drafting…';
    var oldText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Drafting…'; }
    try {
      // Every earlier version for this comment rides along, so a redraft is a genuinely
      // different reply rather than a light rewording.
      // A pending draft saved before history existed still has text, so seed from it -
      // otherwise a redraft has nothing to avoid and opens the same way again.
      var priorPending = pendingReplies[id] || {};
      var prev = priorPending.texts || (priorPending.text ? [priorPending.text] : []);
      var res = await send_({ type: 'draft', text: item.text, author: item.author,
        tone: settings.tone || 'warm', avoid: prev.slice(-6) });
      var draft = res.draft || '';
      if (!draft) throw new Error('Empty draft');

      if (video !== videoKey()) return;
      item = findNode(id);
      if (!item || !panelEligible(item)) throw new Error('The comment is no longer available.');
      var editor = editorIn(item.node);
      if (!editor) {
        var rb = replyButtonIn(item.node);
        if (rb) rb.click(); // Opens the composer; never its submit control.
        editor = await waitFor(function () {
          var current = findNode(id);
          return current && editorIn(current.node);
        }, 4000);
      }
      if (video !== videoKey()) return;
      if (!editor) throw new Error('Reply box did not open');
      if (beforeEditor && (!beforeEditor.isConnected || editor !== beforeEditor || textOf(editor) !== beforeText)) {
        throw new Error('The reply box changed while drafting. Your text was kept.');
      }
      editor.focus();
      editor.textContent = draft;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: draft, inputType: 'insertText' }));

      var history = prev.slice(-6);
      history.push(draft);
      pendingReplies[id] = { at: Date.now(), text: draft, texts: history };
      persistEntry(PENDING_KEY, id, pendingReplies[id]);
      renderPanel();
      var note = res.source === 'offline' ? 'Local template in YouTube — review it before posting' : prev.length
        ? 'New draft in the box — press Redraft for a different one'
        : 'Draft ready in YouTube — review it, then press Reply yourself';
      var fresh = document.querySelector('.cs-ext-card[data-cid="' + CSS.escape(id) + '"] .cs-ext-status');
      if (fresh) fresh.textContent = note;
      else if (statusEl) statusEl.textContent = note;
    } catch (e) {
      var currentStatus = document.querySelector('.cs-ext-card[data-cid="' + CSS.escape(id) + '"] .cs-ext-status') || statusEl;
      if (currentStatus) currentStatus.textContent = e.message;
    } finally {
      draftBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = oldText; }
    }
  }

  // Alias so replyTo can call the message helper without shadowing its own name.
  function send_(m) { return send(m); }

  /* ----------------------------------------------------------------- boot -- */

  var judgeTimer = null;
  var judgeWaitingSince = 0;
  // Debounce, but with a hard cap. YouTube mutates the page constantly and the boot
  // interval fires every 1000ms, so a plain clearTimeout/setTimeout(1200) pair would be
  // reset forever and judgeAll would never run at all. Once a run has been waiting 3s,
  // let the pending timer fire instead of resetting it again.
  function scheduleJudge() {
    var now = Date.now();
    if (judgeTimer) {
      if (now - judgeWaitingSince > 3000) return;
      clearTimeout(judgeTimer);
    } else {
      judgeWaitingSince = now;
    }
    judgeTimer = setTimeout(function () {
      judgeTimer = null;
      try { judgeAll(false); } catch (e) { /* reported in panel */ }
    }, 1200);
  }

  async function boot() {
    await loadSettings();
    await loadCache();
    await loadPanelPos();
    document.addEventListener('click', watchManualReply, true);
    setInterval(checkManualReply, 500);
    var host = null;
    var observer = new MutationObserver(function (mutations) {
      if (mutations.some(function (mu) { return Array.from(mu.addedNodes).some(function (el) {
        return el.nodeType === 1 && (el.matches(RENDERER_SELECTOR) || el.querySelector(RENDERER_SELECTOR));
      }); })) scheduleJudge();
    });
    var lastVideo = videoKey();
    setInterval(function () {
      var currentVideo = videoKey();
      if (currentVideo !== lastVideo) {
        lastVideo = currentVideo;
        if (!supportedPage()) {
          if (panelOpen) togglePanel();
          document.querySelector('.cs-ext-badge')?.remove();
        }
        judgeStatus = '';
        submitAttempt = null;
        gridSig = '';
        scheduleJudge();
      }
      var nextHost = document.querySelector('ytd-comments#comments') ||
        document.querySelector('ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]');
      if (nextHost !== host) {
        observer.disconnect();
        host = nextHost;
        if (host) { observer.observe(host, { childList: true, subtree: true }); scheduleJudge(); }
      }
      if (host && host.querySelector(':is(' + RENDERER_SELECTOR + '):not([' + CLASSIFIED_ATTR + '])') && !busy) scheduleJudge();
      syncReactionsFromPage();
      // Self-healing badge: YouTube rebuilds the comments header when comments load or
      // the Shorts panel opens, which threw the injected badge away for good.
      if (supportedPage() && !document.querySelector('.cs-ext-badge')) renderBadge();
    }, 1000);
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes[VERDICT_KEY] && !changes[VERDICT_KEY].newValue) {
      memory = Object.create(null);
      itemsFromPage().forEach(function (item) {
        applyVerdict(item, { label: 'neutral' }); item.node.removeAttribute(CLASSIFIED_ATTR);
      });
      recount();
    }
    if (changes[REPLIED_KEY]) replied = Object.assign(Object.create(null), changes[REPLIED_KEY].newValue);
    if (changes[PENDING_KEY]) pendingReplies = Object.assign(Object.create(null), changes[PENDING_KEY].newValue);
    if (changes[REPLIED_KEY] || changes[PENDING_KEY]) recount();
    if (changes.cs_settings) {
      settings = changes.cs_settings.newValue || {};
      redactMode = settings.redactMode === 'hide' ? 'hide' : 'redact';
      itemsFromPage().forEach(function (item) { if (memory[item.id]) applyVerdict(item, memory[item.id]); });
      recount();
    }
  });

  chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
    try {
      if (msg && msg.type === 'cs-ping') {
        reply({ ok: supportedPage(), count: supportedPage() ? itemsFromPage().length : 0, build: BUILD });
        return true;
      }
      if (msg && (msg.type === 'cs-open-panel' || msg.type === 'cs-judge') && !supportedPage()) {
        reply({ ok: false, error: 'Open a YouTube video or Short first.' });
        return true;
      }
      if (msg && msg.type === 'cs-open-panel') {
        if (!document.getElementById(PANEL_ID)) togglePanel();
        reply({ ok: true });
        return true;
      }
      if (msg && msg.type === 'cs-judge') {
        if (!document.getElementById(PANEL_ID)) togglePanel();
        judgeAll(false, true);
        reply({ ok: true });
        return true;
      }
    } catch (e) {
      reply({ ok: false, error: String((e && e.message) || e) });
      return true;
    }
    reply({ ok: false, error: 'unknown message' });
    return true;
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot().catch(function () {}); });
  else boot().catch(function () {});
})();
