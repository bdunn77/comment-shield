# Changelog

All notable changes to Comment Shield. This project uses semantic versioning.

## 1.3.3

- Fixes the privacy notice, which still claimed comments went to the Agent Zero gateway
  "by default". It now states plainly that cloud AI ships unconfigured with no default
  provider or model, and names the gateway only as one example among several.

## 1.3.2

- Restores the **Agent Zero gateway** (`llm.agent-zero.ai`) as a provider preset, with the
  model id verified against its public `/models` catalogue. Enter your own key to use it.

## 1.3.1

- Provider presets for **Venice AI** (`venice-uncensored-1-2`, verified against the live
  model list) and **Mordiem** (base URL only; its catalogue needs an account to read).
- Repository made public, `v1.3.1` release published.

## 1.3.0

- **Cloud AI now ships empty.** No default provider, no default model. Nothing is contacted
  until the user chooses one. Removes the publisher-run gateway as an implicit default.
- **Provider presets** in Settings: OpenAI, OpenRouter, Groq, DeepSeek, Together AI, Mistral,
  Venice AI, Mordiem and local Ollama, each filling in a base URL and, where it is public,
  a model id.
- Clear guidance that a ChatGPT Plus/Pro subscription is **not** API access.
- README rewritten for GitHub discovery: install paths, provider setup, data handling,
  and the OpenAI subscription-vs-API distinction.
- Adds `CONTRIBUTING.md`, `SECURITY.md`, issue templates and in-repo screenshots.

## 1.2.3

- **My replies** view: every comment and reply you wrote on the video, with the comment each
  reply answers. Needs no judging; hides the answer-filter chips and sort control.
- MIT `LICENSE` added.
- Cleaner store/build ZIP (no tests, no metadata).

## 1.2.2

- Draggable panel, least-liked sort, reaction detection fixes, more reliable reply tracking.

## 1.1.0

- Panel, judgement labels, reply queue, drafts, likes and creator hearts, Shorts support,
  optional OpenAI-compatible provider.

## 1.0.0

- First packaged build.
