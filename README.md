# Comment Shield

A Chrome extension (Manifest V3) that filters and manages YouTube comments.

## What it does

- Judges loaded YouTube comments into `kind`, `neutral`, `critical`, `harsh` and `spam`.
- Black out or removes `harsh` and `spam` comments in place, so the page never jumps.
- Shows a side panel with the comments worth reading and replying to.
- Drafts replies into YouTube's own editor. It never submits a reply for you.
- Adds or removes a like, and a creator heart where YouTube offers one, directly from the panel.
- Detects when you post a reply and marks the card as answered.
- **My replies** view: lists every comment and reply you wrote on the video, with the
  comment each reply answers, so you can see what you already said. It needs no judging
  and hides the kind/neutral filters, which only describe comments to answer.
- Works on regular watch pages and on Shorts.

## Providers

The extension runs in local mode by default (keyword rules, no account, no network).
Optional cloud AI works with **any OpenAI-compatible API**:

1. Open Settings.
2. Enter the provider **base URL**, the exact **model id**, and your **API key**.
3. Click **Allow this provider** and approve Chrome's permission prompt.
4. Save, then **Test model**.

Examples: `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`,
`https://api.deepseek.com/v1`, or a local server such as `http://localhost:11434/v1`.

Chrome grants host access per origin, so only the provider you approve is contacted.
The API key is stored in the browser profile and is never bundled with the extension.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this folder.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Saves settings, the API key, cached verdicts, drafts and reply history locally. |
| `declarativeNetRequest` | Requests `Accept-Encoding: identity` from the configured model provider so Chromium can decode the response. |
| host `https://www.youtube.com/*` | Reads comments and drives the panel on watch and Shorts pages. |
| optional `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | Granted only for the model provider origin the user approves. |

## Tests

The regression suite drives the extension in a disposable Chromium profile against
intercepted fixture pages and a fake model transport. It makes no live YouTube requests
and no real model calls.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install playwright && playwright install chromium
python tests/regression.py
```

Set `CS_CHROME` to a Chromium binary and `CS_EXTENSION_DIR` to an unpacked copy if you
keep the suite outside this repo.

## Privacy

See [privacy.html](privacy.html). Cloud AI is opt-in. When enabled, loaded comment text
and relevant excerpts are sent to the provider the user configured.

Not affiliated with YouTube or Google.
