# 🐻 BearTrapBot

Event reminders for a **Kingshot** alliance. The events your alliance already runs
are there when the bot arrives — Bear Trap, Swordland Showdown, the KvK events and
the rest — so setting up means answering what only your server knows, not building
a list from nothing. For the times a vote decides on the day, the bot asks your
officers and tells your members the moment they answer.

It also tracks Kingshot gift codes and your members' accounts.

**All times are UTC.** Everything the bot shows and everything you type is UTC.

- **New server?** Invite the bot, then run **`/setup`**. It asks for one thing at a
  time and tells you when nothing is left.
- **Want the full picture in Discord?** Run **`/help`** — it explains every command
  and every part of the bot, and its figures are read from the live catalog.

---

## 🚀 Setting up a server

1. Invite the bot ([link below](#-invite-the-bot-to-your-server)).
2. Run **`/setup`**. It walks through what this server still needs, in the order
   things stop working without it: where reminders go, which week of the rotation
   this is, the Bear Trap anchor, and any times that are yours to give.
3. Members run **`/register`**, then **`/redeem`** to use a gift code.

That is usually all. **`/config`** holds the same settings if you would rather set
them directly, and always names what is still missing — both routes write the same
thing.

You need the **Manage Server** permission for `/setup` and `/config`.

---

## 📅 Where your events come from

**The standard Kingshot events** are added when the bot joins a server: the ones an
alliance coordinates, where one person missing it costs the group shared rewards.
Bear Trap, Swordland Showdown, Tri-Alliance Clash, Sanctuary & Fortress, King's
Castle, the two KvK events, Alliance Championship and Vikings Vengeance. `/config`
lists what your server actually has.

Some of them run at hours the game fixes, so they **start sending straight away**.
The rest wait until somebody gives them a time — and giving a phase a time is what
switches it on. There is no separate activate step anywhere in the bot.

**Your own events** go in through `/config` → **➕ Add Event**: daily, every N
hours, weekly or one-off, for anything your alliance runs itself.

**You can change your mind.** `/config` → **📚 Standard Events** adds the standard
list, and **removes it again** when you already have it, so trying it costs nothing.
Removing never touches an event you built yourself.

> **Already using the bot before this?** Your events are yours. A server that is
> already set up **keeps its own events and is never given the standard ones**. The
> 📚 button is there if you want them, and takes them away again if you don't.

---

## 📝 Times only your leaders know

Some events have no fixed hour — the alliance votes on it each round. Rather than
guess, the bot asks.

On the day, it posts a form in your **officer channel**. Anyone with **Manage
Server** can answer it, and **members are told immediately** in the reminder
channel, so they know which legion to register for while it still matters.

| Event | How often it asks |
|---|---|
| Swordland Showdown · Tri-Alliance Clash · Sanctuary & Fortress | **Every round** — the hour is voted on afresh each time |
| Vikings Vengeance | **Once.** Its hour is stable, so when it is in, the form stops coming back |

- **Sanctuary asks how many battles first** (up to 8), then the times — the count says
  which battles are *not* running this week, so nothing chases a time for a battle
  that is not happening. After the last battle it sends one summary to your officers
  with how long is left to collect each reward.
- **Correcting a time tells members again**; submitting the same time does not, so
  fixing a typo will not ping the server twice.
- **If nobody answers, those phases stay quiet** rather than firing at an hour
  nobody chose. `/config` and the daily summary keep naming what is still open.
- A form keeps its button, so a mistyped hour is corrected where it was typed.

---

## 🔄 The four-week rotation

The game runs a four-week cycle, and `/config` → **🔄 Rotation Week** tells the bot
which week this is. Without it, Swordland, King's Castle, the KvK events and Viking
never fire.

An event whose week this is not simply **waits for its own week** — it is not
missing. `/today` and `/config` both say so.

---

## 📊 Daily summary

A rundown of what is running today, posted to your reminder channel at **01:00,
08:00 and 14:00 UTC**. Some events are *windows* rather than moments — "vote
sometime in these two days" — and a window is named in the summary instead of
getting a reminder of its own.

`/config` → **📅 Daily Summary** changes those times (up to four a day), and
submitting it blank turns it off. Timed reminders are unaffected either way.

---

## 💬 Commands

`/setup` and `/config` need **Manage Server**; `/giftcode-status` does too.
Everything else is open to all members.

| Command | What it does |
|---|---|
| `/help` | What this bot can do, and how to set it up |
| `/setup` | Walk through what this server still needs, one thing at a time |
| `/config` | Events, channels and every other setting for this server |
| `/today` | Today's and tomorrow's reminders |
| `/register` | Register a Kingshot account |
| `/accounts` | List your registered accounts |
| `/edit-account` | Edit one of your accounts |
| `/remove-account` | Remove one of your accounts |
| `/giftcodes` | Discovered gift codes and their status |
| `/redeem` | Redeem a code on your accounts |
| `/giftcode-status` | Scanner statistics |

### The `/config` buttons that are not obvious

| Button | What it does |
|---|---|
| **📚 Standard Events** | Adds the standard list — and **removes** it when you already have it. Never touches events you added |
| **⏱️ Reminder Lead** | How many minutes ahead a reminder arrives (default 10). One event can differ, in **✏️ Edit Event** |
| **📅 Start Date** | The day events on a fixed cycle, like Bear Trap, count from |
| **🏷️ Role** | Who member reminders ping. Not one-way — the same screen has **↩️ Ping @everyone** |
| **🎖️ Officer Channel / Leaders Role** | Where officer forms and leader-only phases go. Without them, leader phases ping exactly as member ones do |
| **⚠️ Reset server** | Clears every channel, role and time, **deletes the events you added yourself**, and puts a fresh copy of the standard list back. Player accounts and gift codes survive. It confirms first, and lists all of this |

---

## 🎮 Kingshot accounts and gift codes

Each member can register several Kingshot accounts (up to **20** by default) and
redeem codes against them. The bot scans for new codes every **15 minutes**.

- **`/register player_id:123456789 kingdom:1234 name:Main`** — Player IDs are
  numbers only. A Player ID can belong to just one Discord account.
- **`/redeem code:ABC123`** then pick which accounts to use it on.
- **Your password is never asked for or stored** — only the Player ID and Kingdom.

> **Automatic redemption is unreliable today.** The Kingshot redemption site may
> present a CAPTCHA, in which case redeem manually at
> [ks-giftcode.centurygame.com](https://ks-giftcode.centurygame.com). A rewritten
> redemption engine is the next piece of work — see [docs/PHASES.md](docs/PHASES.md).

---

## 🛠️ Running your own instance

### Prerequisites

- **Node.js 24** (pinned in `.nvmrc`) — with [nvm](https://github.com/nvm-sh/nvm),
  run `nvm use` in the project folder.
- A Discord account and a server where you have **Manage Server**.

### Install

```bash
git clone <repo-url>
cd BearTrapBot-Fork
nvm use            # selects Node 24 from .nvmrc
npm install
```

### Create the bot and get a token

> 📖 Full step-by-step guide (portal settings, token handling, exact permissions,
> troubleshooting): [docs/DISCORD_SETUP.md](docs/DISCORD_SETUP.md)

1. [Discord Developer Portal](https://discord.com/developers/applications) →
   **New Application**.
2. **Bot** → under **Token**, **Reset Token** → **Copy**.
   ⚠️ Treat it like a password — never commit or share it.
3. Still on **Bot**, under **Privileged Gateway Intents**, leave **all three OFF**
   (Presence, Server Members, Message Content). This bot uses only the default
   `Guilds` intent.

### Configure `.env`

```
DC_TOKEN=your-bot-token-here
```

`.env` is gitignored. Copy `.env.example` to `.env` and fill in the placeholders —
it documents every optional setting, including `DATABASE_PATH`, the scan interval
and the ops webhook.

> **`DEV_GUILD_ID` is a testing-only setting.** While it is set, slash commands
> register in that **one** server and every other server keeps whatever was
> registered globally before — usually an older, shorter list. Leave it unset
> unless the bot lives in a single server.

### 🔗 Invite the bot to your server

Developer Portal → **OAuth2** → **URL Generator**.

**Scopes** — exactly these two:

- ✅ `bot`
- ✅ `applications.commands` *(required for the slash commands)*

**Bot Permissions:**

- ✅ View Channels
- ✅ Send Messages
- ✅ Embed Links *(panels, reminders and forms are embeds)*
- ✅ Mention Everyone *(reminders ping `@everyone` or a role)*

Leave everything else unchecked — do **not** grant Administrator.

Open the **Generated URL**, pick your server, **Authorize**.

### Run it

```bash
npm start          # node src/index.js
npm run dev        # auto-restart on file changes
```

On success:

```
✅ Logged in as YourBot#0000
🔧 Registered 11 global commands
```

> Global slash commands can take up to ~1 hour to appear the first time. The log
> line above confirms Discord accepted them.

### Checks

```bash
npm run check      # lint, format check and the full test suite
npm test
```

[docs/SMOKE-TEST.md](docs/SMOKE-TEST.md) is the manual pass against real Discord,
for the behaviour no test can settle.

---

## 💾 Data storage

Everything lives in one SQLite database, `data/bearbot.db` by default (set
`DATABASE_PATH` to move it). It is created on first start and migrated
automatically.

> **Want to look inside?** [docs/DATABASE.md](docs/DATABASE.md) covers opening the
> database, what every table holds, and a query per feature for checking that your
> data really saved.

| Table | Holds |
|---|---|
| `guilds` | Per-server settings: name, reminder and officer channels, mention and leaders roles, rotation anchor, interval start date, summary times, and where the `/config` panel lives |
| `events` | Each server's event phases, in panel order, with where each phase's time comes from |
| `reminder_fires` | One row per reminder sent, claimed before sending so a restart cannot repeat it |
| `accounts` | Registered Kingshot accounts. `player_id` is unique across all Discord users |
| `gift_codes` | Discovered codes with their source and status |
| `redeem_attempts` | One row per code and account: the result of each redemption |
| `meta` | Bookkeeping: the JSON import marker and the slash-command hash |

**Upgrading from the JSON version.** On first start, any existing `config.json`,
`data/players.json` and `data/giftcodes.json` are imported automatically and then
left untouched. To preview the import:

```bash
npm run db:import -- --dry-run
```

Back up with `sqlite3 data/bearbot.db ".backup 'data/backup.db'"`, which is safe
even while the bot is running.

---

## 🩺 Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Bot stays offline, or `Login failed` | Wrong or empty `DC_TOKEN` in `.env` |
| **No** slash commands appear | The invite lacked the `applications.commands` scope — re-invite with the URL above |
| **Some** commands appear but not all | A scope mismatch. If `DEV_GUILD_ID` is set, only that server has the current list — unset it and restart. If a server was once a `DEV_GUILD_ID`, its own commands shadow the global ones: run `npm run commands:clear -- <serverId>` once |
| A command change hasn't appeared | Global registration can take up to an hour. `npm run commands:deploy` forces a re-register |
| Reminders aren't posted | The bot's role lacks **View Channel**, **Send Messages**, **Embed Links** or **Mention Everyone** in that channel. `/config` flags channels it cannot use |
| Reminder posted but nobody pinged | The bot lacks **Mention Everyone**, or a channel override denies it |
| An event never fires | It may be waiting on a time, or on the rotation week. `/config` lists both under **⏰ Needs a time** |
| "You need the Manage Server permission" | Expected for `/setup`, `/config` and `/giftcode-status` |
| Can't register an account | That Player ID is already registered to another Discord account, or you have hit the 20-account limit |
| Missing modules | `npm install` again |

---

## 📈 Scaling to 1,000 Discord servers

SQLite handles a single bot instance safely: writes are transactional and one
account's redemption no longer rewrites every stored code. It is still a
single-file, single-host database, so several bot instances cannot share it.

Before targeting 1,000 servers, the production structure should include:

- A networked database such as PostgreSQL (the repositories in
  `src/storage/repos/` are async, so another adapter can go behind them).
- Transactions or optimistic locking for concurrent updates.
- Distributed locks or a dedicated job queue for reminders.
- A controlled redemption queue for Kingshot requests.
- Stateless bot instances with persistent state in the database.
- Monitoring and load tests for memory, CPU, Discord API limits, database latency
  and restart recovery.

One process may handle around 1,000 lightly active servers, but this must be
confirmed with a realistic load test. Database migration and concurrency controls
should be completed before running multiple bot instances.

> This work is **deliberately not scheduled** — it begins when a second instance is
> actually needed. See [docs/PHASES.md](docs/PHASES.md).

---

## 📚 More documentation

| Document | Covers |
|---|---|
| [docs/DISCORD_SETUP.md](docs/DISCORD_SETUP.md) | Creating the bot, exact permissions, invite troubleshooting |
| [docs/DATABASE.md](docs/DATABASE.md) | Every table, and a query per feature for verifying your data |
| [docs/SMOKE-TEST.md](docs/SMOKE-TEST.md) | The manual pass against real Discord |
| [docs/PHASES.md](docs/PHASES.md) | What is built, what is next, and why |
| [docs/PRD.md](docs/PRD.md) | Requirements and known defects |
