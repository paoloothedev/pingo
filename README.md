# Pingo

<img src="client/public/brand/pingo-192.png" width="72" height="72" alt="Pingo logo" />

**Open-source outreach CRM with built-in AI.** Find businesses on Google Maps, see which ones are worth contacting, write each
one a personal message, send over WhatsApp with anti-ban protection, and let the AI sort the replies into "interested",
"question", "not now"… with a follow-up task for each. Self-hosted, one process, SQLite.

![Dashboard](docs/screenshots/dashboard.png)

## Install Pingo on your phone or desktop

Open your Pingo server over HTTPS. In Chrome or Edge, choose **Install Pingo** when offered in the app or browser menu. On iPhone and iPad, open Pingo in Safari and tap **Share → Add to Home Screen**. The home-screen icon opens Pingo in its own window.

Pingo needs a connection to your server for CRM data. If the connection drops, a public offline screen explains how to reconnect. See the [brand identity guide](BRAND.md) for logo files, colors, and typography.

## Features

- **Google Maps scraper:** search by keyword and location, then add the results to your contacts automatically or review them first.
- **Lead score and "ready to contact":** every contact gets a 0–100 score from facts (on WhatsApp, website, Google rating and
  reviews, email, past replies, optional AI fit) with the reasons shown. Sort by it, filter by it, and let campaigns pick the best
  contacts first. "Check WhatsApp" looks numbers up without sending anything.
- **WhatsApp campaigns:** send now or schedule, untick anyone in a review step before sending, and open any broadcast to see who
  got it, who replied and exactly what they received.
- **Follow-up sequences:** a first message plus follow-ups a few days apart that stop the moment someone replies.
- **Anti-ban engine:** conservative by default: at most 15 first messages a day and 3 an hour, 4–12 minutes apart, 10:00–19:00
  in the recipient's timezone (no Fridays for Saudi numbers), a slow warm-up (3 a day, +2 every 3 days), every number checked
  on WhatsApp before a first message, and content checks that refuse look-alike messages (same opening or closing, repeated
  texts) and rotate the opt-out line. Outreach can pause for 48 h when delivery drops below 75% across a fresh sample
  of at least 20 first messages, two broadcast sends fail in a row, or someone complains. Low reply rates are informational. If WhatsApp logs the number out or restricts it,
  everything except replies to people who wrote in the last 24 h stops, followed by a week at 5 new chats a day.
- **WhatsApp inbox:** read and answer chats with your team. Every 1:1 message in and out is saved. Assign chats and mark them done.
- **Built-in AI:** detects available models, chats with you using workspace instructions, drafts WhatsApp replies,
  labels inbound messages, scores contact fit, and summarizes your day. Optional WhatsApp auto-replies can answer new
  messages using your saved business information.
- **AI assistants over MCP:** connect any MCP client (desktop chat apps, coding agents, automation tools) with a full or read-only
  token. It works with your permissions and asks before sending anything.
- **CRM basics:** contacts, companies and deals with Kanban pipelines, tasks and a timeline of notes, calls and meetings, tags,
  stages, custom fields, duplicate merge, saved views and global search (Ctrl K).
- **Workspaces and team accounts:** separate data per client business (agency mode), roles and permissions, audit log, backup and restore.

| | |
|---|---|
| ![Contacts with lead scores](docs/screenshots/contacts.png) | ![Inbox with AI labels](docs/screenshots/inbox-dark.png) |
| ![Contact page](docs/screenshots/contact.png) | ![AI settings](docs/screenshots/ai-settings.png) |

> **WhatsApp risk:** sending uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial WhatsApp Web client, which
> is against WhatsApp's terms. The anti-ban engine lowers the risk of a ban but cannot remove it. Use a number you can afford to
> lose, only message people you have a legitimate reason to contact, and respect opt-outs (Pingo records them automatically).

## Quick start

You need [Docker](https://docs.docker.com/get-docker/). Then:

```bash
curl -O https://raw.githubusercontent.com/paoloothedev/pingo/main/docker-compose.yml
docker compose up -d
```

Open **http://localhost:3001**. The setup wizard creates your admin account and first workspace, and a short tour shows you
around. There is no default password.

Your data lives in a Docker volume (`pingo-data`), so it survives restarts and updates.

### Updating

```bash
docker compose pull
docker compose up -d
```

Database changes run automatically on start. Back up first (Settings → Backup, or copy the volume).

### Configuration

Create a `.env` file next to `docker-compose.yml`. Every setting is optional; [.env.example](.env.example) lists them all with
what they do. The usual one:

```
PINGO_PORT=8080
```

### Build it yourself

```bash
git clone https://github.com/paoloothedev/pingo.git
cd pingo
docker compose up -d --build
```

### Without Docker

Requires [Node.js](https://nodejs.org/) 18 to 22. Node 24 is not supported yet because of the SQLite driver.

```bash
git clone https://github.com/paoloothedev/pingo.git
cd pingo
npm run setup
npx --prefix server playwright install chromium
npm run build
npm start
```

## Getting started in the app

1. **Settings → WhatsApp:** scan the QR code with the phone of the number you will send from. New numbers warm up slowly.
2. **Maps Scraper:** search for the businesses you want ("cafes in Riyadh"). Results go straight into Contacts.
3. **Contacts:** sort by score, filter by "Ready to contact", and select the ones you want.
4. **Settings → AI** (optional): add your API key and describe your business, then use "AI: write messages" on the selection.
5. **Campaigns:** send a broadcast or start a follow-up sequence. Review the list, check the estimate, send.
6. **Inbox and Tasks:** replies arrive labelled, with a follow-up task for the interesting ones.

## Task reminders

In **Tasks**, set a due date and time and choose **Enable notifications** on each device and workspace that should receive reminders. Pingo sends a reminder when an assigned task becomes due, including while the app is closed on supported devices. On iPhone and iPad, add the app to the Home Screen before enabling reminders. On other devices, use the HTTPS address in a browser that supports Web Push.

## Built-in AI

Open **Settings → AI** to connect a provider, set assistant instructions, and open **Assistant chat**. Available models
appear when the connection can list them. You can enter a model manually for compatible providers with no model catalog.

To use an eligible ChatGPT plan, open your local installation at `http://127.0.0.1:<port>`, sign into Pingo, choose
**ChatGPT plan**, and select **Continue with ChatGPT**. Approve plan usage with OpenAI to make ChatGPT the workspace’s
AI provider. Manage usage or revoke access in [ChatGPT settings](https://chatgpt.com/settings/usage).
The connection uses the [official open-source sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source).
The server keeps authorization credentials in a protected `.chatgpt` directory beside the database. For a self-hosted
VM, you can use an SSH local port forward to your Pingo server. Keep the `127.0.0.1` address in the browser for sign-in.

To enable automatic WhatsApp replies, first add your business hours, services, and other answers in **Your business**.
Set the assistant tone or language in **Assistant instructions**, then enable **Automatically answer new WhatsApp messages**
and save. The inbox labels these messages as AI auto-replies. The workspace can also keep using the inbox’s draft button.

## Connect an AI assistant (MCP)

In Pingo go to **Settings → AI assistants (MCP)** and create a token (full access, or read-only). Add Pingo to your MCP
client with the server URL `https://your-pingo/mcp` and the header `Authorization: Bearer <token>`; the page shows a
ready-made config. For clients that only take a URL there is a link form with the token inside it: treat that link like a
password. Revoke tokens from the same page.

The assistant gets tools for contacts and scores, Maps scraping, messages, campaigns, broadcasts (with a dry run), sequences,
the inbox, tasks, notes and deals. Tools that send real messages require an explicit confirmation.

## Going public

Put Pingo behind HTTPS, for example with a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/).
Failed logins are rate limited, session cookies are marked `Secure` over HTTPS, and an account that still uses a default
password can do nothing until it is changed.

## Tech stack

- **Frontend:** React 18, Vite, Tailwind CSS, Framer Motion, Phosphor Icons
- **Backend:** Node.js, Express, better-sqlite3, Socket.IO, an in-process job queue
- **WhatsApp:** Baileys (unofficial WhatsApp Web API)
- **Scraper:** Playwright
- **AI:** Anthropic SDK or any OpenAI-compatible HTTP API; Model Context Protocol server for external assistants

## Project structure

```
pingo/
├── client/src/
│   ├── App.jsx, api.js         # routing; every HTTP call to the server
│   └── components/             # one file per page or modal
├── server/
│   ├── index.js                # Express app and routers
│   ├── routes/                 # one router per resource
│   ├── lib/                    # scoring, anti-ban rules, AI, sequences, inbox, backup…
│   ├── migrations/             # numbered schema migrations, run on start
│   ├── whatsapp.js             # one Baileys connection per workspace
│   ├── gmaps/                  # Google Maps scraper and import
│   ├── mcp.js                  # MCP endpoint for AI assistants
│   └── test/                   # node --test suites
├── docs/                       # architecture reference, screenshots
├── scripts/                    # screenshot tools
├── Dockerfile, docker-compose.yml
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tests

```bash
npm test --prefix server
```

Each test file starts a real server on a random port with a throwaway database; nothing touches WhatsApp or a real AI service.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it has the few rules that keep workspaces isolated and
WhatsApp numbers safe.

## License

[MIT](LICENSE)

## Author

Built by [PaoloTheDev](https://paoloothedev.com)

## Support

If you find Pingo useful, consider supporting the project:

[![Donate via PayPal](https://img.shields.io/badge/Donate-PayPal-blue.svg)](https://paypal.me/youssef.mohamad.abdallah)
