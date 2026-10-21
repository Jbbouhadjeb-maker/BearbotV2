# Smoke test: checking the scheduler against a real Discord

The test suite proves the scheduling *rules*. It cannot prove that a reminder reaches a channel, that the bot survives a restart without repeating itself, or that a webhook you configured is really pointed somewhere. This checklist does, in about 15 minutes, by hand.

> **Key idea:** every step ends in something you can see — a message, a log line, or a row in the database. If a step produces nothing, that is the result, and the last column tells you where to look.

Run this after any change to the scheduler, to `domain/schedule.js`, or to the event editor. It is also the sign-off for [Phases 3 and 4](PHASES.md).

## Contents

1. [Before you start](#1-before-you-start)
2. [Startup](#2-startup) — [2b](#2b-every-server-sees-every-command)
3. [An event that pings soon](#3-an-event-that-pings-soon)
4. [`/today` separates event time from ping time](#4-today-separates-event-time-from-ping-time)
5. [The reminder fires](#5-the-reminder-fires)
6. [It was recorded](#6-it-was-recorded)
7. [A restart does not repeat it](#7-a-restart-does-not-repeat-it)
8. [A reminder missed while down](#8-a-reminder-missed-while-down)
9. [Rotation weeks](#9-rotation-weeks) — [9a](#9a-does-the-week-filter-work) · [9b](#9b-does-the-rotation-advance) · [9c](#9c-the-panel-agrees-with-the-scheduler)
10. [Standard events](#10-standard-events-phase-4) — [10a](#10a-a-new-server-arrives-stocked-and-silent) · [10b](#10b-nothing-fires-before-you-say-so) · [10c](#10c-a-time-is-what-switches-a-phase-on) · [10d](#10d-enabling-a-group-cannot-wake-an-untimed-phase) · [10e](#10e-adding-standard-events-to-an-existing-server) · [10f](#10f-and-taking-them-away-again)
11. [Moments, windows and the digest](#11-moments-windows-and-the-digest-phase-4--pr-2)
12. [The officer form](#12-the-officer-form-phase-4--pr-3) — including [12d-iii](#12d-iii-the-submission-does-not-die-on-discords-deadline), the `10062` regression
13. [A first-time server](#13-a-first-time-server-onboarding)
14. [Leaving and coming back](#14-leaving-and-coming-back-phase-4--pr-4) — [14a](#14a-a-server-you-have-left-goes-quiet-and-stays-quiet) · [14b](#14b-re-adding-restores-everything-and-says-so) · [14b-ii](#14b-ii-the-commands-come-back-too) · [14c](#14c-reset-means-reset-and-starts-you-over) · [14d](#14d-a-failed-send-is-recorded-as-failed)
15. [Setting up partway through a week](#15-setting-up-partway-through-a-week-phase-4--pr-5) — [15a](#15a-setup-only-asks-for-what-the-week-needs) · [15b](#15b-the-forms-you-missed-arrive-anyway) · [15c](#15c-it-does-not-post-twice-and-it-stops-when-it-is-pointless) · [15d](#15d-viking-asks-once-then-stops)
16. [Several times from one form](#16-several-times-from-one-form-phase-4--pr-6) — [16a](#16a-vikings-two-hunts-keep-their-own-hours) · [16b](#16b-sanctuary-asks-how-many-before-it-asks-when) · [16c](#16c-three-battles-one-reward-summary) · [16d](#16d-more-than-five-asks-in-two-pages) · [16e](#16e-abandoning-the-second-page-leaves-the-rest-visible) · [16f](#16f-and-it-does-not-nag-about-battles-that-are-not-running)
17. [When something fails](#17-when-something-fails)

---

## 1. Before you start

**Use `npm start`, not `npm run dev`.** Dev mode runs `node --watch`, which restarts the bot whenever a file changes. Steps 7 and 8 turn on *deliberate* restarts, and an accidental one in the middle will make a passing bot look broken.

Have ready:

| | |
|---|---|
| **A second terminal** | for `sqlite3 data/bearbot.db` — see [DATABASE.md](DATABASE.md) |
| **A reminder channel** | set with `/config` |
| **Bot access to any private channel** | a private channel is one with `@everyone` denied **View Channel**; add the bot (or a role it has) to the channel's permissions. It needs **View Channel**, **Send Messages** and **Embed Links** — `/config` says so if any are missing |
| **An ops channel** *(optional)* | `OPS_WEBHOOK_URL` in `.env`; without it, steps that expect an alert are simply skipped |
| **The time in UTC** | `date -u` — every time the bot shows you is UTC, because Kingshot's server time is |

Everything below says "now + 6 min" rather than a clock time. Work them out as you go; if you take a break, recompute.

> **On a brand-new server, do [§13](#13-a-first-time-server-onboarding) first.** The bot greets you and pushes you into the guided setup, which is what sets your reminder channel — §§3–8 need one and will produce nothing without it. Come back here afterwards.
>
> **And these steps are no longer alone in the database.** A fresh server arrives with **33 seeded event rows** and the daily summary on, so it fires things of its own: six phases the game itself times, plus three summaries a day. On the day this was written that was **5 fire rows** before the test event was even added.
>
> So §§3–8 name *your* event and scope their queries to it. Taken unscoped, "expect one row" is simply wrong, and you would be chasing a bot that is working.

---

## Everything below assumes a seeded server

The scheduler checks that follow were written when a server started empty. They still prove the same things — lead versus event time, idempotency across a restart, missed-not-resent — but the assertions are now about **your event among others**, not about the only thing there.

---

## 2. Startup

Run `npm start`.

**Expect:** within a few seconds, the ops channel receives

> ℹ️ Started as `YourBot#1234` — N guild(s) loaded.

*Proves:* the bot logged in, the database opened, and the webhook is real. This is the alert that fires before anything else can, which is why it is worth having.

### 2b. Every server sees every command

In the log, expect **`🔧 Registered N global commands`** — or, on an unchanged restart, **`Slash commands unchanged (global) — skipping`**.

Then type `/` in a server that is **not** your test server and count the bot's commands. All of them should be there, `/help` and `/setup` included. Allow up to an hour the first time: global registration propagates slowly.

**Do not expect** `Registered N commands in dev guild …`. If you see that, `DEV_GUILD_ID` is set, and it **replaces** global registration rather than adding to it — so that one server has the current list and every other server keeps whatever was registered before. The bot now warns about exactly this when it is set and in more than one server:

> ⚠️ DEV_GUILD_ID is set, so only "…" has the current commands — the other N server(s) see the global set, which may be stale.

A server that was *once* a `DEV_GUILD_ID` keeps its own copies, which shadow the global ones for ever. Clear them once with `npm run commands:clear -- <serverId>`.

*Proves:* the fault behind "only `/config` and `/today` show up". It is also why the startup check now asks Discord what it actually holds instead of trusting a stored hash — Discord drops a guild's commands when the bot is removed from it, and the hash could not know, so the bot skipped registration for ever and logged "unchanged". See §14b-ii.

---

## 3. An event that pings soon

With a reminder channel already set (§13, or `/config` → **📢 Channel**), add a **daily** event — `/config` → **➕ Add Event**:

| Field | Value |
|---|---|
| **name** | `Smoke test` — distinctive, because the queries below look it up by name |
| **time** | now + 6 min |
| **lead** | `5` |

So the *event* is at now+6 and the *reminder* lands at now+1. The gap is the point: these are two different times, and the next three steps check that the bot keeps them apart.

It lands alongside the 33 seeded rows rather than in an empty panel, which is why it needs a name you can pick out. Nothing about the seeded events interferes with it — they are a different group, and most are dormant.

---

## 4. `/today` separates event time from ping time

Run `/today` straight away.

**Expect** the list to **include**:

> 📌 **Smoke test** — **HH:06** UTC (in 6 minutes) · ping HH:01

Seeded windows sit above it — on a Tuesday in rotation week 1, *Swordland Showdown — Voting* and *Alliance Championship — Registration*, which have no time of their own. That is correct, not noise: a window is named in the day's list precisely because it has no instant to remind you at.

*Proves:* the bold time is the **event**. `ping` is when the reminder arrives. If the bold time shows the ping instead, `/today` has regressed to showing lead-adjusted times — the bug fixed in Phase 3.

---

## 5. The reminder fires

Wait for now+1 — **not** now+6.

**Expect:** the reminder posts to the configured channel, up to 30 seconds late.

*Proves:* the lead is applied to the send, not to the display. The delay is correct and not a fault: the scheduler wakes on a fixed tick (`SCHEDULER_TICK_SECONDS`, 30 by default) rather than holding a timer per event, so a fire is picked up on the first tick at or after it comes due.

---

## 6. It was recorded

```bash
sqlite3 -box -header data/bearbot.db "
  SELECT fire_at, status, recorded_at FROM reminder_fires
  WHERE event_id = (SELECT id FROM events WHERE name = 'Smoke test');"
```

**Expect:** one row, `status` = `sent`.

**Scoped to your event on purpose.** Unscoped there will be several — the seeded phases the game times, and a row per daily summary. Dropping the `WHERE` is the quickest way to think this step has failed when it has not.

Read `fire_at` carefully — it is the instant the reminder was **due** (now+1), not the moment it was sent. That is what makes the next step work: the bot recognises a fire by when it was supposed to happen, so a late send still matches.

---

## 7. A restart does not repeat it

Stop the bot with Ctrl-C (the ops channel gets *Shutting down*), then start it again **before** now+6.

**Expect:** nothing. No second message.

```bash
sqlite3 data/bearbot.db "
  SELECT COUNT(*) FROM reminder_fires
  WHERE event_id = (SELECT id FROM events WHERE name = 'Smoke test');"
```

Still one row — and still `sent`, not a second row at the same instant.

*Proves:* the idempotency guarantee. The primary key on `(event_id, fire_at)` is what stops a restart loop from spamming a channel — the most visible failure this bot could have.

---

## 8. A reminder missed while down

Edit the event's time to now + 3 min. Then **stop the bot** and wait until that time has passed. Start it again.

**Expect, in order:**

| Where | What |
|---|---|
| Ops channel | ⚠️ `N reminder(s) came due while the bot was down and were not sent.` — **N, not 1**: the sweep counts every guild and every event, so a seeded phase or a daily summary that fell in the same window is counted too. What matters is that it is reported once |
| Database | `status` = `missed` on **your** row — scope it as in §6 |
| Reminder channel | **nothing** |

Then restart once more: the warning does **not** come back.

*Proves:* the deliberate choice not to catch up. A reminder that arrives an hour late still says "in 5 minutes", and a reminder that lies about its timing is worse than none — so it is recorded, reported once, and never sent. The `missed` row is what makes "once" true across restarts.

---

## 9. Rotation weeks

This is the `cycle` type — *"this weekday, but only in weeks 1 and 3 of the game's four-week rotation"*, as Swordland and Vikings run. It is unrelated to `interval`, which is "every N hours from an anchor" and never consults the rotation.

### 9a. Does the week filter work?

1. `/config` → **🔄 Rotation Week**. The prompt names the seven days it is asking about — *"this week is Mon 21 – Sun 27 Sep"* — because **"this week" alone is ambiguous on exactly the day people set this up.** On a Sunday, with a new rotation starting tomorrow, "right now" reads as the week about to begin while the bot means the one ending today. Answer for the week it names. Press **Week 1**.
2. Create two **cycle** events, both on today's weekday. In the rotation-weeks modal enter `1` for the first and `2` for the second.
3. `/today`.

**Expect:** the week-1 event appears, the week-2 event does not.

### 9b. Does the rotation advance?

Press **🔄 Rotation Week** again, this time **Week 2**. The bot back-dates the anchor by a week.

**Expect:** the panel now reads *"**Week 2** this week (Mon 21 – Sun 27 Sep) · week 3 from Monday 28 September"*, and `/today` swaps the two events — week 2 shows, week 1 does not.

The second line is the check worth making: it names the **next** boundary, which is what you can compare against the game. Being a week out used to stay invisible until a cycle event fired on the wrong week, a fortnight later.

*Proves:* the anchor is stored, not the current week, so the rotation keeps advancing by itself afterwards. This is also the path an admin takes when installing the bot mid-rotation — the game is already in some week, and they say which.

### 9c. The panel agrees with the scheduler

With the anchor a few weeks back, confirm `/config` and `/today` tell the same story: the week named in the panel is the week whose events appear.

*Proves:* both read `rotationWeek()` from [domain/schedule.js](../src/domain/schedule.js). If they disagree, one of them is doing its own arithmetic, which is the bug that rule exists to prevent.

> **Editing the anchor by hand?** `/today` re-reads the database on every call, but the scheduler keeps its own in-memory copy of each guild's config, refreshed when the bot saves. A raw `UPDATE guilds` reaches one and not the other — restart after one. Going through the panel needs no restart.

---

## 10. Standard events (Phase 4)

### 10a. A new server arrives stocked, and silent

Invite the bot to a server it has never been in.

**Expect:** `/config` shows **Events (9/25)** in three sections — **⏰ Needs a time** (Bear Trap, Vikings), **🗳️ Timed by the vote** (Swordland, Tri-Alliance), **✅ Ready** (the rest).

```bash
sqlite3 data/bearbot.db "SELECT COUNT(*) AS rows, COUNT(DISTINCT group_id) AS events, SUM(enabled) AS live FROM events WHERE guild_id = '<id>';"
```

Expect `21 | 9 | 13` — the 9 windows plus the 4 phases the game times itself.

*Proves:* an alliance is asked for three times, and nothing else.

### 10b. Nothing fires before you say so

Leave it overnight, or just check what the scheduler thinks is due.

**Expect:** messages only from the four game-timed phases, and only in their rotation weeks. Nothing from the eight untimed moments, ever — and nothing from the nine windows either, which reach people only through the digest (§11).

*Proves:* the promise the whole feature rests on. A server that has not finished setup is silent rather than wrong.

### 10c. A time is what switches a phase on

`/config` → **✏️ Edit Event** → Bear Trap. The editor names what each phase is waiting on, and only one marker means *you*:

| | |
|---|---|
| ⏰ | waiting for a time **from you** — the only highlighted button |
| 🗳️ | a vote decides it; nothing to do |
| 📅 | a window, named in the daily summary |
| ✅ | timed and running |
| ⏸️ | switched off by hand |

Phases needing something sort to the front, so what is left to do is the first thing you see.

Open **Bear Trap 1** and set a time.

**Expect:** `▶️ ... is on, HH:MM UTC`; the panel moves Bear Trap from **2 need a time** to **1**; and reopening the editor shows Bear Trap 1 fallen behind Bear Trap 2 with a ✅. Bear Trap 2 stays off — an alliance runs the two at different times, so timing one says nothing about the other.

Now open **Swordland Showdown**. Expect **Battle — Legion 1** and **Battle — Legion 2** as two distinguishable buttons, both 🗳️, and a caption saying the times come from the vote. Nothing there should look like your job.

*Proves:* there is no separate activate step, timing one phase does not switch on its siblings, and the editor never asks for an answer that does not exist.

### 10d. Enabling a group cannot wake an untimed phase

On Bear Trap while a phase is still waiting, press **Disable all** then **Enable all**.

**Expect:** it reports how many still need a time, and those stay off.

*Proves:* the guard that stops a well-meant "turn it all on" from scheduling a reminder at a placeholder time.

### 10e. Adding standard events to an existing server

On a server that predates this, hand-build two events with times of your own, then `/config` → **📚 Standard Events**.

**Expect:** the events are added — some live at hours the game fixes, untimed ones off. Your own hand-built events are untouched, including any that duplicate a preset: the bot cannot tell that your "Bear trap 1" means the same thing as its Bear Trap. Delete whichever you prefer.

Check the panel before you press it. A server with no standard events carries a 📚 line offering them; the line is **gone** afterwards, because it is derived rather than dismissed.

### 10f. And taking them away again

Press **📚 Standard Events** a second time.

**Expect:** not "already there" but an **offer to remove them**, naming how many of the nine hold times your leaders answered — so you know what you would be discarding. Press **🗑️ Remove the standard events**.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT COUNT(*) AS catalog_rows FROM events WHERE guild_id = '<id>' AND preset_key IS NOT NULL;"
```

**Expect:** `0`, and your two hand-built events still there **with their original times**. Then press 📚 once more and the standard events come back.

*Proves:* the round trip. Adding the standard list is safe to try because declining it later is one press, and removing is scoped to `preset_key` — it cannot reach an event an alliance built itself. Before this, pressing 📚 a second time dead-ended on "all 9 are already here" and the only way out was removing nine groups one at a time.


---

## 11. Moments, windows and the digest (Phase 4 · PR 2)

### 11a. Setup is three questions

On a freshly seeded server, `/config`.

**Expect** the **⏰ Needs a time** section to hold exactly two events, three phases between them:

> 🐻 **Bear Trap** — 2 phases, ⏰ **2 need a time**
> 🪓 **Vikings Vengeance** — 1 phase, ⏰ **1 need a time**

Below that, **🗳️ Timed by the vote** (Swordland and Tri-Alliance, whose legion times a vote decides), then **✅ Ready**.

*Proves:* nobody is asked for an answer that does not exist. Voting and registration have no hour to give, so they are not listed as unfinished setup.

### 11b. A window never sends on its own

Leave a Swordland voting day to run with no digest configured (`/config` → 📅 Daily Summary → blank).

**Expect:** nothing, all day, from the voting and registration phases.

```bash
sqlite3 data/bearbot.db "SELECT name, notify, enabled FROM events WHERE notify = 'digest' AND guild_id = '<id>';"
```

They are `enabled = 1` and still silent — `notify` decides delivery, not `enabled`.

### 11c. The digest says what is running

`/config` → **📅 Daily Summary** → `01:00, 08:00, 14:00` (the defaults). Wait for one, or set a time two minutes out.

**Expect**, on a Swordland voting day:

> 📅 **Today in the alliance** — _Monday 7 September · all times UTC_
> **🔄 Running now**
> ⚔️ **Swordland Showdown — Voting**
> > Cast your vote on the legion battle times!
> **⏰ Still to come today**
> 🐻 **Bear Trap — Bear Trap 1** — 20:00 UTC

Only **one** summary a day is pinged — the last one landing before the day's first event. The others post quietly. On a day whose first event is at 12:00 with the default times, that is the 08:00 one; with an event before 01:00, it falls back to the earliest.

*Proves:* the two kinds arrive together — what to do, and what to be online for.

### 11d. The evening summary previews tomorrow

Set a summary time **after** today's last event.

**Expect:** it still posts, saying *✅ Nothing left today* and listing **🌅 Tomorrow**.

*Proves:* a summary only ever looked at the rest of today, so it fell silent the moment the last event passed — on a normal day two of the three configured times said nothing. Tomorrow's preview is what makes the evening one worth having.

### 11e. A genuinely quiet day is still silent

On a day with nothing running **and** nothing tomorrow, no summary is posted at all.

*Proves:* three "nothing is happening" messages a day is how a channel teaches people to stop reading it. The preview must not defeat that.

### 11f. Officers hear about a form the day before it arrives

On the **Tuesday** of a Swordland week, check the officer summary. Swordland's form posts Wednesday at 00:00.

**Expect:** **📋 A form arrives tomorrow**, naming *Set the legion times* and the hour — even though the officers' day is otherwise busy.

*Proves:* the heads-up does not wait for a quiet day. An officer summary rarely is one, so tying it to the tomorrow preview would mean leaders met the question cold at midnight. Without an officer channel the same line rides along in **🎖️ For leaders**.

### 11g. An unanswered form is chased every day, not just at the end

Leave the Wednesday form unanswered and read the officer summary on **Wednesday, Thursday, Friday, Saturday and Sunday**.

**Expect:** **🗳️ Waiting on a time from you** naming both legion battles on *every* one of those days. On Wednesday, also **📋 Form posted today**.

*Proves:* the chase is keyed to the form, not to the battle. Keyed to the battle it was first raised on the Saturday — three days after the question was asked, with the vote result already stale. Check the bound too: Monday of the following week says nothing, because the occurrence is over.

### 11h. Officers

Set **🎖️ Officer Channel**. On a Sanctuary registration day, expect a second digest there, titled **🎖️ Today, for officers**, with the registration task — and that task **absent** from the member digest.

Clear the officer channel and repeat: the member digest now carries a **🎖️ For leaders** section instead. Nothing is ever dropped.

### 11i. One lead setting moves everything

`/config` → **⏱️ Reminder Lead** → 30 minutes.

**Expect:** the confirmation names how many events it moved. `/today` now shows `· ping` 30 minutes before each event — **except** the KvK phases, which stay at 30 by their own override, and any event where you picked a lead by hand.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT name, lead_override FROM events WHERE guild_id = '<id>' AND lead_override IS NOT NULL;"
```

*Proves:* `lead_override IS NULL` means "follow the server", and changing the server setting genuinely moves those events rather than only affecting new ones.


---

## 12. The officer form (Phase 4 · PR 3)

The one thing a human supplies each cycle: which hour the alliance voted the legions into, and when the Sanctuary rally is. Nobody can answer at setup, so the bot asks on the day.

### 12a. The form arrives — a day before what it times

Sanctuary asks on **Wednesday** for Thursday's rally, not on Thursday. A form on the day leaves no margin: the battle morning's 01:00 summary has to already know the time. The catalog build refuses a prompt sharing a day with what it times, so this cannot regress.


Set a prompt phase to fire shortly: `/config` → **✏️ Edit Event** → Swordland Showdown → **Set the legion times** → give it a time two minutes out.

**Expect**, in the **officer channel** (not the members'), pinging the leaders role:

> ⚔️ **Swordland Showdown — Set the legion times**
> ⚡ Set the times below. Members are told as soon as you do…
> _Nothing is sent until then._
>
> `[ 🗳️ Set times ]`

*Proves:* officer routing, and that the form asks rather than announces.

### 12b. Answering tells members and schedules the battles

Press **Set times**, enter `20:00` and `21:30`.

**Expect** three things at once:

| Where | What |
|---|---|
| The form | rewrites itself: *✅ Times set*, both hours listed, **and keeps its button** |
| Members' channel | an announcement carrying both times |
| `/today` | the two battles now listed on their day, at those hours |

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT name, time, enabled, time_set_by FROM events WHERE time_source IS NOT NULL;"
```

### 12c. One answer can time more than one phase

Open Sanctuary's form (Thursday) and set the battle to `20:00`.

**Expect:** the battle at **20:00** and the reward window at **20:30** — 30 minutes after, from the same answer. Correcting the battle moves both.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT name, time, time_offset FROM events WHERE preset_key = 'sanctuary_battle' AND time_source IS NOT NULL;"
```

*Proves:* a phase can be timed relative to another's answer rather than needing an hour of its own. A 23:50 battle puts rewards at 00:20, not 24:20.

### 12d. A typo is fixable where it was made

Press **Change times** and enter a **different** hour.

**Expect:** the battle reschedules and members are told again. *Proves:* the form is not spent after one use, which matters because a wrong hour is worse than none.

### 12d-ii. But re-sending the same hour does not ping the server twice

Press **Change times** again and submit the **same** times.

**Expect:** the officer message still updates, an ephemeral note saying the form was already answered and members were not pinged again — and **nothing new in the member channel**.

*Proves:* the two cases are told apart by whether anything actually moved. A changed hour must reach members, or they turn up an hour late; an identical re-submit has nothing to tell them. This matters most right after the failure below, where re-submitting is the natural thing to do.

### 12d-iii. The submission does not die on Discord's deadline

Worth its own step because it failed in production. Submit a form — ideally Sanctuary with several battles, the heaviest path — and watch the terminal.

**Expect:** the officer message rewrites itself with the times, and the log carries **no `DiscordAPIError[10062] Unknown interaction`**.

*Proves:* the handler acknowledges before it does its work. Discord allows **three seconds** for a first response; this path used to save, post any missed forms, edit the panel and send the `@everyone` announcement *before* answering, which is four round trips. When it overran, the times were saved and members were pinged but the officer's confirmation was lost — so the form still looked unanswered and pressing it again pinged everyone a second time.

### 12e. One bad time rejects the whole submission

Enter a valid hour and a nonsense one.

**Expect:** an error naming the bad field, **neither** time applied, and nothing sent to members.

*Proves:* half-setting would schedule one battle and leave the other silent — members would turn up for one and miss the other.

### 12f. Unanswered means silent, and says so

Leave a form unanswered and wait for the battle day.

**Expect:** no member reminder, and the officer digest carrying **🗳️ Waiting on a time from you**, naming what will not be sent.

*Proves:* the Phase 3 rule still holds — nothing is sent at a time nobody chose — but the silence is explained rather than mysterious.

### 12g. The next occurrence starts clean

This is the one worth taking seriously. After a completed cycle, wait for the **next** occurrence's form (Swordland: two weeks later).

**Expect:** the two battles back to `enabled = 0`, and the form asking again.

```bash
sqlite3 data/bearbot.db "SELECT name, enabled, time_confirmed FROM events WHERE phase_key LIKE 'battle_legion%';"
```

*Proves:* the reset. Without it the battles would still carry the **previous** cycle's hour and announce a battle at a time nobody set this time round — the failure the whole design exists to prevent.


---

## 13. A first-time server (onboarding)

The real test of this one: **invite the bot to a scratch server and follow only what it tells you.** No other knowledge. If you have to guess, that is the finding.

### 13a. It introduces itself

**Expect** a message in the server's system channel (or the first channel it can post in):

> 🐻 **BearTrapBot is here**
> I have added the **9 events** your alliance runs… They are switched **off** until three things are done.
> 1️⃣ Channel · 2️⃣ Rotation Week · 3️⃣ the 3 times

*Proves:* the bot does not sit silent after joining. Before this it seeded two dozen events, logged to a console nobody reads, and waited.

Rejoin a server that already has events: **nothing is posted**.

### 13b. The panel says what is blocking, and does not lie

`/config` on the fresh server.

**Expect**, in this order:

| Section | What is in it |
|---|---|
| ⚠️ No channel set | one line — nothing is sent at all |
| ⚠️ **Blocked — needs the rotation week** | Swordland, Tri-Alliance, King's Castle, KvK ×2, Vikings |
| ⚠️ **Blocked — needs the start date** | Bear Trap |
| 🗳️ Timed by the vote | Sanctuary |
| ✅ Ready | Alliance Championship |

*Proves:* the panel used to show King's Castle and the KvK phases under **✅ Ready** on a server with no rotation week — where they fire **zero times, ever**. An event is only "ready" if the scheduler would actually fire it.

### 13c. Following the steps clears it

Do them in order and watch the panel:

| After | Blocked sections | Reminders over 3 months |
|---|---|---|
| fresh join | 2 | — nothing sent, no channel |
| 1 · channel | 2 | 39 |
| 2 · rotation week | 1 | 61 |
| 3 · start date | 0 | 61 |
| the 3 times | 0 | **167** |

*Proves:* each step unlocks what the welcome said it would. The rotation week alone is worth 22 reminders — which is why silently omitting it was the worst of the three.

### 13d. `/help` matches reality

Run `/help` and read it against the server in front of you.

| Section | Expect |
|---|---|
| **⚙️ Server setup** | `/setup` listed **here**, not under a leftover "Other" heading |
| **🚀 Getting started** | `/setup` as step **1** — not the old tour of `/config` buttons, and no "Add Event" first step, since the events are already there |
| **📚 Where events come from** | the same counts the catalog has: all **9** added on joining, **4** live at hours the game fixes |
| **📝 Times only your leaders know** | Swordland, Tri-Alliance and Sanctuary asked **every round**; Viking asked **once** |
| **🎛️ The less obvious buttons** | 📚 removing as well as adding, and what ⚠️ **Reset server** clears |

**Expect** every figure to match what the server actually has — they are counted from the catalog at render time rather than written into the text, so a mismatch means the derivation broke, not that the prose went stale.

*Proves:* the two faults this section was rewritten for. `/setup` was landing under **📋 Other** because the grouping map listed only `/config`; and nothing in `/help` explained that 📚 removes or what Reset destroys, so the only way to find out was to press them.

---

## 14. Leaving and coming back (Phase 4 · PR 4)

A server's setup deliberately outlives the bot's membership. These three steps are the ones nobody would think to run, which is why the bug below survived.

### 14a. A server you have left goes quiet, and stays quiet

Remove the bot from the scratch server, then **restart it**.

**Expect:** a startup log line — *"Skipping 1 server(s) the bot is no longer in — their setup is kept for a re-add"* — and then **nothing**: no reminders attempted, no ops alerts, however long you leave it.

```bash
sqlite3 data/bearbot.db "SELECT guild_id, channel_id FROM guilds;"
```

The row is **still there**. That is the point: removal cancels the schedule, not the setup.

*Proves:* the fix for the bug this was written for. Startup used to arm every stored server, so a server the bot had been kicked from claimed a fire row, failed the channel fetch and raised an ops alert on every event, forever — visible only after the first restart following a removal.

### 14b. Re-adding restores everything, and says so

Invite the bot back.

**Expect:** a **🐻 BearTrapBot is back** message naming your reminder channel and how many events are live — *not* the three-step welcome, and **no** reseeding. Then check `/today` and a reminder: your old times are intact.

*Proves:* an accidental kick costs nothing. Before this the re-add was completely silent, so there was no way to tell whether the setup had survived.

### 14b-ii. The commands come back too

Still in the re-added server, type `/` and count the bot's commands. **All of them** should be there.

This is worth its own step because it is the one thing a removal takes that the database cannot restore. Discord drops a **guild's** commands when the bot leaves that guild, and the bot's `commands_hash` only records what *it* last sent — so it used to log `Slash commands unchanged — skipping` and never register again. The server came back with its setup intact and no way to reach it.

It only bites a guild-scoped registration (`DEV_GUILD_ID`), since a global set is not tied to any one server. Restart with `DEV_GUILD_ID` set to the scratch server to exercise it, and expect the log to say **`Discord's command set for guild:… has drifted from ours — re-registering`**.

*Proves:* the startup check asks Discord what it actually holds instead of trusting the stored hash.

### 14c. Reset means reset, and starts you over

`/config` → **⚠️ Reset server**.

**Expect** a confirm naming what goes **and** what stays. Press **Cancel** first: nothing changes. Then do it for real.

| After confirming | |
|---|---|
| The screen | **Step 1 of 6** — the guided setup, from the first question |
| `/config` | **⚠️ No channel set**, everything blocked or needing a time |
| The 21 event rows | replaced, all dormant |
| `/accounts` | **unchanged** — this resets reminders, not your members |

*Proves:* starting over no longer means editing the database. Check `/accounts` and a gift code specifically: the confirm promises they survive, and a reset that quietly took them would be the worst possible bug here.

### 14d. A failed send is recorded as failed

Point an event at a channel the bot cannot post in (deny it **Send Messages**), and wait for it to come due.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT event_id, fire_at, status FROM reminder_fires ORDER BY fire_at DESC LIMIT 5;"
```

**Expect:** `status` = **`failed`**, the matching ops alert — and **nothing re-sent**, on the next tick or the next restart.

*Proves:* the row is claimed before the send, so the ledger used to file a failure as `sent`. It now records what happened without releasing the claim: a reminder that arrives late lies about its timing, so a failure is reported, never retried.

---

## 15. Setting up partway through a week (Phase 4 · PR 5)

The case this was written for: a server set up on the **Thursday** of a rotation week had already missed that week's forms, so six battles fired with no time and nothing could supply one.

### 15a. Setup only asks for what the week needs

On a fresh server, choose a rotation week that does **not** run Viking — week 1 or 3.

**Expect:** two time questions, both Bear Trap, and **no Viking**. Each says when it first runs — *"first runs Saturday 3 October"*. Choose week 2 or 4 instead and Viking is asked as well.

Answering the rotation week can drop the step count (6 → 5). That is correct: until it is answered there is no way to know which weeks are in play, so nothing is hidden on a guess.

*Proves:* a question about an event a fortnight away no longer sits beside one needed in two days with nothing to tell them apart. Viking is still listed under **⏰ Needs a time** in `/config` — deferred, not dropped.

### 15b. The forms you missed arrive anyway

Set the rotation so that a registration day has already passed this week — on a Thursday, answer **week 3** — and finish setup.

**Expect**, in the officer channel, straight away:

| Form | Was due |
|---|---|
| ⚔️ Swordland — Set the legion times | Wednesday 00:00 |
| 🤝 Tri-Alliance — Set the legion times | Wednesday 00:00 |
| 🏰 Sanctuary — Set the battle time | Thursday 00:00 |

The finish screen names them too — **📋 3 forms are waiting for you** — with what each one times.

Fill them in and check `/today`: the weekend battles now have real times.

*Proves:* the exception to "never send late", and why it is one. A *reminder* that arrives late lies about its timing, so it is never re-sent. A *question* asked late is still answerable.

### 15c. It does not post twice, and it stops when it is pointless

Restart the bot. **Expect:** nothing re-posted — the claim is keyed to the instant the form was originally due.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT event_id, fire_at, status FROM reminder_fires ORDER BY fire_at DESC LIMIT 6;"
```

Then the bound: set the rotation so that the week's battles are all **past** (on a Monday, answer so last week was the Swordland week). **Expect:** no forms posted. Chasing a time for a battle that has happened is the thing this must never do.

### 15d. Viking asks once, then stops

Reach a Viking week (2 or 4) without having set the Viking time.

**Expect:** a **🪓 Set the viking time** form in the officer channel on the **Monday**, a day before the first hunt. Answer it, and Tuesday's and Thursday's hunts fire at that hour.

Then wait for the next Viking week — a fortnight on. **Expect:** **no form**, and the time still set.

```bash
sqlite3 data/bearbot.db \
  "SELECT name, time, time_confirmed FROM events WHERE time_source = 'viking_time';"
```

`time_confirmed` is still `1`, and the skipped form is recorded as `skipped` rather than `sent`.

*Proves:* a form for a time the alliance sets once must not behave like a vote-decided one. Clearing it every fortnight would silence the hunt for anyone who did not re-answer — and the per-occurrence forms must *still* clear, which §12g checks.

---

## 16. Several times from one form (Phase 4 · PR 6)

Viking runs twice a week at two different hours, and Sanctuary can hold several battles in a day — how many depending on registration. Both were modelled as one time.

### 16a. Viking's two hunts keep their own hours

Reach a Viking week (2 or 4) and answer its Monday form: **two** fields now, Tuesday and Thursday.

Give them different hours — say `20:00` and `21:30`.

**Expect:** Tuesday's hunt fires at 20:00 and Thursday's at 21:30. One shared hour was the bug.

```bash
sqlite3 -box -header data/bearbot.db \
  "SELECT name, time FROM events WHERE time_source LIKE 'viking%';"
```

### 16b. Sanctuary asks how many before it asks when

On a Sanctuary Thursday, press **Set times** on the officer form.

**Expect:** *How many **battles** are you running?* with buttons **1–8** — not a modal. Press **3**, and the modal asks for exactly three times.

*Proves:* the count is a real answer, not a guess. It is what tells the bot which battle rows are not running this week, and so which it must stop chasing a time for.

### 16c. Three battles, one reward summary

Answer `13:00`, `14:00`, `17:00`.

**Expect:**

| Where | What |
|---|---|
| Members | three reminders, at those hours |
| Officers | **one** message at **17:30** — the last battle plus 30 minutes |
| That message | `13:00 — 19½h left · 14:00 — 20½h left · 17:00 — 23½h left` |
| Battles 4–8 | nothing, all week |

Check the figures against a clock: each window runs 24 hours from its own battle, and the message goes out at 17:30.

*Proves:* a reminder per battle would be up to eight officer pings on a Friday, and only a summary can state every window at once. Both the hour and the wording are worked out when you answer, not at send time — which is why the row takes no lead: sending it early would make every figure wrong by exactly that much.

### 16d. More than five asks in two pages

Press **Set times**, choose **7**.

**Expect:** a modal for times 1–5, then *"✅ Saved 5 of 7. 2 to go."* with a **Set the rest (2/2)** button, then a modal for 6–7. Discord allows five inputs in one modal, which is the only reason this is two steps.

### 16e. Abandoning the second page leaves the rest visible

Do 16d again but **dismiss** the "Set the rest" message without filling it in. Then read the officer summary.

**Expect:** **🗳️ Waiting on a time from you** naming the **two** battles you did not set — and `/config` showing Sanctuary still outstanding.

```bash
sqlite3 data/bearbot.db \
  "SELECT expected_count FROM events WHERE phase_key = 'battle_time_prompt';"
```

`7`, because the count is written before the times.

*Proves:* the hole this had to avoid. Reading "answered" as "any time is in" would have left those two battles silent with nothing chasing them — the same defect as the missed forms in §15, reintroduced by the fix for something else.

### 16f. And it does not nag about battles that are not running

Answer **3** of 8 correctly, then read the officer summary every day until the battle.

**Expect:** **nothing** about Sanctuary. Not "5 waiting".

*Proves:* the other direction of the same rule. Before the count, `/config` shows Sanctuary as **one** open question rather than nine.

---

## 17. When something fails

| Symptom | Where to look |
|---|---|
| A slash command is missing from Discord | Registration failed, and Discord keeps its own copy — so it still has the previous set, and anything added or renamed since is absent. The ops channel now says so; `SELECT * FROM meta;` showing no `commands_hash:` row confirms it never succeeded. Fix with `npm run commands:deploy`, which forces it past the hash and prints the cause. Most often the bot was invited without the **`applications.commands`** scope |
| No startup alert | `OPS_WEBHOOK_URL` in `.env`. A deleted webhook logs `ops webhook rejected the alert: HTTP 404` locally and nothing remotely |
| No reminder at all | Is the channel set? Is the event enabled? Does `/today` list it? |
| Reminder at the event time, not the ping time | The lead is not reaching the scheduler — [domain/schedule.js](../src/domain/schedule.js) |
| Fires twice | The idempotency check. Compare `fire_at` against the tick boundary; a `fire_at` that moves between ticks defeats the primary key |
| Cycle event never appears | The panel lists it under **⚠️ Blocked — needs the rotation week**. Without an anchor a cycle event cannot be placed and never fires |
| Cycle event fires on the wrong week | Off by one is usually a Sunday setup: the prompt asks about the week **ending** today, not the one starting tomorrow. Read the dates it names, and check the panel's *"week N from Monday …"* line against the game |
| Times look hours off | Everything is UTC. Compare against `date -u`, not your own clock |
| A digest never arrives | Is it on? `/config` → 📅 Daily Summary. An empty day sends nothing by design |
| An existing server started getting daily summaries after the upgrade | Shouldn't — migration 007 turns `digest_enabled` off for every server that predates the feature. Check `SELECT guild_id, digest_enabled FROM guilds;`; a pre-existing row reading `1` means the migration ran before that line was added |
| A new server gets no daily summary | The opposite side of the same line: only rows existing at migration time are switched off. A guild created afterwards takes the default of `1` |
| Setup says "complete" but a battle has no time | Shouldn't — an overdue form is a step. If it happens, compare `setupSteps` against `openQuestions`: a question open with no matching step is the bug |
| A reminder for an event that has already finished | A `repeat_days` overrunning its `end_day`. The Championship ran Wed–Sun when it ends Friday, so officers got a nudge for two days after it was over. `catalog.test.js` now asserts no phase covers a day past `end_day` |
| A phase never sends its own message | Check `notify`. A `digest` phase is a window and never fires alone — that is not a fault |
| Reminders ignore the server lead | That event has its own `lead_override`. Open it and pick the lead again, or check the panel field |
| A summary never arrives in the evening | It posts only when there is something to say — today's remainder, or tomorrow if today is done. A day with nothing either side is silent by design |
| The officer form never arrives | Is an officer channel set? Without one it falls back to the reminder channel. The phase fires at 00:00 UTC on its day |
| A form for this week never came, because we set up late | It should arrive on the next config change or restart. If it does not, the event it times has already passed — the catch-up stops there on purpose, since nobody could act on the answer |
| The same form posted twice | Shouldn't happen: the catch-up claims the instant the form was originally due. Compare `fire_at` on the two `reminder_fires` rows; two different instants means two genuine occurrences |
| Viking's form keeps coming back every fortnight | Its time is not set. Check `time_confirmed` on the `viking_time` row — once it is `1` the form records `skipped` and stops posting |
| Setup didn't ask for Viking's time | By design, in a week Viking does not run. Its form asks on the Monday of week 2 or 4, and `/config` lists it under **⏰ Needs a time** meanwhile |
| Nothing posts to a private channel | The bot needs **View Channel**, **Send Messages** and **Embed Links** there. `/config` marks the field ⚠️ and names what is missing |
| I picked a role and cannot get back to @everyone | Fixed — open **🏷️ Role** and press **↩️ Ping @everyone**. The picker also shows what is set now. It used to require exactly one choice, because Discord defaults a select to `min_values: 1` and we never set it; **🎖️ Officer Channel** and **🎖️ Leaders Role** had the same fault and the same button |
| The message arrives but nobody is pinged | The role is not mentionable. Turn on **"Allow anyone to @mention this role"** in the role settings, or give the bot **Mention @everyone, @here and All Roles**. `/config` warns about this too — it is the one failure that produces no error |
| A battle fires at last cycle's time | The reset failed. Check `time_confirmed` on the battle rows after the form fires — it should be 0 until someone answers |
| Members were never told the times | The announcement needs a reminder channel. The times are still saved and the battles still scheduled |
| A seeded event never fires | Is it still under **⏰ Needs a time**? A dormant phase is `enabled = 0` by design — give it a time and it switches itself on |
| A new server got no standard events | Seeding only runs for a server with **no** events at all, so a re-add never overwrites — it gets **🐻 BearTrapBot is back** instead. Use **📚 Standard Events** to add them |
| A re-added server still has its old setup | By design: removal cancels the schedule, not the setup, so an accidental kick costs nothing. To start over use `/config` → **⚠️ Reset server** |
| Reminders for a server the bot has left | Fixed — startup skips any guild the client is not in, and logs how many it skipped. If you still see them, check that log line and that the guild really is gone from Discord |
| A `sent` row but nobody got the message | Look for `failed` rather than `sent`: the row is claimed before the send and corrected after. A `failed` row has a matching ops alert naming the reason |
| Two of the same event | Seeding cannot tell a hand-built "Bear trap 1" from its own Bear Trap preset, because yours has no `preset_key`. Delete whichever you prefer |

A step that fails is worth reporting either way — it is a bug in the bot, or a bug in this document.

## See also

- [DATABASE.md](DATABASE.md) — opening the database, and a query per feature
- [PHASES.md](PHASES.md) — what each phase delivers and what it left behind
- [domain/schedule.js](../src/domain/schedule.js) — the scheduling rules this checklist exercises
