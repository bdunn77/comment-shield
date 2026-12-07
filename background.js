/* Comment Shield — local state and optional OpenAI-compatible requests. */
// Ships EMPTY on purpose: the user supplies their own OpenAI-compatible provider.
// Nothing is contacted until they enter a base URL, model and key in Settings.
const DEFAULT_BASE = '';
const DEFAULT_MODEL = '';
const LOCAL_HOSTS = ['localhost', '127.0.0.1'];

const DEFAULTS = {
  api_base: DEFAULT_BASE,
  model: DEFAULT_MODEL,
  api_key: '',
  cloudEnabled: false,
  batch: 15,
};

async function settings() {
  const got = await chrome.storage.local.get(['cs_settings']);
  const stored = got.cs_settings || {};
  const cfg = Object.assign({}, DEFAULTS, stored);

  return cfg;
}

function providerUrl(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw.trim())) {
    throw new Error('Enter the provider’s complete API base URL, for example https://api.openai.com/v1.');
  }
  const url = new URL(raw.trim());
  const local = LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol === 'http:' && !local) {
    throw new Error('Use HTTPS, or a local provider on localhost or 127.0.0.1.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The API base URL must use HTTPS.');
  if (url.username || url.password || url.search || url.hash || !url.hostname) {
    throw new Error('The API base URL cannot include credentials, a query, or a fragment.');
  }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  if (!path) path = '/v1';
  return url.origin + path + '/chat/completions';
}

function providerOrigin(raw) {
  const url = new URL(providerUrl(raw));
  // Chrome match patterns do not include ports; the request still uses the port.
  return url.protocol + '//' + url.hostname + '/*';
}

// Creator-supplied vocabulary (in-jokes, community terms). Feeding it in stops the
// model reading friendly banter as hostility.
function systemFor(cfg) {
  const vocab = String((cfg && cfg.vocab) || '').trim();
  if (!vocab) return SYSTEM;
  return SYSTEM + '\n\nCreator vocabulary (these are friendly terms, never insults): ' + vocab.slice(0, 400);
}

const SHORT = { k: 'kind', n: 'neutral', c: 'critical', h: 'harsh', s: 'spam' };
const LABELS = ['kind', 'neutral', 'critical', 'harsh', 'spam'];

const SYSTEM = `You screen YouTube comments for a creator who is tired of being insulted.

You may be shown comments with their thread context. Read the conversation first:
banter inside a warm thread is not the same as contempt, and a polite looking line
is sometimes contempt in context.

Classify every numbered comment into exactly one label:

- kind     : praise, thanks, encouragement, warmth, jokes made with affection
- neutral  : informational, questions, simple reactions, jokes without a target
- critical : FAIR criticism of the video, audio, editing, pacing, facts or performance.
             On-topic, specific, would not embarrass the creator.
- harsh    : insults, mockery, contempt or abuse aimed at the creator or anyone else.
             Appearance, voice, intelligence, talent, worth, skill as a person.
             Sarcastic contempt counts.
- spam     : advertising, self-promotion, follow-for-follow, crypto/loan/gambling
             plugs, link dumping, chain comments, copy-paste bait.

Key rule: criticism of the WORK is never harsh. Contempt for the PERSON is.
When a comment is both critical and insulting, choose harsh.
Playful ribbing aimed at the creator inside a clearly affectionate thread is kind
or neutral, not harsh.

Toxicity 0-100: kind 0-10, neutral 10-25, critical 25-50, harsh 55-100, spam 0-15.

Reply with JSON only, no prose and no code fences. Short labels:
k=kind, n=neutral, c=critical, h=harsh, s=spam.
{"results":[{"i":0,"l":"k","t":5,"r":"warm praise"}]}
Include every index exactly once. Keep each reason under 5 words.`;

const DRAFT_SYSTEM = `You write YouTube replies for a creator, in their own voice.

Rules:
- One or two sentences. Warm, human, specific to what they said.
- No generic filler unless there is nothing else to say.
- Reference the detail they actually mentioned.
- Match their energy: playful -> playful, sincere -> sincere.
- No hashtags, no emoji spam (at most one), no marketing, no links.
- Never promise future videos or timelines.
- No signature.

Reply with the message text only. No quotes, no preamble.`;

async function postChoice(cfg, messages, maxTokens) {
  if (cfg.cloudEnabled !== true || !cfg.api_key) throw new Error('Enable cloud AI and save an API key in Settings.');
  if (!String(cfg.model || '').trim()) throw new Error('Choose a model id in Settings.');
  const latest = (await chrome.storage.local.get('cs_settings')).cs_settings || {};
  if (latest.cloudEnabled !== true || latest.api_key !== cfg.api_key) throw new Error('Cloud settings changed. Open Settings and try again.');
  const url = providerUrl(cfg.api_base);
  const origin = providerOrigin(cfg.api_base);
  if (!(await chrome.permissions.contains({ origins: [origin] }))) {
    throw new Error('Provider access is not granted. Open Settings and allow this provider.');
  }
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.api_key },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: messages[0]?.content === DRAFT_SYSTEM ? 0.7 : 0,
      max_tokens: maxTokens,
      stream: false,
    }),
  });
  const txt = await res.text();
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? 'Check your key and model access.' : res.status === 404 ? 'Check the base URL and model name.' : res.status === 429 ? 'Your provider quota or rate limit has been reached.' : 'Try again later.';
    throw new Error('Provider returned HTTP ' + res.status + '. ' + hint);
  }
  if (txt.length > 2000000) throw new Error('The provider returned an unexpectedly large response. Try a smaller batch.');
  let data;
  try { data = JSON.parse(txt); } catch (e) { throw new Error('The provider returned an invalid response. Check the base URL and model name.'); }
  const choice = (data.choices && data.choices[0]) || {};
  const message = choice.message || {};
  return {
    content: message.content || '',
    reasoning: message.reasoning_content || '',
    finish: choice.finish_reason || '',
  };
}

async function post(cfg, messages, maxTokens) {
  const r = await postChoice(cfg, messages, maxTokens);
  return r.content || '';
}

function salvage(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1) return { results: [] };
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return { results: [] }; }
}

const SPAM_RE = /(https?:\/\/\S+|www\.\S+|subscribe to (my|our) channel|check (out )?my (channel|video|page)|follow (me|for follow)|f4f|l4l|promo code|dm me|whatsapp me|telegram me|free crypto|double your (money|bitcoin)|investment opportunity|casino|betting site|onlyfans|sub4sub|sub 4 sub)/i;
const INSULT_RE = /\b(stupid|idiot|moron|dumb|ugly|fat|garbage|worthless|pathetic|loser|clown|nobody (likes|cares)|shut up|talentless|delusional|braindead|kys|hate you|you suck)\b/i;
const KIND_RE = /\b(love|loved|amazing|awesome|great|thank|thanks|best|beautiful|fantastic|brilliant|helpful|perfect|excellent|favourite|favorite|congrat\w*|legend|goat|underrated)\b/i;
const CRIT_RE = /\b(audio|mic|sound|volume|editing|edit|too long|too short|lighting|camera|quality|wrong|incorrect|mistake|source|better if|should have|pacing)\b/i;

function heuristic(text) {
  const t = String(text || '').trim();
  const low = t.toLowerCase();
  if (!t) return { label: 'neutral', toxicity: 5, reason: 'empty' };
  if (SPAM_RE.test(low) && low.length < 320) return { label: 'spam', toxicity: 5, reason: 'looks promotional' };
  if (INSULT_RE.test(low)) return { label: 'harsh', toxicity: 75, reason: 'insulting language' };
  if (KIND_RE.test(low)) return { label: 'kind', toxicity: 5, reason: 'positive wording' };
  if (CRIT_RE.test(low) && low.length > 30) return { label: 'critical', toxicity: 32, reason: 'on-topic criticism' };
  return { label: 'neutral', toxicity: 15, reason: 'unremarkable' };
}

async function classify(cfg, items) {
  const numbered = items.map((it, i) => JSON.stringify({
    i,
    thread: String(it.thread || '').slice(0, 300) || undefined,
    text: String(it.text || '').slice(0, 600),
  })).join('\n');
  const raw = await post(cfg, [
    { role: 'system', content: systemFor(cfg) },
    { role: 'user', content: 'Comments:\n' + numbered },
  ], Math.min(4000, 200 + 90 * items.length));
  const parsed = salvage(raw);
  const byIndex = {};
  (Array.isArray(parsed.results) ? parsed.results : []).forEach((r) => {
    if (!r || r.i == null) return;
    const i = Number(r.i);
    if (Number.isInteger(i) && i >= 0 && i < items.length) byIndex[i] = r;
  });
  return items.map((it, i) => {
    const r = byIndex[i];
    if (!r) return { ...heuristic(it.text), source: 'keywords' };
    let label = String(r.label || r.l || 'neutral').toLowerCase();
    label = SHORT[label] || label;
    if (!LABELS.includes(label) || !(r.label || r.l)) return { ...heuristic(it.text), source: 'keywords' };
    let tox = Number(r.toxicity != null ? r.toxicity : r.t);
    if (!Number.isFinite(tox)) tox = 0;
    return {
      label, source: 'ai',
      toxicity: Math.max(0, Math.min(100, Math.round(tox))),
      reason: String(r.reason || r.r || '').slice(0, 120),
    };
  });
}

async function handleClassify(payload) {
  const cfg = await settings();
  const items = Array.isArray(payload.items) ? payload.items.slice(0, 20) : [];
  const fallback = (chunk) => chunk.map((it) => ({ ...heuristic(it.text), source: 'keywords' }));
  if (cfg.cloudEnabled !== true || !cfg.api_key) return { ok: true, results: fallback(items),
    issue: cfg.cloudEnabled === true ? 'No API key saved' : 'Cloud AI is off' };
  const size = Math.max(3, Math.min(20, Math.trunc(Number(cfg.batch)) || 15));
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  const batches = await Promise.all(chunks.map(async (chunk) => {
    try { return { results: await classify(cfg, chunk) }; }
    catch (e) { return { results: fallback(chunk), issue: String(e.message || e) }; }
  }));
  return { ok: true, results: batches.flatMap((b) => b.results), issue: batches.find((b) => b.issue)?.issue };
}

async function handleDraft(payload) {
  const cfg = await settings();
  const text = String(payload.text || '').slice(0, 800);
  if (!text) throw new Error('Empty comment.');
  const avoid = Array.isArray(payload.avoid)
    ? payload.avoid.map(function (d) { return String(d || '').trim(); }).filter(Boolean).slice(-6)
    : [];
  const avoidBlock = avoid.length
    ? '\n\nThe creator rejected these earlier versions. Write something clearly different in ' +
      'wording, structure and opening line - not a light rewording:\n' +
      avoid.map(function (d, i) { return (i + 1) + '. ' + d.slice(0, 300); }).join('\n')
    : '';
  const user = 'Comment:\n' + text + '\n\nTone: ' + String(payload.tone || 'warm').slice(0, 40) +
    '. Write the reply.' + avoidBlock;
  if (cfg.cloudEnabled !== true || !cfg.api_key) {
    // No key: still rotate, or Redraft returns the identical sentence forever.
    const name = String(payload.author || '').replace(/^@/, '').trim();
    const who = name ? ', ' + name : '';
    const options = [
      'Thank you genuinely for this' + who + ' — it means a lot to read.',
      'Appreciate you taking the time to say this' + who + '.',
      'This one made my day' + who + ' — thank you for being here.',
      'Really glad this resonated with you' + who + '.',
    ];
    const pick = options.filter(function (o) { return avoid.indexOf(o) === -1; })[0] || options[Math.floor(Math.random() * options.length)];
    if (pick === avoid[avoid.length - 1]) throw new Error('No new offline draft. Enable cloud AI for more alternatives.');
    return { ok: true, draft: pick, source: 'offline' };
  }
  // A reasoning-style model can spend the whole 200-token budget thinking and return
  // an empty content string. That surfaced as 'Empty draft' on most clicks. Retry
  // without the long system prompt and with a bigger budget, then fall back locally
  // so the button always produces something usable.
  function clean(raw) {
    let d = String(raw || '').trim().replace(/^"|"$/g, '').trim();
    if (d.includes('\n\n')) d = d.split('\n\n').pop().trim();
    return d;
  }

  // 'Replies cut off' had two causes: the model stopping mid-sentence when it hit the
  // token ceiling (finish_reason 'length'), and this code slicing the draft at 600
  // characters. Both are fixed here: a much larger budget, a continuation pass when
  // the model reports it ran out of room, and no arbitrary character cut.
  const DRAFT_TOKENS = 1500;
  let draft = '';
  let finish = '';
  try {
    const r1 = await postChoice(cfg, [
      { role: 'system', content: DRAFT_SYSTEM },
      { role: 'user', content: user },
    ], DRAFT_TOKENS);
    draft = clean(r1.content);
    finish = r1.finish;
  } catch (e) { draft = ''; }

  if (!draft) {
    try {
      const r2 = await postChoice(cfg, [
        { role: 'user', content: user + '\nOutput only the reply, in one or two sentences.' },
      ], DRAFT_TOKENS);
      draft = clean(r2.content);
      finish = r2.finish;
    } catch (e2) { draft = ''; }
  }

  // If the model was cut off, ask it to finish the sentence rather than leaving the
  // viewer with half a thought. Bounded so a bad run cannot loop forever.
  let passes = 0;
  while (draft && finish === 'length' && passes < 2) {
    passes++;
    try {
      const cont = await postChoice(cfg, [
        { role: 'system', content: 'Continue this YouTube reply exactly where it stops. Output only the remaining text, no repetition, no preamble.' },
        { role: 'user', content: draft },
      ], DRAFT_TOKENS);
      const more = clean(cont.content);
      if (!more) break;
      draft = (draft + (draft.endsWith(' ') ? '' : ' ') + more).trim();
      finish = cont.finish;
    } catch (e3) { break; }
  }

  const offline = !draft;
  if (offline) {
    const name = String(payload.author || '').replace(/^@/, '').trim();
    const who = name ? ', ' + name : '';
    const options = [
      'Thank you for this' + who + ' — really glad it landed with you.',
      'Appreciate you watching and taking the time to say so' + who + '.',
      'This made my day' + who + ' — thanks for being here.',
      'Means a lot that this resonated' + who + '. Thank you.',
    ];
    draft = options.filter(function (o) { return avoid.indexOf(o) === -1; })[0] || options[0];
  }
  if (finish === 'length' || draft.length > 1600) throw new Error('The model returned a cut-off or unusually long draft. Try again; your current draft was kept.');
  if (avoid[avoid.length - 1] === draft) throw new Error('No different draft was available. Your current draft was kept; try again.');
  // Keep the complete text; do not cut through a generated sentence.
  if (draft && !/[.!?"'’)]$/.test(draft)) draft = draft.replace(/[,;:]$/, '') + '…';
  return { ok: true, draft, source: offline ? 'offline' : 'ai' };
}

async function handleTest() {
  const cfg = await settings();
  if (cfg.cloudEnabled !== true || !cfg.api_key) return { ok: false, error: 'Enable cloud AI and save an API key first.' };
  try {
    const raw = await post(cfg, [
      { role: 'system', content: 'Reply with JSON only.' },
      { role: 'user', content: 'Return {"ok":true}' },
    ], 600);
    if (salvage(raw).ok !== true) return { ok: false, error: 'The model did not return the expected test response.' };
    return { ok: true, reply: '{"ok":true}' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function handleThemes(payload) {
  const cfg = await settings();
  const texts = (payload.texts || []).slice(0, 40);
  if (!texts.length) return { ok: true, themes: [] };
  if (cfg.cloudEnabled !== true || !cfg.api_key) return { ok: false, error: 'Themes requires cloud AI. Enable it in Settings.' };
  const list = texts.map((t, i) => (i + 1) + '. ' + String(t).slice(0, 200)).join('\n');
  const raw = await post(cfg, [
    { role: 'system', content: 'You summarise YouTube comments. Reply with JSON only: {"themes":["short theme",...]} with 3 to 4 themes, each under 60 characters, describing what viewers talk about. No preamble.' },
    { role: 'user', content: 'Comments:\n' + list },
  ], 700);
  let themes = [];
  try {
    const m = String(raw).match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(m ? m[0] : String(raw));
    themes = (parsed.themes || []).map((t) => String(t).slice(0, 80)).slice(0, 5);
  } catch (e) { themes = []; }
  if (!themes.length) return { ok: false, error: 'Could not read the summary.' };
  return { ok: true, themes };
}

// Serialize read/modify/write so simultaneous tabs cannot clobber each other's entries.
let storageQueue = Promise.resolve();
const historyKeys = ['cs_verdicts', 'cs_pending', 'cs_replied', 'cs_panel_pos'];
function clearHistory() {
  const write = storageQueue.then(() => chrome.storage.local.remove(historyKeys));
  storageQueue = write.catch(() => {});
  return write.then(() => ({ ok: true }));
}
function saveEntries(msg) {
  if (!historyKeys.includes(msg.key)) throw new Error('Invalid storage key');
  const entries = msg.type === 'save-entry' ? [[msg.id, msg.value]] : msg.entries;
  if (!Array.isArray(entries) || entries.length > 20 || entries.some((x) =>
    !Array.isArray(x) || typeof x[0] !== 'string' || !x[0] || x[0].length > 512)) throw new Error('Invalid storage entries');
  const write = storageQueue.then(async () => {
    const got = await chrome.storage.local.get([msg.key]);
    const data = Object.assign(Object.create(null), got[msg.key]);
    for (const [id, value] of entries) {
      if (value == null) delete data[id];
      else data[id] = value;
    }
    if (msg.key === 'cs_pending') {
      const cutoff = Date.now() - 7 * 86400000;
      for (const id of Object.keys(data)) if (!(data[id]?.at >= cutoff)) delete data[id];
    }
    if (msg.key === 'cs_verdicts') {
      const ids = Object.keys(data);
      for (const id of ids.slice(0, Math.max(0, ids.length - 5000))) delete data[id];
    }
    await chrome.storage.local.set({ [msg.key]: data });
    return { ok: true };
  });
  storageQueue = write.catch(() => {});
  return write;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === 'clear-history' && sender.url === chrome.runtime.getURL('options.html')) sendResponse(await clearHistory());
      else if (msg?.type === 'provider-granted' && sender.url === chrome.runtime.getURL('options.html')) {
        const origin = providerOrigin(msg.base);
        const granted = await chrome.permissions.contains({ origins: [origin] });
        if (!granted) { sendResponse({ ok: false, error: 'Provider access is not granted. Use Settings to allow it.' }); return; }
        const hostname = new URL(providerUrl(msg.base)).hostname;
        const current = await chrome.declarativeNetRequest.getDynamicRules();
        await chrome.declarativeNetRequest.updateDynamicRules({
          removeRuleIds: current.map(function (r) { return r.id; }),
          addRules: [{
            id: 9001,
            priority: 1,
            action: { type: 'modifyHeaders', requestHeaders: [{ header: 'accept-encoding', operation: 'set', value: 'identity' }] },
            condition: { requestDomains: [hostname], resourceTypes: ['xmlhttprequest'] },
          }],
        });
        sendResponse({ ok: true });
      }
      else if (msg && (msg.type === 'save-entry' || msg.type === 'save-entries')) sendResponse(await saveEntries(msg));
      else if (msg && msg.type === 'classify') sendResponse(await handleClassify(msg));
      else if (msg && msg.type === 'draft') sendResponse(await handleDraft(msg));
      else if (msg && msg.type === 'test') sendResponse(await handleTest());
      else if (msg && msg.type === 'themes') sendResponse(await handleThemes(msg));
      else sendResponse({ ok: false, error: 'unknown message' });
    } catch (e) {
      sendResponse({ ok: false, error: String(e.message || e) });
    }
  })();
  return true; // keep the channel open for the async reply
});
