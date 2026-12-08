# Comment Shield — YouTube comment filter, reply queue and reply drafter

A free, open-source browser extension (Chrome, Brave, Edge) that filters YouTube
comments, hides the harsh and spammy ones, and helps you reply to the good ones —
**without an account, a subscription, or any cloud service.**

Local mode works out of the box. Cloud AI is optional and uses **your own
OpenAI-compatible API key** — this project ships with no provider and no server.

![Comment Shield panel showing filtered YouTube comments](docs/screenshots/panel.png)

## Why people use it

- **Stop reading abuse.** Comments judged `harsh` or `spam` are blacked out in place, so the
  page never jumps and you never have to see them.
- **See only what is worth reading.** A side panel lists the `kind` and `neutral` comments,
  sorted by likes, newest, or unanswered.
- **Answer faster.** A reply queue tracks what you have not answered yet. Draft a reply with
  one click, edit it in YouTube's own box, and post it yourself — nothing is ever auto-posted.
- **Review what you already said.** The **My replies** view lists every comment and reply you
  wrote on the video, each reply shown with the comment it answers.
- **React from the panel.** Like and un-like, and add or remove a creator heart where YouTube
  offers one.
- **Works on watch pages and Shorts.**

## Two modes

| | Local mode | Optional cloud AI |
|---|---|---|
| Cost | Free | Whatever your provider charges |
| Account | None | Your own provider API key |
| Network | None | Only the provider you approve |
| Judging | Keyword rules | Context-aware model |
| Drafts | Templates | Model-written drafts |

Cloud AI is **off by default**. Nothing is contacted until you choose a provider in Settings.

![Settings page with provider presets](docs/screenshots/settings.png)

## Install

### From source (any Chromium browser)

1. Download or clone this repository.
2. Open `chrome://extensions` — or `brave://extensions`, `edge://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Open a YouTube video and scroll to the comments to load them.

### From a release ZIP

Download `comment-shield-<version>.zip` from the
[Releases](../../releases) page, unzip it, and point **Load unpacked** at the unzipped
folder. The ZIP already has `manifest.json` at its root.

Requires Chrome/Brave/Edge 120 or newer. Not published on any extension store.

## Using cloud AI (optional)

1. Open **Settings**.
2. Pick a **Provider** from the list — this fills in the base URL and a model id.
   Or paste any OpenAI-compatible base URL by hand.
3. Paste **your own API key**.
4. Click **Allow this provider**, then **Save**, then **Test model**.
5. Turn on **Enable optional cloud AI**.

Supported out of the box: Agent Zero, OpenAI, OpenRouter, Groq, DeepSeek, Together AI,
Mistral, Venice AI, Mordiem, and a local Ollama server. Any service exposing
`POST /chat/completions` works.

**Agent Zero** (`llm.agent-zero.ai`) is a multi-provider gateway — one key, many models.
Its catalogue is public at `https://llm.agent-zero.ai/v1/models`, and the prefilled model
`e2ee-deepseek-v4-1-flash-1017-abliterated` is verified to exist there.

Venice AI is prefilled with `venice-uncensored-1-2`. Mordiem is prefilled with its base URL
only, because its model catalogue requires an account to read — enter the exact model id from
your Mordiem dashboard.

### 👉 “Can I just sign in with my ChatGPT account?”

**No — and this is the most common misunderstanding.** A ChatGPT Plus or Pro subscription
does not include API access, and it cannot be used by a third-party extension. Language
models are billed on two separate products:

- **ChatGPT** (chatgpt.com) — the web app and mobile app. Subscription, no API.
- **OpenAI API** (platform.openai.com) — the programmatic interface. Prepaid credit, a key
  starting with `sk-`.

To use OpenAI models here you need an **API key from
[platform.openai.com/api-keys](https://platform.openai.com/api-keys)** with billing set up.
If that is more than you want to do, use **local mode**: no key, no account, no network.

### Other ways to get a key cheaply

- **Groq** — generous free tier, very fast.
- **OpenRouter** — many models behind one key, some free ones.
- **Ollama** — completely local, runs on your own machine at `http://localhost:11434/v1`.
- **DeepSeek, Mistral** — low-cost paid options.

Local mode needs none of them.

## Your data

- Everything stays in your browser profile: settings, cached verdicts, drafts, reply history.
- With cloud AI on, comment text and relevant thread excerpts go to **the provider you chose**.
  The key is stored locally and sent only to that provider.
- No analytics, no telemetry, no advertising, no account, no server of ours.
- **Export settings** deliberately excludes your API key.

Read [privacy.html](privacy.html) for the full notice.

## How judging works

Each loaded comment is labelled `kind`, `neutral`, `critical`, `harsh` or `spam`, plus a short
reason. Thread context is included, so friendly banter inside a warm thread is not read as
contempt. In local mode this comes from keyword rules; with cloud AI it comes from your
model. Filtering is best effort — comments you have not scrolled to are never judged, and a
new comment can be visible for a moment before it is classified.

`critical` comments are not shown in the panel. They may still be visible on YouTube itself.

## Screenshots

| My replies | Settings |
|---|---|
| ![My replies view](docs/screenshots/my-replies.png) | ![Settings](docs/screenshots/settings.png) |

## Development

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install playwright && playwright install chromium
python tests/regression.py
```

The suite drives the extension in a disposable Chromium profile against intercepted fixture
pages and a fake model transport. It makes **no live YouTube requests and no real model
calls**. Set `CS_CHROME` to a Chromium binary and `CS_EXTENSION_DIR` to an unpacked copy if
you run it from outside this repo.

Layout: `manifest.json`, `background.js` (service worker, provider transport),
`content.js` (page script and panel), `options.*`, `popup.*`, `panel.css`, `rules.json`.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Please include
your browser and version, the page type (watch or Shorts), and what you expected instead.

## License

[MIT](LICENSE). Not affiliated with YouTube or Google. “YouTube” is a trademark of Google LLC.