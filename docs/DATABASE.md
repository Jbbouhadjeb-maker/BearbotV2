# Database guide: inspecting BearTrapBot's data

Everything the bot remembers lives in one SQLite file. This guide shows how to open it, what each table holds, and how to check that a feature actually saved what you expected.

> **Key idea:** the bot has no hidden state. Reminders, events, accounts, gift codes, the `/config` panel location and the slash-command bookkeeping are all rows in `data/bearbot.db`. If something isn't in there, the bot didn't save it.

You don't need to know SQL to use this guide — every section gives a command you can copy. You don't need to install anything either: macOS and most Linux distributions ship the `sqlite3` command already.

## Contents

1. [Where the database is](#1-where-the-database-is)
2. [Getting a database to look at](#2-getting-a-database-to-look-at)
3. [Opening it](#3-opening-it)
4. [Shell basics](#4-shell-basics)
5. [The tables](#5-the-tables)
6. ["Is my data there?" — a query per feature](#6-is-my-data-there--a-query-per-feature)
7. [Reading the values correctly](#7-reading-the-values-correctly)
8. [Health checks](#8-health-checks)
9. [Backups and hand edits](#9-backups-and-hand-edits)
10. [From Node instead of the shell](#10-from-node-instead-of-the-shell)
11. [Starting over](#11-starting-over)
12. [Troubleshooting](#12-troubleshooting)

---

## 1. Where the database is

| | |
|---|---|
| **Default path** | `data/bearbot.db`, relative to where you start the bot |
| **Change it with** | `DATABASE_PATH` in `.env` ([src/config/env.js](../src/config/env.js)) |
| **Created by** | the bot on first start, or `npm run db:import` |
| **In git?** | No. `data/*.db*` is gitignored, so every clone starts with no database |

Next to the database you'll usually see two companion files:

```
data/bearbot.db        the database itself
data/bearbot.db-wal    write-ahead log: recent changes not yet folded in
data/bearbot.db-shm    shared-memory index for the WAL
```

They appear because the bot opens the database in [WAL mode](https://www.sqlite.org/wal.html) ([src/storage/db.js](../src/storage/db.js)), which lets you read while the bot writes. Treat all three as one unit when copying — or use [`.backup`](#9-backups-and-hand-edits), which handles it for you.

---

## 2. Getting a database to look at

If `data/bearbot.db` doesn't exist yet, pick whichever fits:

```bash
npm start                      # the bot creates and migrates it on first start
npm run db:import              # create it and import any legacy config.json / data/*.json
npm run db:import -- --dry-run # create an empty, fully migrated database and import nothing
```

`npm run db:import` never modifies the old JSON files, and it refuses to import twice (see [`meta`](#meta)). You can also point it somewhere else for a throwaway copy:

```bash
DATABASE_PATH=/tmp/bearbot-test.db npm run db:import
```

---

## 3. Opening it

```bash
sqlite3 data/bearbot.db    # interactive shell
```

Leave the shell with `.quit` or Ctrl-D.

This is safe to do while the bot is running, and a `SELECT` changes nothing. Everything in this guide is read-only unless it says otherwise.

**What about `-readonly`?** It exists, and it's a good guard against typing `DELETE` by accident:

```bash
sqlite3 -readonly data/bearbot.db "SELECT COUNT(*) FROM gift_codes;"
```

The catch: it only works while something else already has the database open — normally the running bot. Against a database that was closed cleanly it fails with `unable to open database file (14)`, because a read-only connection can't create the `-shm` file it needs. If you hit that, drop the flag; [§12](#12-troubleshooting) has the details.

**Prefer clicking to typing?** [DB Browser for SQLite](https://sqlitebrowser.org) (`brew install --cask db-browser-for-sqlite`) opens the same file. Use **File → Open Database Read Only** while the bot is running.

---

## 4. Shell basics

Commands starting with a dot configure the shell; everything else is SQL and needs a trailing `;`.

| Command | What it does |
|---|---|
| `.tables` | List the tables |
| `.schema` | Show the whole schema |
| `.schema events` | Show one table's `CREATE TABLE` |
| `.headers on` | Print column names |
| `.mode box` | Draw results as a table (`.mode json`, `.mode csv`, `.mode line` also exist) |
| `.nullvalue NULL` | Print `NULL` instead of an empty cell |
| `.dump` | Print the whole database as SQL |
| `.backup 'data/backup.db'` | Safe copy, even while the bot writes |
| `.read file.sql` | Run SQL from a file |
| `.quit` | Leave |

A good opening pair, since results are unreadable without them:

```
.headers on
.mode box
```

**One-off queries** don't need the shell at all — the same flags exist on the command line:

```bash
sqlite3 -box -header data/bearbot.db "SELECT * FROM guilds;"
```

Every query below is written for this form. Drop the `sqlite3 …` wrapper if you're already inside the shell.

---

## 5. The tables

```bash
sqlite3 data/bearbot.db ".tables"
```

```
accounts           gift_codes         redeem_attempts    schema_migrations
events             guilds             reminder_fires     meta
```

The schema lives in [src/storage/migrations/](../src/storage/migrations/), applied in filename order and recorded in `schema_migrations`. Each table is written by one repository in [src/storage/repos/](../src/storage/repos/); the sections below name it, so you can trace any value back to the code that wrote it.

### `guilds`

One row per Discord server. Written by [repos/guilds.js](../src/storage/repos/guilds.js), from `/config`.

| Column | Meaning |
|---|---|
| `guild_id` | Discord server ID (primary key) |
| `name` | The server's name, so rows are readable without looking up IDs |
| `name_updated_at` | When that name was last confirmed |
| `channel_id` | Where reminders are posted. **No channel means nothing is scheduled** |
| `mention_role_id` | Role to ping, or `NULL` for `@everyone` |
| `start_date` | Anchor date (`YYYY-MM-DD`) for `interval` events |
| `cycle_anchor_date` | The Monday week 1 of the game's four-week rotation began. Always a Monday — `cycle` events are placed by counting whole weeks from it. `NULL` means cycle events cannot be placed and never fire |
| `leader_role_id`, `leader_channel_id` | Where phases with `audience = 'leaders'` go. Both optional: with neither set, leader items ride along in the member digest, marked, so nothing goes silent. A private channel is fine as long as the bot has **View Channel**, **Send Messages** and **Embed Links** there — `/config` marks the field ⚠️ if not |
| `default_lead` | Minutes before an event that reminders go out, for every event that has not set its own `lead_override` |
| `digest_times` | JSON array of `"HH:MM"` UTC for the daily summary, or `NULL` for the built-in `01:00`, `08:00`, `14:00`. A summary with nothing to say sends nothing; once today is finished it carries **tomorrow** instead. **Only one a day carries a mention** — the last one landing before the day's first event — because three pings a day is how a channel gets muted |
| `digest_enabled` | `0` turns the daily summary off entirely; timed reminders are unaffected |
| `panel_channel_id`, `panel_message_id` | The live `/config` panel message, so it keeps updating after a restart |
| `created_at`, `updated_at` | ISO-8601 UTC timestamps |

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT guild_id, name, channel_id, start_date FROM guilds;"
```

```
┌─────────────────────┬───────────────┬─────────────────────┬────────────┐
│      guild_id       │     name      │     channel_id      │ start_date │
├─────────────────────┼───────────────┼─────────────────────┼────────────┤
│ 1463429339910635522 │ Bear Alliance │ 1549343667452510369 │ 2026-06-28 │
│ 993047268783558690  │               │ 1093923430455312385 │ 2026-06-29 │
└─────────────────────┴───────────────┴─────────────────────┴────────────┘
```

The name is filled in whenever the bot sees the server — at startup, on joining, and when a server is renamed. It's `NULL` for a row that was imported from the old JSON files and not yet seen (the second row above), since those files never recorded names. Everything else works regardless; the name is only there to make rows readable.

> **Who added the bot?** That isn't stored, and it can't be without granting the bot the **View Audit Log** permission — a bot can only learn it by reading the server's audit log. If you need it, look in Discord under **Server Settings → Audit Log**, filtering for the bot. Note that Discord keeps audit entries for about 45 days.

> **A row outlives the bot's membership, on purpose.** Removing the bot cancels its live jobs and leaves the row alone, so a re-add restores the channel, the rotation anchor and every time — which is what you want, because a kick is usually accidental or done to fix permissions. Nothing ever deletes a guild row; an admin who genuinely wants to start over uses `/config` → **⚠️ Reset server**.
>
> The cost of keeping one is about **5.6 KB** — a `guilds` row plus ~23 `events` rows — so there is no reason to prune. What *did* cost something was scheduling them: startup used to arm every stored server, so a server the bot had been kicked from raised an ops alert on every fire, forever. Startup now skips any guild the client is not a member of, and says how many it skipped.
>
> So `SELECT COUNT(*) FROM guilds` counts servers the bot has *ever* been in, not servers it is in now. Ask Discord for the second number.

### `events`

The reminder events of each server, in the order the `/config` panel shows them.

| Column | Meaning |
|---|---|
| `id` | UUID, also used in the panel's button IDs |
| `guild_id` | Owning server. Deleting the guild row deletes its events |
| `name`, `emoji` | As shown in the panel and in reminders |
| `type` | `daily`, `weekly`, `interval`, `cycle` or `once` — no other value is accepted. A `cycle` event runs only in certain weeks of the game's 4-week rotation, and needs the guild's `cycle_anchor_date` set before it can be placed at all |
| `time` | `HH:MM` **in UTC** — the time the event fires, no conversion involved |
| `lead` | **Superseded by `lead_override`** — kept only because dropping a column needs a table rebuild, which is not worth running against a live database for this. Nothing reads it |
| `interval_hours` | Spacing for `interval` events (e.g. 48) |
| `days` | JSON array of weekdays for `weekly` and `cycle`, e.g. `[1,4]`. `0` is Sunday |
| `date` | The single date of a `once` event |
| `cycle_weeks` | JSON array of rotation weeks a `cycle` event runs in, e.g. `[1,3]` for Swordland. `NULL` for every other type |
| `repeat_days` | Cover this many consecutive days from each occurrence, **counting the first** — `5` is a Mon–Fri phase, not Mon plus five more. `NULL` or `1` is a single day |
| `anchor_date` | Per-event start date for an `interval` event. `NULL` falls back to the guild's `start_date`, which is why existing events were unaffected by the column being added |
| `preset_key` | Which [catalog](events-catalog.yaml) entry this row came from. `NULL` for a hand-built event |
| `phase_key` | Which phase within that entry — `vote`, `registration`, `battle_legion_1` … |
| `group_id` | Ties one catalog event's rows together. Swordland is four rows sharing one `group_id`, shown in the panel as a single event. A hand-built event has `NULL` and is a group of one |
| `audience` | `leaders` routes to the officer role and channel; `NULL` means everyone |
| `time_source` | The per-occurrence input supplying this phase's time, e.g. `legion_1_time` |
| `collects` | For a `notify = 'prompt'` phase: the input keys its form asks for, as a JSON array |
| `time_set_by` | Who last answered that form, so a wrong time has an author |
| `time_offset` | Minutes added to the time `time_source` supplies, for a phase running a fixed distance from another — Sanctuary's reward window opens 30 minutes after the battle. Applied once when the form is answered, so the stored `time` is the real instant |
| `expected_count` | On a form whose times are a LIST: how many this occurrence is asking for. Sanctuary can hold up to eight battles a day and how many depends on registration, so eight rows exist and the count says which are in play. `NULL` means nobody has said yet, which is not zero — and it is what lets "waiting on a time" tell a week that owes three answers from one that owes eight. It cannot ride on `enabled`: a row enabled with no confirmed time fires at the placeholder hour |
| `time_confirmed` | `0` while nobody has said what time this runs. A seeded MOMENT starts at `0` and **disabled**; giving it a time sets both to on. A window is always `1` — there is no hour to confirm |
| `notify` | `reminder` (a MOMENT — its own message, N minutes before), `digest` (a WINDOW — named in the daily summary) or `prompt` (a FORM posted to the officers). See below |
| `lead_override` | Minutes before the event, for this event only. `NULL` means **follow `guilds.default_lead`**, so changing that setting moves this event too |
| `message` | Custom reminder text, or `NULL` for the default |
| `enabled` | `1` or `0`. Disabled events are kept but never scheduled |
| `position` | Panel order, starting at 0 |

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT guild_id, position, name, type, time, lead, days, enabled
     FROM events ORDER BY guild_id, position;"
```

```
┌─────────────────────┬──────────┬────────────────┬──────────┬───────┬──────┬──────┬─────────┐
│      guild_id       │ position │      name      │   type   │ time  │ lead │ days │ enabled │
├─────────────────────┼──────────┼────────────────┼──────────┼───────┼──────┼──────┼─────────┤
│ 1463429339910635522 │ 0        │ Bear 1         │ interval │ 12:00 │ 10   │ []   │ 1       │
│ 1463429339910635522 │ 1        │ Alliance Champ │ daily    │ 17:29 │ 0    │ []   │ 1       │
│ 993047268783558690  │ 0        │ Bear trap 1    │ interval │ 21:40 │ 0    │ []   │ 1       │
└─────────────────────┴──────────┴────────────────┴──────────┴───────┴──────┴──────┴─────────┘
```

> **Seeded events are silent until timed.** A server the bot newly joins gets the nine standard events straight away — 33 rows across 9 `group_id`s. The phases the game itself times are live, the windows are live but only ever appear in the digest, and every moment whose time nobody has given arrives `enabled = 0, time_confirmed = 0`. Sanctuary alone carries eight battle rows, because the game allows up to eight in a day and which of them a week uses is an answer rather than a catalog fact. To see what a server is still waiting on:
>
> ```bash
> sqlite3 -box -header data/bearbot.db \
>   "SELECT name, time, enabled FROM events WHERE time_confirmed = 0 ORDER BY guild_id, position;"
> ```
>
> The `time` shown on those rows is the catalog's suggestion, not a schedule. Nothing is sent from them.

> **Moments and windows.** An event's phases are not all the same kind of thing, and `notify` is what separates them:
>
> - **`reminder`** — a *moment*: "be online at 20:00". It has a time, and gets its own message `lead` minutes before.
> - **`digest`** — a *window*: "vote sometime in the next two days". There is no hour to send it at, so it is named in the daily summary with its `message` as the instruction, and never fires on its own. `firesInRange` returns nothing for it however enabled it is.
> - **`prompt`** — a *question*. At 00:00 on its day it posts a form to the officer channel for times only a leader knows, and only then: which hour the alliance voted the legions into, when the Sanctuary rally is.
>
> Of the 21 seeded rows, 12 are moments and 9 are windows. Only **three** moments are times an alliance supplies at setup — the two Bear Trap runs and Viking. Four are fixed by the game, and five are decided afresh each time round: the four legion battles and the Sanctuary rally.
>
> ```bash
> sqlite3 -box -header data/bearbot.db \
>   "SELECT name, notify, time, enabled, time_confirmed FROM events WHERE guild_id = '<id>' ORDER BY position;"
> ```

> **Where a per-occurrence answer lives, and why there is no table for it.** A form's answer is written straight onto the phase it times — `time`, `time_confirmed`, `enabled`, `time_set_by` — and the form **resets those rows when it fires again**. That reset is what stops last cycle's hour firing this cycle, and it is load-bearing: if it ever failed, week 3 would announce a battle at the time week 1 happened to use.
>
> The alternative, a table of answers keyed by occurrence, would mean the scheduler consulting a store to find out when something is. Keeping the time on the row leaves [domain/schedule.js](../src/domain/schedule.js) a pure function of the config it is handed, which every scheduling test depends on.
>
> ```bash
> sqlite3 -box -header data/bearbot.db \
>   "SELECT name, time, time_set_by FROM events WHERE time_source IS NOT NULL AND guild_id = '<id>';"
> ```

> **Why `repeat_days` isn't just more weekdays.** For a weekly event the two are the same, and picking the days is clearer. It earns its place on `cycle` events, because the run is counted from the **base** day and carries on into the next rotation week if it reaches one. A Saturday base in week 1 with `repeat_days: 3` fires Saturday and Sunday of week 1 *and Monday of week 2*. Listing `[6,0,1]` in `days` instead would drop that Monday, since the Monday would be tested against week 2 and excluded. The rule lives in [`firesOnDay`](../src/domain/schedule.js).

### `reminder_fires`

What the scheduler has already handled, so a restart cannot repeat it. Written by [repos/reminderFires.js](../src/storage/repos/reminderFires.js).

| Column | Meaning |
|---|---|
| `event_id` | the event, or `digest:everyone` / `digest:leaders` for a daily summary |
| `fire_at` | the instant the reminder was **due**, never when it was sent |
| `status` | `sent`, `missed`, `failed` or `skipped` — below |
| `recorded_at` | when the row was written |

**The primary key `(event_id, fire_at)` *is* the idempotency guarantee.** One row per event per scheduled instant, so the first caller wins and everyone else stands down. It is what stops a restart loop spamming a channel — the most visible failure this bot could have.

| `status` | Means |
|---|---|
| `sent` | delivered to the channel |
| `missed` | came due while the bot was down. Reported once, never re-sent |
| `failed` | attempted, and the send was rejected — a deleted channel, a revoked permission |
| `skipped` | nothing to say. A daily summary on a day with no events |

> **The row is written *before* the send, so the status is corrected afterwards.** Claiming first is what stops a crash mid-batch repeating a ping, which means the row exists before anyone knows how it went; `setStatus` records the outcome once it does. Before migration 010 there were only two statuses, so a send that threw and a deliberately quiet summary were both left as `sent` — the table recorded deliveries nobody received.

> **A corrected status never releases the claim.** `failed` and `skipped` rows still hold their key, so nothing is retried — the same rule as `missed`: a reminder that arrives late lies about its timing, and that is worse than none. If you are ever tempted to "fix" a failure by claiming *after* the send instead, that trades a false record for a repeated ping in a channel.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT event_id, fire_at, status FROM reminder_fires ORDER BY fire_at DESC LIMIT 10;"
```

Rows older than 30 days are pruned at startup; nothing that old could be re-sent anyway, because the scheduler only ever looks back hours.

### `accounts`

Kingshot accounts registered with `/register`, edited with `/edit-account`, deleted with `/remove-account`. Written by [repos/accounts.js](../src/storage/repos/accounts.js).

| Column | Meaning |
|---|---|
| `id` | UUID, the `account_id` those commands take |
| `discord_user_id` | Owner |
| `name` | Label, defaulting to `Account N` |
| `player_id` | Kingshot Player ID. **Unique across every Discord user** |
| `kingdom` | Kingdom number |
| `created_at`, `updated_at` | ISO-8601 UTC timestamps |

Accounts are global, not per-server: registering once works in every server the bot is in. No password is ever stored.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT discord_user_id, name, player_id, kingdom, created_at FROM accounts;"
```

```
┌────────────────────┬───────────┬───────────┬─────────┬──────────────────────────┐
│  discord_user_id   │   name    │ player_id │ kingdom │        created_at        │
├────────────────────┼───────────┼───────────┼─────────┼──────────────────────────┤
│ 729569899684560897 │ Account 1 │ 169612380 │ 1161    │ 2026-09-17T07:15:09.816Z │
└────────────────────┴───────────┴───────────┴─────────┴──────────────────────────┘
```

### `gift_codes`

Codes found by the scanner (every 15 minutes by default, `KINGSHOT_SCAN_INTERVAL`). Written by [repos/giftCodes.js](../src/storage/repos/giftCodes.js).

| Column | Meaning |
|---|---|
| `code` | The code, trimmed and uppercased (primary key) |
| `first_seen_at` | When it was first discovered — this is what "new" means |
| `last_seen_at` | Most recent scan that saw it again |
| `source` | Which source found it first, e.g. `kingshot-website` |
| `source_url` | Where it came from |
| `status` | `new`, `active` or `expired` |

### `redeem_attempts`

One row per code **and** account: the outcome of each `/redeem`.

| Column | Meaning |
|---|---|
| `code` | The code that was tried. Deleting the code deletes its attempts |
| `player_id`, `kingdom` | Which account it was tried on |
| `status` | What the redemption engine returned: `success`, `failed`, `pending`, `error`, `network_error`, `invalid_input`, `captcha_unsolvable`, or `rate_limited` when the attempt was throttled before it started |
| `message` | The text shown in the results embed |
| `attempted_at` | ISO-8601 UTC timestamp |

`(code, player_id, kingdom)` is the primary key, so retrying a code on the same account **overwrites** the previous row rather than adding one.

> The results embed in Discord expects a different set of names (`invalid_code`, `expired`, `captcha_required`, `unknown_error`), so most attempts render as ❓ there even though the row stored here is correct. That mismatch is defect #5 in [PRD.md](PRD.md), due to be fixed in Phase 5 — the database is the reliable source in the meantime.

### `meta`

Bookkeeping. Two keys matter:

| Key | Meaning |
|---|---|
| `json_imported` | Timestamp of the one-time JSON import. Its presence is what stops the import running again ([importJson.js](../src/storage/importJson.js)) |
| `commands_hash:global` or `commands_hash:guild:<id>` | Hash of the slash-command definitions. The bot calls Discord only when this changes ([sync.js](../src/discord/commands/sync.js)) |

### `schema_migrations`

Which migrations have been applied. The bot applies any missing ones at startup and records them here; re-running is a no-op. Don't edit this table by hand.

---

## 6. "Is my data there?" — a query per feature

Do the action in Discord, then run the query. Each one names what a healthy result looks like.

### I set the reminder channel with `/config`

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT guild_id, channel_id, mention_role_id, updated_at FROM guilds;"
```

`channel_id` should hold the channel you picked, and `updated_at` should be seconds old. **A `NULL` `channel_id` is the usual reason reminders never arrive** — the scheduler skips servers with no channel.

### Which server is this row?

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT guild_id, name, name_updated_at FROM guilds ORDER BY name;"
```

Every row the bot has seen since it started storing names shows one. A `NULL` means the bot hasn't connected to that server since the name column was added, or it's no longer in that server.

### I added or edited an event

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT position, name, type, time, lead, interval_hours, days, date, enabled
     FROM events WHERE guild_id = '<your guild id>' ORDER BY position;"
```

The event appears with the type and time you chose. After toggling it in the panel, `enabled` flips between `1` and `0`. After deleting it, the row is gone — deletes are real, not a flag.

### Someone ran `/register`

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT discord_user_id, name, player_id, kingdom FROM accounts ORDER BY created_at DESC LIMIT 5;"
```

To check one person's accounts, and how close they are to the 20-account limit (`KINGSHOT_MAX_ACCOUNTS`):

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT discord_user_id, COUNT(*) AS accounts FROM accounts GROUP BY discord_user_id;"
```

If a registration was rejected as a duplicate, this shows who holds the Player ID:

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT discord_user_id, name FROM accounts WHERE player_id = '169612380';"
```

### The scanner is finding codes

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT status, source, COUNT(*) AS codes FROM gift_codes GROUP BY status, source;"
```

```
┌────────┬──────────────────┬───────┐
│ status │      source      │ codes │
├────────┼──────────────────┼───────┤
│ active │ kingshot-website │ 1     │
│ new    │ kingshot-website │ 150   │
└────────┴──────────────────┴───────┘
```

Is it *still* scanning? `last_seen_at` is refreshed on every scan that sees a code, so the newest one should be within your scan interval:

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT MAX(last_seen_at) AS last_scan_saw_a_code, COUNT(*) AS total FROM gift_codes;"
```

Codes discovered most recently:

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT code, status, source, first_seen_at FROM gift_codes ORDER BY first_seen_at DESC LIMIT 5;"
```

### Someone redeemed a code

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT a.code, a.player_id, a.kingdom, a.status, a.message, a.attempted_at
     FROM redeem_attempts a ORDER BY a.attempted_at DESC LIMIT 10;"
```

```
┌──────────────────┬───────────┬─────────┬─────────┬───────────┬──────────────────────────┐
│       code       │ player_id │ kingdom │ status  │  message  │       attempted_at       │
├──────────────────┼───────────┼─────────┼─────────┼───────────┼──────────────────────────┤
│ 7A467891B7DAF1E6 │ 169612380 │ 1161    │ success │ Redeemed! │ 2026-09-19T04:58:18.228Z │
└──────────────────┴───────────┴─────────┴─────────┴───────────┴──────────────────────────┘
```

With the account names attached, which is usually what you want:

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT a.code, acc.name, a.status, a.attempted_at
     FROM redeem_attempts a LEFT JOIN accounts acc ON acc.player_id = a.player_id
    ORDER BY a.attempted_at DESC LIMIT 10;"
```

An empty table after a `/redeem` means the attempt never reached storage — check the bot's log.

### The `/config` panel survives restarts

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT guild_id, panel_channel_id, panel_message_id FROM guilds WHERE panel_message_id IS NOT NULL;"
```

Both columns filled means the bot can find that panel message again after a restart and keep editing it in place. They're cleared automatically if the message is deleted.

### The JSON import ran

```bash
sqlite3 -box -header data/bearbot.db "SELECT key, value FROM meta;"
```

```
┌──────────────────────┬──────────────────────────┐
│         key          │          value           │
├──────────────────────┼──────────────────────────┤
│ json_imported        │ 2026-09-19T04:58:18.186Z │
│ commands_hash:global │ 9f2b1c7d4e5a6b8c9d0e1f2a │
└──────────────────────┴──────────────────────────┘
```

To convince yourself nothing was lost, compare the counts with the old files:

```bash
sqlite3 data/bearbot.db "SELECT COUNT(*) FROM gift_codes;"
node -e 'console.log(Object.keys(require("./data/giftcodes.json")).length)'
```

### Slash commands were registered

`commands_hash:global` (or `commands_hash:guild:<id>` when `DEV_GUILD_ID` is set) exists once the bot has registered its commands.

A matching hash is **not** enough to skip: it records what the bot last sent, and Discord's copy can change without it — removing the bot from a guild drops that guild's commands. So on each start the bot also asks Discord which commands it actually holds and compares the names, re-registering when they differ (`Discord's command set for … has drifted from ours`). When both agree the log says `Slash commands unchanged` and nothing is sent.

To force a re-register: `npm run commands:deploy`. To remove a guild's own commands so it falls back to the global set — needed once for any server that was used as a `DEV_GUILD_ID`, because guild commands shadow global ones of the same name — `npm run commands:clear -- <guildId>`, which also deletes that guild's hash key.

### Migrations are applied

```bash
sqlite3 -box -header data/bearbot.db "SELECT * FROM schema_migrations;"
```

```
┌────────────────┬──────────────────────────┐
│    version     │        applied_at        │
├────────────────┼──────────────────────────┤
│ 001_init       │ 2026-09-19T09:07:03.698Z │
│ 002_guild_name │ 2026-09-19T09:07:03.701Z │
└────────────────┴──────────────────────────┘
```

Every migration in [src/storage/migrations/](../src/storage/migrations/) should be listed. A database created by an older version gains the missing ones the next time the bot starts, without losing data.

### Everything at once

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT 'guilds' AS table_name, COUNT(*) AS rows FROM guilds
   UNION ALL SELECT 'events', COUNT(*) FROM events
   UNION ALL SELECT 'accounts', COUNT(*) FROM accounts
   UNION ALL SELECT 'gift_codes', COUNT(*) FROM gift_codes
   UNION ALL SELECT 'redeem_attempts', COUNT(*) FROM redeem_attempts;"
```

```
┌─────────────────┬──────┐
│   table_name    │ rows │
├─────────────────┼──────┤
│ guilds          │ 2    │
│ events          │ 3    │
│ accounts        │ 1    │
│ gift_codes      │ 151  │
│ redeem_attempts │ 1    │
└─────────────────┴──────┘
```

---

## 7. Reading the values correctly

SQLite has no boolean, date or array type, so a few columns need interpreting.

| What you see | What it means |
|---|---|
| `enabled` is `1` / `0` | True / false. `WHERE enabled = 1`, not `WHERE enabled = true` |
| `days` is `[]` or `[1,4]` | A JSON string, not a list. `0` is Sunday … `6` is Saturday. Query it with `json_array_length(days)` or `days LIKE '%1%'` |
| Timestamps like `2026-09-17T07:15:09.816Z` | ISO-8601 in **UTC**, stored as text. They sort and compare correctly as strings |
| `time` is `12:00` | UTC, like everything else here. Kingshot's server time is UTC, so a stored time is the time it fires |
| An empty cell | `NULL`. Run `.nullvalue NULL` to make it visible |
| Codes are uppercase | They're normalised on the way in, so search with `WHERE code = 'ABC123'`, uppercase |

A blank-looking `mention_role_id` is `NULL`, which the bot reads as "ping `@everyone`":

```bash
sqlite3 -box -header data/bearbot.db ".nullvalue NULL" \
  "SELECT guild_id, mention_role_id FROM guilds LIMIT 1;"
```

---

## 8. Health checks

```bash
sqlite3 data/bearbot.db "PRAGMA integrity_check;"    # expect: ok
sqlite3 data/bearbot.db "PRAGMA foreign_key_check;"  # expect: no output
sqlite3 data/bearbot.db "PRAGMA journal_mode;"       # expect: wal
```

`integrity_check` verifies the file structure. `foreign_key_check` prints one line per orphaned row and nothing at all when the data is consistent — so **no output is the good result**.

Look at a table's exact definition, including defaults and `NOT NULL`:

```bash
sqlite3 -box -header data/bearbot.db "PRAGMA table_info(gift_codes);"
```

---

## 9. Backups and hand edits

**Back up** with `.backup`, which is safe even while the bot is writing:

```bash
sqlite3 data/bearbot.db ".backup 'data/bearbot-$(date +%F).db'"
```

Copying by hand works too, but then stop the bot first and copy all three files (`.db`, `-wal`, `-shm`) — a `.db` copied on its own can be missing the newest changes.

**Before changing anything by hand:**

1. Stop the bot. It caches nothing, but two writers invite `database is locked`.
2. Take a backup.
3. Wrap the change in a transaction so a typo can be undone:

```sql
BEGIN;
UPDATE events SET enabled = 0 WHERE id = '…';
SELECT id, name, enabled FROM events WHERE id = '…';   -- check before committing
COMMIT;                                                -- or ROLLBACK;
```

Two rules: never edit `schema_migrations` (the bot would re-run or skip a migration), and prefer doing it through Discord — `/config` and the account commands maintain `updated_at`, ordering and the panel for you.

---

## 10. From Node instead of the shell

Same data, if you'd rather stay in JavaScript. Raw query:

```bash
node -e 'const db = require("better-sqlite3")("data/bearbot.db", { readonly: true });  // needs a running bot, see §3
         console.table(db.prepare("SELECT name, type, time FROM events").all());'
```

```
┌─────────┬──────────────────┬────────────┬─────────┐
│ (index) │ name             │ type       │ time    │
├─────────┼──────────────────┼────────────┼─────────┤
│ 0       │ 'Bear 1'         │ 'interval' │ '12:00' │
│ 1       │ 'Alliance Champ' │ 'daily'    │ '17:29' │
│ 2       │ 'Bear trap 1'    │ 'interval' │ '21:40' │
└─────────┴──────────────────┴────────────┴─────────┘
```

Or go through the bot's own repositories, which return the same objects the handlers see — rows reassembled into a config object, with `days` parsed and `enabled` turned back into a boolean:

```bash
node -e '
const { openDb } = require("./src/storage/db");
const { createGuildsRepo } = require("./src/storage/repos/guilds");
(async () => {
  const db = openDb("data/bearbot.db");
  const guilds = createGuildsRepo(db);
  for (const id of await guilds.listGuildIds()) {
    console.log(id, JSON.stringify(await guilds.load(id), null, 2));
  }
  db.close();
})();'
```

`openDb` also applies any pending migrations, so use it on a database you're willing to have upgraded.

---

## 11. Starting over

**For one server, do not come here — use `/config` → ⚠️ Reset server.** It clears that guild's channels, roles, rotation anchor, start date and every time, then reseeds the standard events dormant and walks the admin through setup again. Registered accounts and gift codes are untouched. The rest of this section is for throwing away *everything*, across every server.

> A server's setup deliberately survives the bot being removed and re-added, so "remove and re-invite" is not a reset. See [the guilds section](#guilds).

To throw the data away and rebuild from the JSON files:

```bash
rm data/bearbot.db data/bearbot.db-wal data/bearbot.db-shm
npm run db:import
```

This is safe: the import only reads `config.json` and `data/*.json` and never writes to them. If those files are gone too, you simply start with an empty database — the bot recreates the schema on the next start.

---

## 12. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `unable to open database file (14)` with `-readonly` | The bot was stopped cleanly, so there's no `-shm` file — and a read-only connection can't create one. Drop `-readonly`, or use `sqlite3 "file:data/bearbot.db?immutable=1"` when you're sure nothing is writing. While the bot runs, `-readonly` works fine |
| `no such table: guilds` | You opened a path that didn't exist, so SQLite created an empty file. Check for a stray `.db` and confirm `DATABASE_PATH` |
| `database is locked` | Another writer holds it. Stop the bot, or read with `-readonly` |
| Tables are empty after using the bot | You're probably looking at a different file. Compare your path with `DATABASE_PATH` in `.env`, remembering it's relative to where the bot was started |
| My change in Discord isn't showing | Re-run the query; a shell session holds a snapshot in an open transaction. `.quit` and reopen if in doubt |
| The import didn't run | It runs once. If `meta.json_imported` is set, it's done — `SELECT * FROM meta;`. To redo it, [start over](#11-starting-over) |
| Commands don't update in Discord | The definitions hash matched, so registration was skipped. Force it with `npm run commands:deploy` |
| Reminders never arrive | `guilds.channel_id` is `NULL`, or every event has `enabled = 0`. Both are visible in [§6](#6-is-my-data-there--a-query-per-feature) |

---

## See also

- [README.md](../README.md) — installing and running the bot
- [DISCORD_SETUP.md](DISCORD_SETUP.md) — token, intents and invite
- [PRD.md](PRD.md) — what the product does today, and its known gaps
- [src/storage/](../src/storage/) — the schema, migrations and repositories behind everything above
