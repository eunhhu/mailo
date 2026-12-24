<div align="center">

# Mailo

**A self-hosted mail pipeline for development and sales teams.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-F9F1E1?logo=bun&logoColor=black)](https://bun.sh/)
[![Elysia](https://img.shields.io/badge/server-Elysia-8B5CF6)](https://elysiajs.com/)
[![SolidJS](https://img.shields.io/badge/frontend-SolidJS-2C4F7C?logo=solid&logoColor=white)](https://www.solidjs.com/)
[![SQLite](https://img.shields.io/badge/store-SQLite-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)

</div>

Upload a CSV of names and addresses, write `hello, {Name}...`, check every row, and send it through the provider you connected. The same pipeline carries follow-up sequences and transactional mail from your own services. It runs as one process with one SQLite file.

The interface is in Korean.

**Status:** Prototype. No adapter has been run against a live provider account yet: the Resend flow was tested end to end against a stand-in for its API, the others only against hand-written responses. Send a small list to yourself before a real one.

## Quick start

Requires Bun 1.4+.

```bash
bun install
cd frontend && bun install && bun run build && cd ..
bun start
```

The server prints a setup link on its first run. Open it to create the account, then:

1. **발송 서비스** → Resend → paste an API key. The key is checked before it is saved.
2. **발신 주소** → pick a verified domain and type the handle in front of it.
3. **CSV로 발송** → upload the list, confirm the columns, write the mail, and send.

There are no environment variables for mail. Provider keys, senders, limits and the public URL are registered inside the app; secrets are encrypted at rest and never shown again.

## Sending a list

```csv
Name,Email,직책
홍길동,hong@company.com,팀장
Jane Doe,jane@company.com,
```

- Any column becomes a variable: `{Name}`, `{직책}`. `{직책|담당자}` supplies a fallback for empty cells.
- UTF-8 and EUC-KR files are read. People can also be typed in or picked from the address book.
- The confirmation step shows which column went where, a preview per person, and who is left out and why (bad address, duplicate, opted out, empty variable). Nothing is sent before that step.
- **Spacing:** with no gap, mail goes out in batches at the provider's speed. With a gap of 10 seconds or 3 minutes, it goes out one at a time, optionally with some variation. The gap can be changed while a send is running.
- **Queue:** a new list on the same service waits for the ones ahead of it and starts by itself. Lists on different services run side by side.

## Providers

| Provider | Batch | Safe to retry | Delivery events |
|---|---|---|---|
| Resend | 100 per request, 5 requests/s | yes | webhook |
| Amazon SES, Mailgun, SendGrid, Cloudflare Email, Postmark | – | no | webhook |
| SMTP (Gmail with an app password, any relay) | – | no | – |
| Practice sandbox | simulated | yes | simulated |

An attempt is recorded before each request. If the answer is lost, providers with idempotency keys are asked again with the same key. For the others the mail is marked **확인 필요** and is not resent, because it may already have gone out.

Adding a provider takes one file in `src/providers/` and a line in `registry.ts`. The connection form is generated from it.

### Cold email

Several providers forbid cold outreach; [Resend's terms](https://resend.com/legal/acceptable-use) do so explicitly. Cold mail is therefore off for those connections until you confirm that you have a separate agreement. Recipient consent, labelling and opt-out rules remain your responsibility.

## What else is in it

- **Routing:** rules by mail type, recipient mailbox provider, domain, sender or tag; in order, by weight, or balanced. A simulator shows where a mail would go.
- **Sequences:** follow-ups after a delay, in the same thread, with variants; they stop on a reply or an opt-out.
- **Protection:** daily caps, warm-up, sending hours, one-click unsubscribe, a suppression list, and an automatic pause when bounces or complaints climb.
- **Replies:** an IMAP mailbox per sender. It is only read; nothing is deleted or marked.
- **API:** `POST /v1/messages` with an API key and an `Idempotency-Key` header. Examples are on the **개발자** page.

## Deployment

```bash
bun run build     # frontend/dist and ./mailo-server
```

Copy `mailo-server` and `frontend/dist/` to the server, keeping the relative path, and adapt `systemd/webmail.service`. Put a TLS proxy in front, then enter the public `https://` address under **설정**.

The public address is needed for one-click unsubscribe, delivery and bounce events, and open or click tracking. Without it, opt-out requests arrive as mail to the sender's address, and Mailo cannot see bounces, so the automatic pause has nothing to act on.

| Variable | Default | Purpose |
|---|---|---|
| `PORT`, `HOST` | `8380`, `127.0.0.1` | Listener |
| `MAILO_DATA_DIR` | `./data` | `mailo.db` and `master.key` |
| `MAILO_DIST_DIR` | `./frontend/dist` | Built web app |
| `MAILO_MASTER_KEY` | generated | Encryption secret, instead of `master.key` |

Back up the whole data directory. Without `master.key` the stored provider keys cannot be read. Run a single instance per database.

Forgotten password: `./mailo-server reset-password <username> <new-password>` (or `bun start reset-password …`).

## Development

```bash
bun run dev                    # server with --watch
cd frontend && bun run dev     # Vite, proxying to the server
bun test
bun run lint && bun run typecheck
```

```
src/core/        queue, dispatcher, router, sequencer, campaigns, suppression
src/providers/   one adapter per provider
src/routes/      app API, public API (v1), webhooks, unsubscribe and tracking
src/shared/      types, CSV parsing and time zones, used by both sides
frontend/        SolidJS app
```

Earlier versions of this repository were a Gmail webmail client. That code is in the history up to `3df89d7`; its PostgreSQL data is not migrated.

## License

[MIT](LICENSE)
