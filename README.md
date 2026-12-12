# J.A.R.V.I.S

![JARVIS dashboard](docs/dashboard-preview.png)

A personal AI assistant with a holographic, sci‑fi dashboard. The interface is built from real components: an animated canvas core, glass panels and live status. Every number and indicator on it comes from the backend.

## Features

| Area | What it does |
|---|---|
| **Dashboard** | Animated AI core with listening, thinking and speaking states. Live system status, quick actions, the conversation, active agent tasks, recent activity and a connection bar. |
| **AI Chat** | Streaming replies from OpenAI, Anthropic or Gemini, with conversation history, file and image attachments, optional web grounding, Markdown with code highlighting, copy buttons and stop generation. |
| **Voice Assistant** | Browser speech recognition and synthesis. The core's waveform follows the live microphone signal. Conversation mode keeps listening after each reply. |
| **Memory** | Long‑term facts that are added to every system prompt. Each one can be turned on or off. |
| **Agents & Tasks** | Background agents for web research (search, then read the sources, then write a cited brief), document generation and file summaries. Each task shows progress and its execution history, and can be cancelled. |
| **Documents** | Upload, preview, download and delete files. Agent output is saved here. Any file can be attached to a chat. |
| **Internet & Research** | Live web search through DuckDuckGo (no key needed), or Tavily or Brave if you add a key. |
| **Calendar** | A month view with event create, edit and delete. Events are stored in SQLite. |
| **Integrations** | Add API keys, see a live connection test with latency, pick a model from the provider's own model list and choose the active provider. |
| **Settings / Security / Logs** | Your profile and persona, voice options, optional access token, data purge controls and a live system log. |

### How "real" is enforced

- Provider status comes from calling each provider's *list models* endpoint every 2 minutes, and right away when a key changes.
- Internet status comes from real HTTP probes. Web search status comes from a real test query.
- Token usage is read from the provider's own usage fields in each streamed response and stored in the database.
- Memory figures are the Node process's RSS and heap plus the operating system's memory.
- Database status is a timed `SELECT 1` against SQLite.
- The voice engine status reflects the browser's speech API support and the microphone permission.
- Changes are pushed to the UI over Server‑Sent Events, so the dashboard updates without a reload.

## Quick start

Requires **Node.js 22.19+** (it uses the built‑in `node:sqlite`).

```bash
npm install
npm start            # http://127.0.0.1:3000
```

Then open **Integrations** and paste at least one API key. You can also set keys as environment variables:

```bash
OPENAI_API_KEY=...  ANTHROPIC_API_KEY=...  GEMINI_API_KEY=...  npm start
```

Voice input needs a browser that supports the Web Speech API (Chrome or Edge), and the page must be served from `localhost` or over HTTPS.

## Deploy on Render (works from an iPad)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/yassinezakkar2014-sudo/jarvis-)

1. Click the button, sign in to Render (a GitHub account works) and press **Apply**.
2. When the deploy is done, open the service's **Environment** tab and copy the generated `JARVIS_ACCESS_TOKEN`.
3. Open the `https://jarvis-xxxx.onrender.com` URL. Paste the token to unlock, then add an API key in **Integrations**.

On the free plan:
- The service sleeps after 15 minutes without traffic. The first visit after that takes about a minute.
- The disk is wiped on every redeploy or restart. That erases conversations, memories, documents, and keys entered in the app. To keep keys, set them as environment variables in Render. To keep everything, attach a Render Disk (paid) and set `JARVIS_DATA_DIR` to its mount path.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Where the server listens. By default only this machine can reach it. |
| `JARVIS_ACCESS_TOKEN` | – | If set, every API call needs this token. The UI shows a sign‑in prompt. |
| `JARVIS_DATA_DIR` | `./data` | Location of the SQLite database and uploaded files. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | – | Provider keys. Keys saved in the UI take precedence. |
| `TAVILY_API_KEY`, `BRAVE_API_KEY` | – | Optional search engines. Without them, DuckDuckGo is used. |
| `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GEMINI_BASE_URL` | official APIs | Point a provider at a compatible gateway or proxy. |
| `HTTPS_PROXY` / `NO_PROXY` | – | Outbound HTTP proxy support. |

API keys are kept only on the server and are only ever shown masked.

## Development

```bash
npm run dev   # restarts on file changes
npm test      # end-to-end API tests against a local fake provider
```

The project layout is:

- `server/`: Express API, provider streaming adapters, status monitor, task runner and SQLite schema.
- `public/`: the no‑build frontend (ES modules). Inside `public/js/`:
  - `core.js`: the canvas AI core.
  - `voice.js`: the speech engine.
  - `session.js`: the shared chat session.
  - `views/`: one module per page.
