<div align="center">

# Mailo

**A self-hosted, single-user Gmail webmail client.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-F9F1E1?logo=bun&logoColor=black)](https://bun.sh/)
[![Elysia](https://img.shields.io/badge/server-Elysia-8B5CF6)](https://elysiajs.com/)
[![SolidJS](https://img.shields.io/badge/frontend-SolidJS-2C4F7C?logo=solid&logoColor=white)](https://www.solidjs.com/)
[![Postgres](https://img.shields.io/badge/store-Postgres-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)

</div>

Mailo is a lightweight webmail UI for one Gmail account, for people who want a minimal, keyboard-driven inbox they can run on their own server. It signs in with Google OAuth2, keeps the tokens encrypted in PostgreSQL, and proxies the Gmail API through a small Bun/Elysia backend.

**Status:** Prototype. Reading, searching, triaging, and plain-text sending work; HTML compose, attachments, drafts, push notifications, and multi-user support are not implemented.

## Features

- Inbox, Starred, Sent, Archive, Spam, Trash, and All Mail views
- Server-side search using Gmail's own query syntax
- Message view in a sandboxed iframe (`srcdoc`, no `allow-scripts`) with auto-resize
- Plain-text compose via `gmail.send`
- Batch actions: archive, trash/untrash, spam/unspam, star/unstar, read/unread, move to inbox, permanent delete
- Keyboard shortcuts (`j`/`k`, `e`, `#`, `/`, …), mobile swipe gestures, long-press multi-select, toasts
- App-password gate in front of the OAuth flow, so a public deployment still needs a shared secret to start a session
- OAuth `state` cookie check on callback; tokens encrypted at rest with AES-256-GCM
- Per-session rate limiting (60 requests / 60 s on message routes, 5 / 60 s on the password gate)

## How it works

- `src/index.ts` boots an Elysia server, mounts `/auth` and `/api/messages`, and serves the built SPA from `frontend/dist/`.
- `src/auth/` handles the Google OAuth2 flow (`google-oauth.ts`), session middleware, the in-memory rate limiter, and `token-manager.ts`, which encrypts/decrypts refresh and access tokens with a key derived from `SESSION_SECRET` (SHA-256).
- `src/db/` holds the `postgres` client and the schema applied by `bun run setup-db`.
- `src/gmail/client.ts` wraps the Gmail REST API (list, get with base64url body decoding, send, label modifications, delete).
- `frontend/` is a SolidJS single-page app (Vite) with routes for the inbox list, message detail, and compose, plus an in-memory list/detail cache so re-entering a folder is instant.

## Tech stack

- Runtime/Language: Bun, TypeScript
- Backend: Elysia, `@elysiajs/cors`, `postgres`
- Frontend: SolidJS, `@solidjs/router`, `@motionone/solid`, Vite
- Storage: PostgreSQL 17 (docker-compose for local development)
- Infra/Tooling: Biome (lint/format), GitHub Actions CI (`.github/workflows/ci.yml`), systemd unit, `bun build --compile` single binary

## Getting started

### Requirements

- Bun 1.2+
- Docker (for the local PostgreSQL container) or an existing PostgreSQL instance
- A Google Cloud project with the Gmail API enabled and an OAuth 2.0 "Web application" client whose authorized redirect URI is `<BASE_URL>/auth/callback` (for local development: `http://localhost:8380/auth/callback`)

### Install

```bash
cp .env.example .env        # fill in Google client, APP_PASSWORD, SESSION_SECRET, BASE_URL
openssl rand -hex 32        # use the output as SESSION_SECRET
docker compose up -d        # PostgreSQL 17 on localhost:5433
bun install
cd frontend && bun install && cd ..
bun run setup-db            # applies src/db/schema.ts
```

### Run

Development (two terminals):

```bash
bun run dev                 # backend with --watch on src/
cd frontend && bun run dev  # Vite dev server on http://localhost:5173
```

Open the frontend, enter the `APP_PASSWORD`, then sign in with Google.

Production:

```bash
bun run build               # builds frontend/dist and compiles ./mailo-server
```

Deploy `mailo-server`, `frontend/dist/`, and `.env` to the directory referenced by `systemd/webmail.service`, then enable the unit.

Other scripts: `bun run lint`, `bun run lint:fix`, `bun run typecheck`.

## Project structure

```
src/
  index.ts        Elysia app, static serving, route mounting
  config.ts       environment variable loading/validation
  auth/           Google OAuth2, session middleware, rate limiter, token encryption
  db/             postgres client and schema
  gmail/          Gmail API client and types
  routes/         /auth and /api/messages handlers
frontend/         SolidJS + Vite single-page app
scripts/          build.sh (frontend build + bun compile), setup-db.ts
systemd/          webmail.service unit for production
docker-compose.yml  local PostgreSQL 17
```

## Configuration

Read by `src/config.ts` (see `.env.example`):

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | yes | Google OAuth client |
| `APP_PASSWORD` | yes | Shared password that gates the login page |
| `SESSION_SECRET` | yes | Cookie signing secret and AES-256-GCM key material; use ≥ 32 random bytes |
| `BASE_URL` | yes | Public URL; `https://` enables `Secure` cookies |
| `MAIL_FROM` | no | Override the `From` address when sending (defaults to the signed-in account) |
| `PORT`, `HOST` | no | Listener address (defaults `8380`, `0.0.0.0`) |

## API surface

All `/api/messages` routes require a session cookie.

| Method & path | Action |
|---|---|
| `GET /api/messages` | List messages (`q` = Gmail search query, `maxResults`) |
| `GET /api/messages/:id` | Fetch a message with decoded body |
| `POST /api/messages/send` | Send plain-text mail (`to`, `subject`, `body`) |
| `POST /api/messages/:id/archive`, `trash`, `untrash`, `spam`, `unspam`, `star`, `unstar`, `read`, `unread`, `move-to-inbox` | Label modifications |
| `POST /api/messages/:id/delete` | Permanent delete |
| `POST /auth/password` | Verify `APP_PASSWORD`, set gate cookie |
| `GET /auth/login`, `GET /auth/callback` | Google OAuth2 flow with `state` verification |
| `POST /auth/logout`, `GET /auth/me` | Session end / current user |

## Known limitations

- Single-user by design: tokens are stored for the most recently signed-in Google account.
- Plain-text sending only; no HTML compose, attachments, or drafts.
- No push notifications; lists refresh on navigation.
- The password-gate rate limiter keys on `x-forwarded-for` / `x-real-ip`; run behind a trusted reverse proxy that sets those headers.

## License

[MIT](LICENSE)
