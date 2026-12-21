# Drishyam: notes for Claude

Video management + smart-camera platform. Backend = Express (`backend/`),
frontend = React/Vite (`frontend/`), AI = FastAPI (`ai/face-service`, plus
`ai/head-count`, `ai/activity-monitor`, `ai/zone-guard`), media = MediaMTX
(`media/stream-service`). Everything runs with `docker compose`. Start with
`README.md` and `docs/dev/00-getting-started.md`.

## Deployment rules (always apply)

- **This machine is the TESTING server**, public at `<testing URL>`
  through a Cloudflare Tunnel (no site password, by the maintainer's choice; Tailscale
  Funnel was turned off on 2026-11-24). Its checkout
  (`/home/systools-pc/Desktop/Projects/Drishyamm`) is auto-deployed from `main`.
  Production (demo.indyatools.com, another machine) deploys only from the `production`
  branch via `deploy-production.yml`, after approval. Runbook: `deploy/production/README.md`.
- **Code reaches a server only through GitHub + the pipeline.** No hand edits on
  servers, no direct pushes to `main`/`production`. Branch → PR → merge → auto-deploy.
- Never commit secrets (`.env*` except examples, `deploy/cloudflared/credentials/*`, tokens, keys).
- Ask before destructive actions (reset --hard, deleting volumes/files, dropping DBs,
  stopping the stack, force-push). Never change production by hand: only through the pipeline.
- Deploy / verify / rollback runbook: skill `drishyam-deploy`.
  CI/CD setup status and open decisions: skill `drishyam-cicd-setup`.
  Human docs: `docs/DEPLOYMENT.md`.
- Never rename compose **service** names; code and env depend on them.

## Backend validation

- A **new** Express route that takes a body or query gets a Joi schema in
  `backend/src/validations/<domain>.validation.js`, wired as `validate(schema)` in the
  route (see `auth.routes.js`). State the allowed values — `.valid('low','high')` — not
  just the types: a value nothing rejects gets stored and read as wrong behaviour later.
  Do **not** retrofit existing routes; a schema stricter than what the frontend already
  sends turns a working request into a 400.

## Explaining every change (always apply)

The people who own this repo direct the work by prompt rather than typing the code, and
have to defend the result out loud — in interviews, reviews and demos. So **every change
ends with a short brief in plain language**, in this order:

1. **What changed** — one sentence, then the files.
2. **Why** — the defect or need as a user-visible symptom, not as code.
3. **How** — the mechanism and where it sits in the flow: which layer, which function,
   what it reads and what it writes.
4. **What else was possible** — the 2–3 real alternatives, each with the concrete reason
   it lost (a race, an irreversible migration, a 400 on requests the frontend already
   sends, cost). "It was worse" is not defensible and does not count.
5. **What it does not handle** — the known gaps, and what would break it.
6. **If they ask** — the 2–3 questions a reviewer will push on, with the answers.

Write it for the person who will repeat it, not for the next agent: no "see the diff", no
internal ids, and define any term the first time it appears. If the brief could not be
said out loud by someone who did not type the code, it is not finished.
