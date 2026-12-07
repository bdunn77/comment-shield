# Contributing to Comment Shield

Thanks for helping. This is a small, dependency-free extension: plain JavaScript, no build step.

## Reporting a bug

Please include:

- Browser and version (Chrome, Brave, Edge — all Chromium)
- Page type: regular watch page or Shorts
- Whether cloud AI was on or off
- What you expected, what happened, and the exact steps

Open an issue using the bug template.

## Sending a change

1. Fork and branch from `main`.
2. Keep changes focused — one behaviour per pull request.
3. Run the test suite before pushing (see below).
4. Describe what you changed and why in the pull request.

## Running the tests

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install playwright && playwright install chromium
python tests/regression.py
```

The suite loads the extension in a disposable Chromium profile, intercepts every network
request and substitutes a fake model transport. It never touches live YouTube and never calls
a real model, so it is safe to run offline and with no keys.

To use your own Chromium build:

```bash
CS_CHROME=/path/to/chrome CS_EXTENSION_DIR=/path/to/unpacked python tests/regression.py
```

## Code style

- Plain ES5-compatible `var`-style JavaScript in `content.js`; the page script is deliberately conservative.
- No new runtime dependencies. No remote code. No analytics.
- Anything that touches the network must go through `background.js` and must respect the
  provider permission the user granted.
- User-facing text stays short and calm; this extension exists to reduce noise.

## What will not be merged

- Auto-posting replies or reactions without a user click
- Hidden network calls, telemetry, tracking or ads
- Bundled provider keys or a default paid service
- Reading or sending YouTube cookies or account credentials
