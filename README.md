# Client folders + assistant

A working version of the first screen of the mock-up: pick a client, browse its folder, open
files beside the chat, ask questions with cited answers, and have the assistant propose edits
to spreadsheets, Word documents and PDF forms that you accept before anything changes.

The brief is in [ASSIGNMENT.md](ASSIGNMENT.md), the call is in [MEETING.md](MEETING.md), and
what works and what doesn't is in [NOTES.md](NOTES.md).

## Run it locally

You need Node 20 or later.

```sh
export ANTHROPIC_API_KEY=sk-ant-...   # your key; never commit it
npm install && npm start             # http://localhost:3000
```

The assistant uses Claude through the Anthropic API and reads the key from the
**`ANTHROPIC_API_KEY`** environment variable. You can also put it in a git-ignored `.env`
file in the project root (see `.env.example`). Without a key, browsing, viewing, uploading
and editing still work; only the chat is off.

| Variable | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes, for the assistant | Anthropic API key. Read on the server only; never sent to the browser. |
| `STORAGE_DIR` | no (default `./storage`) | Where client folders, chats, notes and proposals are kept. |
| `APP_PASSWORD` | no | Puts the whole app behind a password (HTTP basic auth, any user name). |
| `PORT` | no (default 3000) | HTTP port. |
| `CHAT_LIMIT_PER_VISITOR` / `CHAT_LIMIT_WINDOW_MIN` | no (30 per 10 min) | Questions one visitor can ask in the window. |
| `CHAT_LIMIT_PER_DAY` | no (300) | Questions per day for the whole app, kept across restarts. Caps the AI bill. |
| `CHAT_MAX_CONCURRENT` | no (3) | Answers worked on at once; extra requests are asked to retry. |
| `CLAUDE_MODEL` | no (default `claude-sonnet-5-5`) | Model ID, e.g. `claude-opus-5-5` for the most capable model. |

### Optional: OpenAI instead of Claude

The brief asks for Claude through the Anthropic API, and that is the default. To run the
assistant on OpenAI instead, set `AI_PROVIDER=openai`, `OPENAI_API_KEY` and `OPENAI_MODEL`
(any current model that supports structured outputs). OpenAI has no equivalent of Anthropic's
document citations, so this path uses the same structured-JSON reply format as the test mode
below: answer pieces that point at numbered blocks, checked by the server before highlighting.

### Local test mode without an API key

For local testing only, the assistant can run through the Claude Code CLI using your own
Claude Code login instead of an API key:

```sh
CLAUDE_PROVIDER=cli npm start
```

The CLI runs with no tools (scan transcription gets Read access to a temp folder holding only
that image), no settings and no MCP servers. The CLI has no API citations or tool calls, so
this mode asks for structured JSON that carries the same information. The top bar shows
"Local test mode". Don't use it for the deployed app, where the brief requires the API key.

On first start the three folders in `data/clients/` are copied into `STORAGE_DIR`. From then on
everything (uploads, edits, filled forms, chat history, client notes) lives there and survives
restarts. To start again from the original files, stop the app and delete `storage/`.

## Deploy (Railway)

1. On railway.com: **New project → Deploy from GitHub repo** → pick this repo.
   Railway detects Node, runs `npm install` (which also installs `backend/`) and `npm start`.
2. **Add a volume** to the service, mounted at `/data`.
3. **Variables:** `STORAGE_DIR=/data`, the AI key (`ANTHROPIC_API_KEY`, or for OpenAI:
   `AI_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`), and `APP_PASSWORD` for a public link.
   Railway sets `PORT` itself.
4. **Settings → Networking → Generate domain.** Health check: `/health` (works behind the password).

On first start the app copies `data/clients/` onto the volume; after that, uploads and edits
live on the volume and survive redeploys. Without a volume the app runs, but loses changes on
every redeploy. Railway was chosen over Vercel because the app needs a persistent disk and
answers can take longer than serverless time limits.

## Layout

```
backend/            Node + Express API (its own package.json)
  src/index.js        routes; every route is scoped to one client's folder
  src/storage.js      storage, seeding, path checks (the wall between clients), history
  src/library.js      turns each file into citable chunks (paragraphs, sheet rows, PDF lines)
  src/assistant.js    Claude call: system prompt, documents with citations, tools
  src/proposals.js    propose -> preview -> accept/reject for xlsx, docx and PDF forms
  src/history.js      version history: change log + periodic snapshots, rebuild/restore
  src/cli.js          local test mode through the Claude Code CLI
  src/vision.js       one-off transcription of scans/photos
  src/formats/        docx.js (edit in place), xlsx.js (ExcelJS + HyperFormula), pdf.js
frontend/           static HTML/CSS/JS, no build step (pdf.js is served by the backend)
  app.js              layout from the mock-up: chat list, chat + composer, right pane views
  viewer.js           PDF / Word / Excel / image viewers, highlights, editing, history
  files.js            the client folder (Finder list view), upload, move, rename
data/clients/       the original folders (seed data, never modified)
```
