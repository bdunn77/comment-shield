"""Run with /opt/venv-a0/bin/python. No live website writes or model calls."""
from pathlib import Path
import re
import json
import os
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

EXT = Path(os.environ.get('CS_EXTENSION_DIR', '/a0/usr/browser-extensions/comment-shield'))
CHROME = os.environ.get('CS_CHROME', '/a0/tmp/playwright/chromium-1228/chrome-linux64/chrome')
ASSETS = Path(os.environ['CS_SCREENSHOTS']) if 'CS_SCREENSHOTS' in os.environ else None
URL = 'https://www.youtube.com/watch?v=fixture0001'
MY_URL = 'https://www.youtube.com/watch?v=fixture0002'

HEART = '''<span id="heart-button"><button aria-pressed="false" aria-label="Heart" onclick="var p=this.getAttribute(&quot;aria-pressed&quot;)===&quot;true&quot;;this.setAttribute(&quot;aria-pressed&quot;,p?&quot;false&quot;:&quot;true&quot;);this.setAttribute(&quot;aria-label&quot;,p?&quot;Heart&quot;:&quot;Remove heart&quot;)">Heart</button></span>'''

def thread(cid, label, body, heart='', votes=12):
    return f'''<ytd-comment-thread-renderer><ytd-comment-view-model>
    <a href="?v=fixture0001&lc={cid}">time</a><span id="author-text">Viewer</span><div id="content-text">{body}</div>
    <span id="vote-count-middle">{votes}</span>{heart}<span id="like-button"><button aria-pressed="false" aria-label="like this comment" onclick="var p=this.getAttribute(&quot;aria-pressed&quot;)===&quot;true&quot;;this.setAttribute(&quot;aria-pressed&quot;,p?&quot;false&quot;:&quot;true&quot;);this.setAttribute(&quot;aria-label&quot;,p?&quot;like this comment&quot;:&quot;unlike this comment&quot;);this.closest(&quot;ytd-comment-view-model&quot;).querySelector(&quot;#vote-count-middle&quot;).textContent=p?&quot;{votes}&quot;:&quot;{votes+1}&quot;">like</button></span><div id="reply-button-end"><button onclick="this.parentElement.nextElementSibling.hidden=false">Reply</button></div>
    <ytd-commentbox hidden><div contenteditable="true"></div><div id="submit-button"><button onclick="document.body.dataset.posts=String(1+Number(document.body.dataset.posts||0));this.closest('ytd-commentbox').hidden=true;document.querySelector('output').textContent='Reply posted';document.querySelector('output').hidden=false">Reply</button></div></ytd-commentbox>
    </ytd-comment-view-model></ytd-comment-thread-renderer>'''

HTML = '<!doctype html><html><body><output role="status" hidden></output><ytd-comments id="comments"><div id="header">Comments</div>' + ''.join(thread(*x) for x in [
    ('k001','kind','Thank you, this video was genuinely helpful and covered the subject really well.', HEART),
    ('n001','neutral','The presenter speaks after the interview begins.', '', 4),
    ('c001','critical','The sound level is too quiet in the second half and the source should be clearer.'),
    ('h001','harsh','You are an idiot.'), ('s001','spam','Subscribe to my channel')]) + '</ytd-comments></body></html>'

# A second fixture with a real viewer identity: one comment by somebody else, one
# top-level comment of my own, and one of my own replies nested under the other
# person's thread. 'My replies' must list my two items and never the stranger's.
MINE_THUMB = 'https://yt3.ggpht.com/mine-avatar=s88'
MY_HTML = '<!doctype html><html><body>' + \
    f'<div id="avatar-btn"><img src="{MINE_THUMB}" alt="Short King Shorts"></div>' + \
    '<output role="status" hidden></output><ytd-comments id="comments"><div id="header">Comments</div>' + \
    '<ytd-comment-thread-renderer><ytd-comment-view-model>' + \
    '<a href="?v=fixture0002&lc=o001">time</a><span id="author-text">Someone</span>' + \
    '<div id="comment-container"><div id="content-text">A warm and specific comment from somebody else.</div></div>' + \
    '</ytd-comment-view-model><div id="replies"><ytd-comment-view-model>' + \
    '<span id="vote-count-middle">7</span>' + \
    '<a href="?v=fixture0002&lc=m002">time</a>' + \
    f'<span id="author-thumbnail"><img src="{MINE_THUMB}" alt="Short King Shorts"></span>' + \
    '<span id="author-text">@ShortKingShortsReal</span>' + \
    '<div id="content-text">My own reply to that person.</div><span id="vote-count-middle">2</span>' + \
    '</ytd-comment-view-model></div></ytd-comment-thread-renderer>' + \
    '<ytd-comment-thread-renderer><ytd-comment-view-model>' + \
    '<a href="?v=fixture0002&lc=m001">time</a>' + \
    f'<span id="author-thumbnail"><img src="{MINE_THUMB}" alt="Short King Shorts"></span>' + \
    '<span id="author-text">@ShortKingShortsReal</span>' + \
    '<div id="content-text">My own top level comment on this video.</div>' + \
    '<span id="vote-count-middle">5</span>' + \
    '</ytd-comment-view-model></ytd-comment-thread-renderer></ytd-comments></body></html>'

with TemporaryDirectory(prefix='cs-regression-') as profile, sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(profile, executable_path=CHROME, headless=True,
        args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}', '--no-sandbox'])
    ctx.set_default_timeout(8500)
    if ASSETS: ASSETS.mkdir(parents=True, exist_ok=True)
    SHORTS = '<!doctype html><html><body><ytd-shorts><ytd-engagement-panel-section-list-renderer target-id="engagement-panel-comments-section"><ytd-comments>' + ''.join(
        '<ytd-comment-view-model><a href="?v=shorts001&lc=sc%d">t</a><span id="author-text">Viewer</span><div id="content-text">%s</div><span id="vote-count-middle">3</span></ytd-comment-view-model>' % (i, t)
        for i, t in enumerate(['Shorts comment that is warm and specific.', 'The audio mix could be clearer here.'])) + '</ytd-comments></ytd-engagement-panel-section-list-renderer></ytd-shorts></body></html>'
    def serve(r):
        url = r.request.url
        path = url.split('?')[0]
        if path == 'https://www.youtube.com/watch':
            return r.fulfill(content_type='text/html', body=MY_HTML if 'v=fixture0002' in url else HTML)
        if path == 'https://www.youtube.com/shorts/shorts001': return r.fulfill(content_type='text/html', body=SHORTS)
        return r.abort()
    ctx.route(re.compile(r'^https?://'), serve)
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    # Replace the actual transport inside the disposable extension service worker.
    sw.evaluate('''() => { globalThis.calls = []; globalThis.fetch = async (url, opts) => {
      calls.push(url); const p = JSON.parse(opts.body); const msg = p.messages.at(-1).content;
      let answer;
      if (globalThis.fail) return new Response('', {status:429});
      if (msg.includes('Return {"ok":true}')) answer = '{"ok":true}';
      else if (msg.startsWith('Comments:') && p.messages[0].content.includes('summarise')) answer = JSON.stringify({themes:['Interview quality','Audience appreciation']});
      else if (msg.startsWith('Comments:')) {
        const items = msg.split('\\n').slice(1).map(JSON.parse);
        answer = JSON.stringify({results:items.map(x=>({i:x.i,l: x.text.startsWith('The sound')?'critical':x.text.startsWith('You are')?'harsh':x.text.startsWith('Subscribe')?'spam':x.text.startsWith('The presenter')?'neutral':'kind',r:'fixture ' + (globalThis.revision||1)}))});
      } else answer = msg.includes('earlier versions') ? 'I’m glad the walkthrough helped make things clearer.' : 'Thanks for watching and sharing what helped you.';
      return new Response(JSON.stringify({choices:[{message:{content:answer},finish_reason:'stop'}]}));
    }; }''')
    options = ctx.new_page(); options.goto(sw.url.rsplit('/',1)[0]+'/options.html')
    options.on('pageerror', lambda error: print('OPTIONS ERROR:', error, flush=True))
    # Ships empty: nothing is contacted until the user configures a provider.
    expect(options.locator('#api_base')).to_have_value('')
    expect(options.locator('#model')).to_have_value('')
    if ASSETS:
        options.set_viewport_size({'width': 1280, 'height': 800})
        options.screenshot(path=str(ASSETS / 'screenshot-02-settings.png'), animations='disabled')
    # With no provider chosen, saving cloud AI must explain itself instead of failing silently.
    options.locator('#cloudEnabled').check(); options.locator('#save').click()
    expect(options.locator('#status')).to_contain_text('Choose a provider')
    options.locator('#cloudEnabled').uncheck()
    assert all('Choose a provider' in t or 'API base' in t for t in [options.locator('#status').inner_text()])
    options.locator('#preset').select_option('openai')
    expect(options.locator('#api_base')).to_have_value('https://api.openai.com/v1')
    expect(options.locator('#model')).to_have_value('gpt-4o-mini')
    options.locator('#api_key').fill('fixture-key-not-a-real-secret'); options.locator('#save').click()
    expect(options.locator('#cloudEnabled')).not_to_be_checked()
    assert sw.evaluate("""async () => {
      const judged = await handleClassify({items:[{text:'Well done!'}]});
      const draft = await handleDraft({text:'Well done!'});
      return judged.results[0].source === 'keywords' && draft.source === 'offline' &&
        !(await handleTest()).ok && !(await handleThemes({texts:['Well done!']})).ok && calls.length === 0;
    }""")
    # Cloud AI cannot be saved for use until the provider origin is granted.
    options.locator('#cloudEnabled').check(); options.locator('#save').click()
    expect(options.locator('#status')).to_contain_text('Click Allow this provider')
    # Chrome cannot show a real permission prompt in the harness, so approve it the way
    # a user would and confirm the page then reports success.
    # Both the options page and the worker must see the grant: the worker checks the
    # permission before installing the header rule for the approved provider.
    options.evaluate("() => { chrome.permissions.request = async () => true; chrome.permissions.contains = async () => true; }")
    sw.evaluate("() => { chrome.permissions.contains = async () => true; }")
    options.locator('#grant').click()
    expect(options.locator('#status')).to_contain_text('Provider access granted')
    options.locator('#save').click()
    expect(options.locator('#status')).to_have_text('Saved.')
    options.locator('#test').click(); expect(options.locator('#status')).to_contain_text('Model answered')
    # Provider routing: base URLs keep their own path; only a bare host gets /v1.
    assert sw.evaluate("""() => [
      providerUrl('https://api.openai.com/v1'),
      providerUrl('https://openrouter.ai/api/v1/chat/completions'),
      providerUrl('https://gateway.example.com/openai/deployments/demo/chat/completions'),
      providerUrl('http://localhost:8080/v1'),
      providerUrl('http://127.0.0.1:11434/v1/'),
    ]""") == [
      'https://api.openai.com/v1/chat/completions',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://gateway.example.com/openai/deployments/demo/chat/completions',
      'http://localhost:8080/v1/chat/completions',
      'http://127.0.0.1:11434/v1/chat/completions']
    assert sw.evaluate("() => { try { providerUrl('http://example.com/v1'); return false; } catch { return true; } }")
    options.locator('#api_base').fill('https://gateway.example.com/openai/deployments/demo')
    options.locator('#model').fill('demo-model')
    options.locator('#save').click(); expect(options.locator('#status')).to_contain_text('Saved')
    saved = sw.evaluate("async () => (await chrome.storage.local.get('cs_settings')).cs_settings")
    assert saved['api_base'] == 'https://gateway.example.com/openai/deployments/demo' and saved['api_key'] == 'fixture-key-not-a-real-secret'
    # Prove requests use the user's base, without granting a real permission.
    assert sw.evaluate("""async () => {
      const original = chrome.permissions.contains;
      chrome.permissions.contains = async () => true;
      try { await handleDraft({ text: 'Thank you for this.' }); } finally { chrome.permissions.contains = original; }
      return calls[calls.length - 1];
    }""") == 'https://gateway.example.com/openai/deployments/demo/chat/completions'
    sw.evaluate('calls.length = 0')
    # Saving a custom provider must preserve the user's base URL and key.
    options.locator('#api_key').fill('custom-provider-key')
    options.locator('#save').click()
    expect(options.locator('#status')).to_contain_text('Saved')
    saved = sw.evaluate("async () => (await chrome.storage.local.get('cs_settings')).cs_settings")
    assert saved['api_base'] == 'https://gateway.example.com/openai/deployments/demo'
    assert saved['model'] == 'demo-model' and saved['api_key'] == 'custom-provider-key'
    # Restore the default provider for the rest of the checks.
    options.locator('#api_base').fill('https://api.openai.com/v1')
    options.locator('#model').fill('gpt-4o-mini')
    options.locator('#api_key').fill('fixture-key-not-a-real-secret')
    options.locator('#save').click(); expect(options.locator('#status')).to_have_text('Saved.')
    with options.expect_download() as saved:
        options.locator('#export').click()
    exported = json.loads(Path(saved.value.path()).read_text())
    assert not {'api_key','cloudEnabled'} & exported.keys()
    assert sw.evaluate("""async () => {
      await Promise.all(['other-tab-a','other-tab-b'].map(id => saveEntries({type:'save-entry',key:'cs_replied',id,value:'2026-01-01T00:00:00Z'})));
      const {cs_replied} = await chrome.storage.local.get('cs_replied');
      return cs_replied['other-tab-a'] === '2026-01-01T00:00:00Z' && cs_replied['other-tab-b'] === '2026-01-01T00:00:00Z';
    }""")
    page = ctx.new_page(); page.goto(URL)
    page.locator('.cs-ext-open').click()
    panel = page.locator('#cs-ext-panel')
    expect(panel.locator('.cs-ext-card')).to_have_count(2)
    assert panel.locator('.cs-ext-chip').all_text_contents() == ['kind','neutral']
    # Sorting: most liked leads by default, least liked reverses it. Both cards
    # share a like count in the fixture, so prove the mode wires up and renders.
    sort_opts = panel.locator('.cs-ext-sort option').all_text_contents()
    assert sort_opts == ['Most liked','Least liked','Unanswered','Threaded','Page order'], sort_opts
    # k001 has 12 likes and n001 has 4, so the two modes must be strict opposites.
    assert panel.locator('.cs-ext-card').first.get_attribute('data-cid') == 'k001'
    panel.locator('.cs-ext-sort').select_option('least')
    expect(panel.locator('.cs-ext-card')).to_have_count(2)
    assert panel.locator('.cs-ext-sort').input_value() == 'least'
    assert panel.locator('.cs-ext-card').first.get_attribute('data-cid') == 'n001', 'least liked must lead with the 4-like card'
    assert panel.locator('.cs-ext-card').nth(1).get_attribute('data-cid') == 'k001'
    panel.locator('.cs-ext-sort').select_option('likes')
    assert panel.locator('.cs-ext-card').first.get_attribute('data-cid') == 'k001'
    assert panel.locator('.cs-ext-tag').all_text_contents() == ['kind','neutral']
    expect(page.locator('ytd-comment-thread-renderer').nth(3).locator('#content-text')).to_be_hidden()
    assert page.locator('ytd-comment-thread-renderer').nth(3).bounding_box()['height'] > 0
    expect(panel.locator('.cs-ext-stats')).to_contain_text('5 AI')
    # Draggable panel: the header is the drag handle, the result is clamped to the
    # viewport, it survives a reload, and double-clicking the header resets it.
    page.set_viewport_size({'width': 1280, 'height': 800})
    start = panel.bounding_box()
    handle = panel.locator('.cs-ext-head').bounding_box()
    grip_x, grip_y = handle['x'] + 24, handle['y'] + handle['height'] / 2
    page.mouse.move(grip_x, grip_y)
    page.mouse.down()
    page.mouse.move(grip_x - 320, grip_y + 160, steps=12)
    page.mouse.up()
    moved = panel.bounding_box()
    assert abs(moved['x'] - start['x']) > 50 and abs(moved['y'] - start['y']) > 50, (start, moved)
    assert moved['x'] >= 8 and moved['y'] >= 8, moved
    assert moved['x'] + moved['width'] <= 1280 - 8, moved
    assert moved['y'] + moved['height'] <= 800 - 8, moved
    # The write is queued through the service worker, so give it a moment.
    saved_pos = None
    for _ in range(40):
        saved_pos = sw.evaluate("async () => (await chrome.storage.local.get('cs_panel_pos')).cs_panel_pos")
        if saved_pos: break
        page.wait_for_timeout(50)
    assert saved_pos and saved_pos['pos']['x'] == round(moved['x']) and saved_pos['pos']['y'] == round(moved['y']), saved_pos
    # A header button must still be clickable, not swallowed by the drag handler.
    panel.locator('[data-act=judge]').click()
    page.reload(); page.locator('.cs-ext-open').click()
    expect(panel.locator('.cs-ext-card')).to_have_count(2)
    restored = panel.bounding_box()
    assert abs(restored['x'] - moved['x']) < 2 and abs(restored['y'] - moved['y']) < 2, (moved, restored)
    handle = panel.locator('.cs-ext-head').bounding_box()
    page.mouse.dblclick(handle['x'] + 24, handle['y'] + handle['height'] / 2)
    reset_box = panel.bounding_box()
    assert abs(reset_box['x'] - start['x']) < 2 and abs(reset_box['y'] - start['y']) < 2, (start, reset_box)
    if ASSETS:
        page.set_viewport_size({'width': 1280, 'height': 800})
        page.evaluate("""() => {
          document.documentElement.setAttribute('dark', '');
          const style = document.createElement('style');
          style.textContent = 'body{background:#0b1424;color:#dbeafe;font:17px system-ui;margin:0;padding:28px 440px 22px 44px} #release-demo{background:#172944;padding:30px;border:1px solid #2c4465;border-radius:14px;margin-bottom:18px} #release-demo h1{font-size:34px;margin:12px 0} ytd-comments{display:block} ytd-comment-thread-renderer{display:block;padding:10px 14px;background:#15243b;margin:7px 0;border-radius:9px} ytd-comment-view-model{display:block} ytd-comment-view-model a{display:none} #author-text{font-size:12px;font-weight:700;color:#9bcbe6} #content-text{padding:4px 0;font-size:13px} #vote-count-middle{font-size:12px;margin-right:8px}';
          document.head.append(style);
          const intro = document.createElement('section'); intro.id='release-demo';
          intro.innerHTML='<small>COMMENT SHIELD · DEMO WITH SAMPLE COMMENTS</small><h1>Less noise. Better conversations.</h1><p>Read kind and neutral comments, draft a reply, or react from the panel.</p>';
          document.body.prepend(intro);
        }""")
        page.screenshot(path=str(ASSETS / 'screenshot-01-comment-panel.png'), animations='disabled')
        page.reload(); page.locator('.cs-ext-open').click()
        expect(panel.locator('.cs-ext-card')).to_have_count(2)
    panel.locator('[data-act=judge]').click(); expect(panel.locator('.cs-ext-stats')).to_contain_text('already judged')
    grid = panel.locator('.cs-ext-list')
    scroll_before = grid.evaluate("el => { el.style.maxHeight='100px'; el.scrollTop=30; return el.scrollTop; }")
    assert scroll_before > 0
    sw.evaluate('globalThis.revision = 2'); panel.locator('[data-act=rejudge]').click()
    expect(panel.locator('.cs-ext-reason').first).to_have_text('fixture 2')
    expect(panel.locator('.cs-ext-stats')).to_contain_text('Re-judged 5')
    assert grid.evaluate('el => el.scrollTop') == scroll_before
    grid.evaluate("el => el.style.removeProperty('max-height')")
    panel.locator('[data-act=themes]').click(); expect(panel.locator('.cs-ext-trend')).to_contain_text('Interview quality')
    panel.locator('[data-chip=neutral]').click(); expect(panel.locator('.cs-ext-card')).to_have_count(1)
    card = panel.locator('[data-cid=k001]'); card.get_by_role('button',name='Draft only').click()
    editor = page.locator('ytd-comment-thread-renderer').first.locator('[contenteditable]')
    expect(editor).to_have_text('Thanks for watching and sharing what helped you.')
    card.get_by_role('button',name='Redraft').click(); expect(editor).to_have_text('I’m glad the walkthrough helped make things clearer.')
    like = card.locator('[data-like]')
    expect(like).to_have_text('👍 Like')
    # Nothing is filled in until the action is actually on.
    assert like.evaluate("el => getComputedStyle(el).backgroundColor") in ('rgba(0, 0, 0, 0)', 'transparent')
    like.click()
    expect(page.locator('ytd-comment-thread-renderer').first.locator('#like-button button')).to_have_attribute('aria-pressed','true')
    expect(card.locator('.cs-ext-status')).to_have_text('Liked')
    expect(card.locator('[data-like]')).to_have_text('👍 Liked')
    expect(card.locator('.cs-ext-likes')).to_have_text('13')
    assert like.evaluate("el => getComputedStyle(el).backgroundColor") not in ('rgba(0, 0, 0, 0)', 'transparent')
    # Pressing the active button takes the like back - no trip to YouTube.
    card.locator('[data-like]').click()
    expect(page.locator('ytd-comment-thread-renderer').first.locator('#like-button button')).to_have_attribute('aria-pressed','false')
    expect(card.locator('.cs-ext-status')).to_have_text('Like removed')
    expect(card.locator('[data-like]')).to_have_text('👍 Like')
    expect(card.locator('.cs-ext-likes')).to_have_text('12')
    # Liking on YouTube itself must reach the panel while it is open (it used to be
    # ignored: the page observer only watched for added comment nodes).
    yt_like = page.locator('ytd-comment-thread-renderer').first.locator('#like-button button')
    yt_like.click()
    expect(yt_like).to_have_attribute('aria-pressed','true')
    expect(card.locator('[data-like]')).to_have_text('👍 Liked', timeout=6000)
    # Pressing the panel button on an already-liked comment must un-like it and must
    # never leave the button stuck on 'Removing…' (the reported freeze).
    card.locator('[data-like]').click()
    expect(yt_like).to_have_attribute('aria-pressed','false')
    expect(card.locator('[data-like]')).to_have_text('👍 Like')
    expect(card.locator('.cs-ext-status')).to_have_text('Like removed')
    assert card.locator('[data-like]').is_enabled()
    # And the button still works afterwards, which it did not when the flag stuck.
    card.locator('[data-like]').click()
    expect(card.locator('[data-like]')).to_have_text('👍 Liked')
    expect(card.locator('.cs-ext-likes')).to_have_text('13')
    card.locator('[data-like]').click()
    expect(card.locator('[data-like]')).to_have_text('👍 Like')
    expect(card.locator('.cs-ext-likes')).to_have_text('12')
    card.locator('[data-like]').click()
    expect(card.locator('[data-like]')).to_have_text('👍 Liked')
    heart = card.locator('[data-heart]')
    expect(heart).to_have_text('❤ Heart')
    assert heart.evaluate("el => getComputedStyle(el).backgroundColor") in ('rgba(0, 0, 0, 0)', 'transparent')
    heart.click()
    expect(page.locator('ytd-comment-thread-renderer').first.locator('#heart-button button')).to_have_attribute('aria-pressed','true')
    expect(card.locator('.cs-ext-status')).to_have_text('Hearted')
    expect(card.locator('[data-heart]')).to_have_text('❤ Hearted')
    assert card.locator('[data-heart]').evaluate("el => getComputedStyle(el).backgroundColor") not in ('rgba(0, 0, 0, 0)', 'transparent')
    # An accidental heart can be taken back from the panel.
    card.locator('[data-heart]').click()
    expect(page.locator('ytd-comment-thread-renderer').first.locator('#heart-button button')).to_have_attribute('aria-pressed','false')
    expect(card.locator('.cs-ext-status')).to_have_text('Heart removed')
    expect(card.locator('[data-heart]')).to_have_text('❤ Heart')
    card.locator('[data-heart]').click()
    expect(card.locator('[data-heart]')).to_have_text('❤ Hearted')
    # Only the creator sees a Heart control. At this point neutral is filtered OFF, so
    # switch it ON, check the neutral card, then restore the previous filter state.
    panel.locator('[data-chip=neutral]').click()
    expect(panel.locator('.cs-ext-card')).to_have_count(2)
    neutral_card = panel.locator('[data-cid=n001]')
    expect(neutral_card.locator('[data-like]')).to_have_count(1)
    expect(neutral_card.locator('[data-heart]')).to_have_count(0)
    panel.locator('[data-chip=neutral]').click()
    expect(panel.locator('.cs-ext-card')).to_have_count(1)
    assert page.locator('body').get_attribute('data-posts') is None
    page.locator('output').evaluate("el => { el.hidden=false; el.textContent='Reply posted'; }")
    expect(card).to_contain_text('Drafted')
    page.wait_for_timeout(650)
    expect(card).to_contain_text('Drafted')
    page.locator('output').evaluate('el => { el.hidden=true; }')
    page.locator('ytd-comment-thread-renderer').first.locator('#submit-button button').click()
    expect(card.locator('.cs-ext-sent')).to_contain_text('Replied')
    assert page.locator('body').get_attribute('data-posts') == '1'
    panel.locator('[data-mode=queue]').click(); expect(panel.locator('.cs-ext-card')).to_have_count(0)
    panel.locator('[data-mode=list]').click()
    sw.evaluate('globalThis.fail = true'); panel.locator('[data-act=rejudge]').click()
    expect(panel.locator('.cs-ext-stats')).to_contain_text('5 keyword fallback')
    expect(panel.locator('.cs-ext-stats')).to_contain_text('HTTP 429')
    assert 'critical' not in panel.locator('.cs-ext-tag').all_text_contents()
    assert all(u == 'https://api.openai.com/v1/chat/completions' for u in sw.evaluate('calls'))
    options.locator('#redactMode').select_option('hide'); options.locator('#save').click()
    expect(page.locator('ytd-comment-thread-renderer').nth(3)).to_be_hidden()
    options.locator('#redactMode').select_option('redact'); options.locator('#save').click()
    expect(page.locator('ytd-comment-thread-renderer').nth(3)).to_be_visible()
    expect(page.locator('ytd-comment-thread-renderer').nth(3).locator('#content-text')).to_be_hidden()
    panel.get_by_role('button',name='Close panel').click(); expect(panel).to_have_count(0)
    expect(page.locator('.cs-ext-open')).to_have_text('Open panel')
    page.reload(); page.locator('.cs-ext-open').click(); expect(panel.locator('[data-cid=k001] .cs-ext-sent')).to_contain_text('Replied')
    # Shorts: comments inside the engagement panel, no ytd-comments #header.
    page.goto('https://www.youtube.com/shorts/shorts001')
    page.locator('.cs-ext-badge').wait_for(state='visible')
    page.locator('.cs-ext-open').click()
    shorts_panel = page.locator('#cs-ext-panel')
    assert shorts_panel.locator('.cs-ext-chip').all_text_contents() == ['kind','neutral']
    expect(shorts_panel.locator('.cs-ext-card')).to_have_count(1)
    expect(shorts_panel.locator('.cs-ext-card .cs-ext-author')).to_have_text('Viewer')
    page.set_viewport_size({'width': 360, 'height': 700})
    narrow = shorts_panel.bounding_box()
    assert narrow and narrow['x'] >= 0 and narrow['x'] + narrow['width'] <= 360
    # 'My replies': your own comments and replies on this video, verdict or not.
    page.set_viewport_size({'width': 1280, 'height': 800})
    page.goto(MY_URL)
    page.locator('.cs-ext-open').click()
    mine_panel = page.locator('#cs-ext-panel')
    mine_panel.locator('[data-mode=mine]').click()
    expect(mine_panel.locator('.cs-ext-card')).to_have_count(2)
    assert [c.get_attribute('data-cid') for c in mine_panel.locator('.cs-ext-card').all()] == ['m002','m001']
    # Own comments render before anyone judged them, and carry no verdict label.
    expect(mine_panel.locator('.cs-ext-tag')).to_have_count(0)
    # The reply card shows the comment it answers; a top-level comment shows none.
    assert 'warm and specific' in mine_panel.locator('[data-cid=m002] .cs-ext-thread').inner_text()
    expect(mine_panel.locator('[data-cid=m001] .cs-ext-thread')).to_have_count(0)
    # You never draft a reply to yourself from this view.
    expect(mine_panel.locator('[data-inline]')).to_have_count(0)
    expect(mine_panel.locator('[data-mark]')).to_have_count(0)
    expect(mine_panel.locator('.cs-ext-digest')).to_contain_text('2 comments by you')
    # Answer-filter chips and the sort order belong to the reading views only.
    assert mine_panel.locator('.cs-ext-chips').evaluate("el => getComputedStyle(el).display") == 'none'
    mine_panel.locator('[data-mode=list]').click()
    assert mine_panel.locator('.cs-ext-chips').evaluate("el => getComputedStyle(el).display") != 'none'
    # My own comments must stay out of the reading list: only o001 is answerable.
    expect(mine_panel.locator('.cs-ext-card')).to_have_count(1)
    assert mine_panel.locator('.cs-ext-card').first.get_attribute('data-cid') == 'o001'
    mine_panel.locator('[data-mode=mine]').click()
    expect(mine_panel.locator('.cs-ext-card')).to_have_count(2)
    if ASSETS:
        page.screenshot(path=str(ASSETS / 'screenshot-03-my-replies.png'), animations='disabled')
    page.close()
    options.on('dialog', lambda dialog: dialog.accept())
    options.locator('#clearHistory').click()
    expect(options.locator('#status')).to_contain_text('Local history cleared')
    assert sw.evaluate("async () => (await chrome.storage.local.get(['cs_verdicts','cs_pending','cs_replied','cs_settings'])).cs_settings.api_key === 'fixture-key-not-a-real-secret' && !Object.keys(await chrome.storage.local.get(['cs_verdicts','cs_pending','cs_replied'])).length")
    print('PRIVACY PASS: no cloud calls without consent, key and opt-in not exported, history cleared without removing settings.')
    print('SHORTS PASS: badge mounted in the engagement panel, comment collected, panel rendered.')
    print('MY REPLIES PASS: own comments and replies listed verdict-free, parent context shown, no self-drafting, chips hidden, own items kept out of the reading list.')
    print('PASS: manifest loads; provider URL normalization, persistence, and routing; key-free export; simultaneous storage updates; options Save/Test; cold/cached/forced/429 judging; visible verdict refresh with scroll retention; filters/blackout/mode switch; themes; redraft; like and heart toggle both ways with page confirmation and ghost default styling; Shorts engagement-panel badge and comments; no automatic submission; unrelated toast ignored; manual reply confirmation/queue update; close; persisted reply after reload.')
    ctx.close()
