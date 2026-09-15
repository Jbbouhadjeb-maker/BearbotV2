# BearTrapBot — Product Requirements Document (Baseline)

| | |
|---|---|
| **Document type** | As-is PRD: describes the product as currently implemented |
| **Codebase snapshot** | `main` @ `0a9b578` |
| **Date** | 2026-09-14 |
| **Status** | Baseline for future planning |

> This PRD records **what the code actually does today**, not what the README claims. Features that exist in code but don't work are called out in [§8 Known defects & gaps](#8-known-defects--gaps). Later PRDs should build on this baseline.

## Contents
1. [Overview](#1-overview)
2. [Users & roles](#2-users--roles)
3. [Tech stack & runtime](#3-tech-stack--runtime)
4. [Feature area A — Event reminders](#4-feature-area-a--event-reminders)
5. [Feature area B — Kingshot accounts & gift codes](#5-feature-area-b--kingshot-accounts--gift-codes)
6. [Data & persistence](#6-data--persistence)
7. [Non-functional baseline](#7-non-functional-baseline)
8. [Known defects & gaps](#8-known-defects--gaps)
9. [Out of scope](#9-out-of-scope-not-implemented)
10. [Foundation recommendations](#10-foundation-recommendations)

---

## 1. Overview

**Product:** BearTrapBot (`bear-bot` v1.0.0), a self-hosted Discord bot for Kingshot alliance servers.

**Purpose**
- **A. Event reminders:** ping guild members before recurring in-game events (Bear Trap, Arena, Alliance Championship, …).
- **B. Kingshot account & gift-code tooling:** let players register multiple game accounts, discover gift codes, and attempt to redeem them from Discord.

**Maturity:** Working prototype. Single process, JSON-file persistence, no automated tests or CI. Area A works end to end. Area B is only partly functional (see §8).

---

## 2. Users & roles

| Role | Discord condition | Capabilities |
|---|---|---|
| **Server manager** | Has `Manage Server` permission | `/config` panel (all event and guild settings), `/giftcode-status` |
| **Member** | Any guild member | `/today`, `/register`, `/accounts`, `/edit-account`, `/remove-account`, `/giftcodes`, `/redeem` |
| **Operator** | Runs the Node process | Supplies `DC_TOKEN`, hosts the process, owns data files |

- The bot only responds inside guilds. DM interactions are ignored ([index.js:734](../index.js#L734)).
- Required invite scopes: `bot`, `applications.commands`. Bot permissions: View Channels, Send Messages, Embed Links, Mention Everyone.

---

## 3. Tech stack & runtime

| Item | Value |
|---|---|
| Runtime | Node.js, CommonJS |
| Dependencies | `discord.js ^14.15.3`, `node-schedule ^2.1.1`, `dotenv ^17.4.2`, `puppeteer ^25.7.0` |
| Gateway intents | `Guilds` only |
| Entry point | [index.js](../index.js) (~1,500 lines: scheduling, UI builders, all interaction routing, startup) |
| Services | [services/](../services/): gift-code manager, code sources, redeemer, Puppeteer engine |
| Utilities | [utils/storage.js](../utils/storage.js) (JSON persistence), [utils/validation.js](../utils/validation.js) |
| Scripts | `npm start` → `node index.js`; `npm run dev` → `node --watch index.js` |

**Configuration**
- `DC_TOKEN` (required): the process exits if it's missing ([index.js:1482](../index.js#L1482)).
- `.env.example` also lists `KINGSHOT_SCAN_INTERVAL` and `KINGSHOT_MAX_ACCOUNTS`, but **the code never reads them**. Values are hardcoded in `KINGSHOT_CONFIG` ([index.js:49](../index.js#L49)): enabled, 20 accounts/user, 15-min scan, no notification channel.

**Startup sequence** ([index.js:1376](../index.js#L1376))
1. Register all 9 slash commands **globally** (runs on every start).
2. Load `config.json`, migrate each guild's config, save it, schedule its reminder jobs.
3. Ensure the `data/` directory exists and create the gift-code sources.
4. Launch the Puppeteer browser (falls back to API mode on failure).
5. Start the gift-code scanner (runs one scan immediately).

---

## 4. Feature area A — Event reminders

### A1. Guild configuration: `/config` panel
Restricted to **Manage Server**. Posts an embed panel with:

- **Event list** (`n/25`), one line per event: emoji, name, schedule, lead, a *disabled* marker, and 💬 if a custom message is set.
- **Fields:** Channel, Role, Timezone, Start Date.
- **Row 1 buttons:** ➕ Add Event · ✏️ Edit Event · 🗑️ Remove Event
- **Row 2 buttons:** 📢 Channel · 🏷️ Role · 📅 Start Date

| Setting | UI | Behaviour |
|---|---|---|
| Channel | Channel select menu | Where reminders are posted. **No reminders are scheduled until this is set.** |
| Mention role | Role select menu | Pinged on each reminder. Defaults to `@everyone`. |
| Start date | Today / Tomorrow / Day After buttons | Anchor for interval events. Stored as a UTC `YYYY-MM-DD` date. |
| Timezone | *None* | Stored per guild (default `UTC`, any IANA zone) and displayed, but **cannot be changed from Discord**. Only editable in `config.json`. |

The panel message is kept in memory per guild and edited in place after every change. That reference is lost on restart, so an old panel stops updating.

### A2. Event model

```jsonc
{
  "id": "uuid",
  "name": "string (≤100)",
  "emoji": "one of 24 presets",
  "type": "daily | interval | weekly | once",
  "time": "HH:MM (24h, guild timezone)",
  "lead": 0 | 5 | 10 | 15 | 20 | 30,        // minutes before
  "intervalHours": 6 | 12 | 24 | 36 | 48 | 72,
  "days": [0-6],                              // weekly only, 0 = Sunday
  "date": "YYYY-MM-DD | null",               // once only
  "message": "string (≤1000) | null",        // custom reminder text
  "enabled": true
}
```

- **Limit:** 25 events per guild (the Discord select-menu cap).
- **Create:** a modal (name, time, optional message) opens an ephemeral editor.
- **Edit:** choose an event, then use the ephemeral editor:
  - Selects: type, emoji, lead, weekdays (weekly) or interval (interval)
  - Buttons: Name/Time, Set Date (once), Enable/Disable, Delete, Done
- **Every change** is saved, rescheduled, and refreshed on the panel immediately.
- **Validation:** time must match `HH:MM` 24h. Date must match `YYYY-MM-DD` and parse.

### A3. Scheduling rules
Implemented in `scheduleJobs` ([index.js:246](../index.js#L246)) using `node-schedule`.

| Type | Fires | Notes |
|---|---|---|
| `daily` | Every day at `time − lead` in the guild timezone | |
| `weekly` | On selected weekdays at `time − lead` | If the lead crosses midnight, the reminder still fires on the selected weekday (known limitation) |
| `interval` | `startDate` + `time` (guild tz) − lead, then every `intervalHours` | Skipped if the guild has no start date |
| `once` | `date` + `time` (guild tz) − lead | Skipped if in the past. **Deleted from config after firing.** |

**Reminder message**
- Default: `<mention> {emoji} **{name} in {lead} minutes** ⏰` (or `… NOW ⏰` when lead = 0)
- With custom message: `<mention> {emoji} **{name}**` + newline + message (no countdown)

**Lifecycle**
- On ready: every guild in `config.json` is scheduled.
- On `GuildCreate` (bot added): the saved config is reloaded and scheduled.
- On `GuildDelete` (bot removed): jobs are cancelled and the **config is kept** for a future re-add.
- **Legacy migration:** old `bear1` / `bear2` / `arena` keys become events (`migrateGuildConfig`, [index.js:188](../index.js#L188)).

### A4. `/today`
- Open to everyone.
- Lists the reminders still to fire **today** and all of **tomorrow**. Days are calendar days in **UTC**. Times are shown in UTC plus a Discord relative timestamp.
- Lists nothing (with a warning) if no channel is set, matching the scheduler's behaviour.
- Uses `nextFireAfter` ([index.js:547](../index.js#L547)), a second implementation of the scheduling rules that **must be kept in sync** with `scheduleJobs`.

---

## 5. Feature area B — Kingshot accounts & gift codes

### B1. Account registry

| Command | Behaviour |
|---|---|
| `/register player_id kingdom [name]` | Adds an account for the calling Discord user |
| `/accounts` | Lists the user's accounts: name, Player ID, kingdom, internal UUID |
| `/edit-account account_id` | Modal to edit name / Player ID / kingdom |
| `/remove-account account_id` | Deletes the account |

**Rules**
- Player ID: digits only, 1–20 chars.
- Kingdom: integer 1–9999.
- Name: optional, ≤50 chars. Defaults to `Account N`.
- **Max 20 accounts** per Discord user.
- **Player ID is globally unique** across all Discord users. The first user to register it owns it. The error message says "contact an administrator", but no admin tooling exists.
- All replies are ephemeral. No game passwords are requested or stored.
- `account_id` is the internal UUID and has to be copied from `/accounts` by hand.

### B2. Gift-code discovery

A scanner runs **every 15 minutes** and once at startup ([index.js:643](../index.js#L643)). Each source returns candidate codes. `GiftCodeManager` normalises them to uppercase and adds or updates each code in storage.

| Source | File | Method |
|---|---|---|
| kingshot.net website | [services/kingshot-website-source.js](../services/kingshot-website-source.js) | `fetch` `https://kingshot.net/gift-codes`, regex the raw HTML for 10–20 char alphanumeric tokens containing both letters and digits |
| Discord channels | [services/giftCodeSource.js](../services/giftCodeSource.js) | Read the last 50 messages in each configured channel and extract 6–20 char mixed alphanumeric tokens |

- New codes are stored with `status: "new"`.
- If `notificationChannelId` is set, a "New Kingshot Gift Code Detected" embed is posted for each new code.

**Related commands**
- `/giftcodes` (members): up to 25 codes with status and first-seen date.
- `/giftcode-status` (Manage Server): last scan time, scan count, codes found, total unique, new count, active count, last error. Counters are **in memory** and reset on restart.

### B3. Redemption

**Flow**
1. `/redeem code` requires at least one registered account and a valid code that already **exists in the local code DB**.
2. The user picks one or more accounts from an ephemeral multi-select.
3. Each selected account is redeemed in sequence through `KingshotRedeemer.redeemCode`.
4. A results embed lists one line per account with a status emoji and message.

**`KingshotRedeemer`** ([services/kingshotRedeemer.js](../services/kingshotRedeemer.js))
- Global rate limit: 1 redemption every 2 seconds.
- Skips accounts where the code is already recorded as `success` or `already_redeemed`.
- Records every attempt in `giftcodes.json` under `redeemResults["{playerId}_{kingdom}"]`.
- Keeps in-memory stats (attempts, success, failure, skipped, captcha). These aren't shown anywhere.

**`KingshotAutoRedeem` engine** ([services/kingshot-auto-redeem.js](../services/kingshot-auto-redeem.js))
- **Browser mode:** a headless Chromium opens `kingshot.net/gift-codes`, types the code, Player ID and kingdom into guessed form fields, waits up to 60 s if a reCAPTCHA is visible, submits, and reads success or failure from keywords in the page text.
- **API fallback** (when the browser can't launch): POSTs `{code, playerId, kingdom}` to three **guessed** endpoints on kingshot.net.
- Result statuses produced: `success`, `failed`, `pending`, `error`, `network_error`, `captcha_unsolvable`, `invalid_input`, plus `rate_limited` from the redeemer.

---

## 6. Data & persistence

| File | Git | Contents | Write strategy |
|---|---|---|---|
| `config.json` (repo root) | **Tracked** | `{ guildId: { startDate, channelId, mentionRole, timezone, events[] } }` | Re-read, merge one guild, `writeFileSync`. **Not atomic.** |
| `data/players.json` | Ignored | `{ discordUserId: { accounts: [{ id, name, playerId, kingdom, createdAt, updatedAt }] } }` | Atomic temp file + rename |
| `data/giftcodes.json` | Ignored | `{ CODE: { code, firstSeenAt, lastSeenAt, source, sourceUrl, status, redeemResults{} } }` | Atomic temp file + rename. The whole file is rewritten on every operation. |

**Characteristics**
- All file I/O is synchronous and reads the entire file on every call.
- Safe only with a **single process**. Multiple instances will overwrite each other (also noted in the README's scaling section).
- No backups, schema versioning, or retention policy. Gift codes and redemption history grow without limit.

---

## 7. Non-functional baseline

| Area | Current state |
|---|---|
| Logging | Timestamped `console.log` with emoji prefixes. No levels, structured output, or log sink. |
| Observability | No metrics, health endpoint, or alerting. |
| Error handling | `/config` interactions are wrapped in try/catch. Kingshot command handlers and the gift-code notification loop are only partly guarded. |
| Shutdown | `SIGINT` only: stops the scanner, closes the browser, destroys the client. **No `SIGTERM` handler**, so containers and process managers don't shut down gracefully. |
| Security | Token comes from `.env` (gitignored). Config actions require Manage Server. Puppeteer runs with `--no-sandbox`. |
| Quality tooling | No tests, linter, formatter, type checking, or CI. |
| Deployment | No Dockerfile or process manager config. README references a `.nvmrc` (Node 24) that **does not exist**. |
| Scale | Single instance. The README estimates ~1k lightly active guilds per process (unverified) and lists DB, locking, job queue and redemption queue as prerequisites for scaling. |

---

## 8. Known defects & gaps

Each item below was checked against the source.

### 8.1 Blocking: shipped features that don't work for their intended users

| # | Defect | Evidence | Impact |
|---|---|---|---|
| 1 | **Members can't finish `/redeem` or `/edit-account`.** The account-select and edit-modal handlers sit *after* the Manage Server permission gate. | Gate at [index.js:1014](../index.js#L1014). Handlers at [index.js:1150](../index.js#L1150) and [index.js:1254](../index.js#L1254). | Non-admins see "You need Manage Server to configure events". |
| 2 | **Redemption exceeds Discord's 3-second acknowledgement window.** There's no `deferReply`/`deferUpdate` before the redemption loop. | [index.js:1167](../index.js#L1167) | The interaction expires and the results embed fails to send. |
| 3 | **Multi-account redemption hits the rate limiter.** Accounts are looped with no delay, so account #2 onward immediately gets `rate_limited`, which also overwrites stored results. `redeemCodeMultiple` (which has the delay) is unused. | [services/kingshotRedeemer.js:97](../services/kingshotRedeemer.js#L97), [:163](../services/kingshotRedeemer.js#L163) | Only the first account is attempted. |
| 4 | **Browser redemption breaks on the pinned Puppeteer version.** `page.waitForTimeout` was removed in Puppeteer ≥22, and `button:contains(...)` isn't a valid CSS selector. The API fallback targets guessed endpoints. The target (kingshot.net) isn't the official redemption site the README cites (`ks-giftcode.centurygame.com`). | [services/kingshot-auto-redeem.js:96](../services/kingshot-auto-redeem.js#L96), [:144](../services/kingshot-auto-redeem.js#L144), [:184](../services/kingshot-auto-redeem.js#L184) | Auto-redeem isn't expected to succeed. |
| 5 | **Result statuses don't match the UI.** The engine returns `failed / pending / error / captcha_unsolvable / invalid_input`. The UI's emoji map expects `invalid_code / expired / captcha_required / unknown_error`. | [index.js:1179](../index.js#L1179) | Most results render as ❓. |

### 8.2 Functional gaps

| # | Gap | Evidence |
|---|---|---|
| 6 | **The Discord code source can't run.** Channels are hardcoded to `[]`, there's no UI to configure them, and reading message content needs the `GuildMessages` + `MessageContent` intents, which aren't requested. | [index.js:39](../index.js#L39), [index.js:1430](../index.js#L1430) |
| 7 | **New-code notifications never send.** `notificationChannelId` is always `null` and can't be set. | [index.js:53](../index.js#L53) |
| 8 | **The website scraper can produce false positives.** It regexes raw HTML (including scripts and CSS), so hashes and IDs can be stored as codes. A code found by both sources in one scan is counted and notified as new twice. | [services/kingshot-website-source.js:50](../services/kingshot-website-source.js#L50), [services/giftCodeManager.js:23](../services/giftCodeManager.js#L23) |
| 9 | **Code status never changes.** Nothing moves codes to `active` or `expired`, so `/giftcodes` fills with stale entries and the "Active Codes" count is always 0. | [services/giftCodeManager.js:90](../services/giftCodeManager.js#L90) (never called) |
| 10 | **No timezone setting in the UI**, although the README says `/config` sets it. | [index.js:403](../index.js#L403) (display only) |
| 11 | **`/today` is wrong for non-UTC guilds.** The weekly check uses `getUTCDay()` instead of the guild-timezone weekday, and "today/tomorrow" are always UTC days. | [index.js:579](../index.js#L579), [index.js:603](../index.js#L603) |
| 12 | **Account commands require pasting UUIDs**, with no autocomplete or select menu. | [index.js:1393](../index.js#L1393) |

### 8.3 Hygiene & risk

| # | Issue |
|---|---|
| 13 | `config.json` with real guild and channel IDs is committed. A stray one-byte file `dépo` is tracked, even though it's also listed in `.gitignore`. |
| 14 | `.env.example` variables are ignored by the code. The README's example startup log (`Registered global /config command`) is outdated. |
| 15 | **Compliance risk:** the redeemer is documented as simulating users "to bypass CAPTCHA" against a third-party site. This may conflict with the game's or site's terms and should be an explicit product decision. |
| 16 | **Player ID squatting:** whoever registers first owns the ID, with no ownership verification and no admin override. |
| 17 | Maintainability: everything lives in one 1.5k-line `index.js`, the scheduling logic is duplicated (`scheduleJobs` vs `nextFireAfter`), and comments mix French and English. |

---

## 9. Out of scope (not implemented)

- Web dashboard or admin UI outside Discord
- Per-guild Kingshot settings (scan interval, notification channel, sources)
- Automatic redemption when new codes are found
- Database, multi-instance, or sharding support
- Localisation / multiple languages
- Usage analytics, user data export, or account-deletion-on-leave

---

## 10. Foundation recommendations

Suggested order for turning this baseline into a stable foundation:

1. **Decide the fate of auto-redeem.** Either fix blockers #1–#5 against the official redemption endpoint, or remove the automation and link users to the official site. Resolve risk #15 first.
2. **Restructure the code.** Split `index.js` into `commands/`, `interactions/`, `scheduler/`, `config/`. Put one scheduling-rule module behind both the scheduler and `/today`.
3. **Add a quality baseline.** ESLint and Prettier, unit tests for the time math (`zonedTimeToUtc`, `nextFireAfter`, `subtractLead`) and validation, and CI on pull requests.
4. **Unify persistence.** One storage layer for all three data sets (atomic writes everywhere), then migrate to SQLite or Postgres.
5. **Operational hygiene.** Stop tracking `config.json` and `dépo`, add `.nvmrc`, read settings from env, handle `SIGTERM`, register commands only when they change.
6. **Close the configuration gaps.** Add panel controls for timezone, gift-code notification channel, and scan sources, plus autocomplete for account selection.
