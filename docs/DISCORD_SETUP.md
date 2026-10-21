# Discord setup: bot token, permissions and invite

This guide covers setting up BearTrapBot's Discord application from scratch. It ends with a token in your `.env` and the bot in your server.

> **Key idea:** the token has no permissions of its own. It's just the bot's password. What the bot can do is set in two other places:
>
> | Setting | Where | Controls |
> |---|---|---|
> | **Bot token** | Developer Portal → **Bot** → **Token** | Logging in as the bot |
> | **Gateway intents** | Developer Portal → **Bot** → **Privileged Gateway Intents** | Which events Discord sends the bot |
> | **Server permissions** | The invite link (**Installation** page or **OAuth2 URL Generator**), then the server's role and channel settings | What the bot is allowed to do in each server |
>
> So "what do I check before generating the token" means the **Bot page settings in Step 2**. The permissions you tick in Step 4 go into the invite link, not the token.

---

## What you need

- A Discord account. Turn on two-factor authentication: Discord asks for it when you reset a token, and it protects the bot.
- A server where you have the **Manage Server** permission. Use a test server first.
- Somewhere safe to keep the token, such as a password manager.

---

## Step 1: Create the application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application** (or **Create App**).
2. Enter a name, e.g. `BearTrapBot`, accept the terms and click **Create**.
3. On **General Information**, optionally set an icon and description. Members see these on the bot's profile.
4. Note the **Application ID**. It's the `client_id` in the invite link (Step 4). It isn't secret.

---

## Step 2: Configure the Bot page (before you generate the token)

Open **Bot** in the left sidebar and set the following.

### Authorization Flow

| Setting | Set to | Why |
|---|---|---|
| **Public Bot** | **Off** while testing or for private use. **On** only if other people should be able to add the bot to their servers. | When off, only you (or your team) can invite it. |
| **Requires OAuth2 Code Grant** | **Off** | BearTrapBot has no web login flow. Turning this on breaks the normal invite link. |

### Privileged Gateway Intents

| Intent | Set to | Why |
|---|---|---|
| **Presence Intent** | **Off** | Not used. |
| **Server Members Intent** | **Off** | Not used. |
| **Message Content Intent** | **Off** | Not used yet. The bot only connects with the non-privileged `Guilds` intent ([src/app.js](../src/app.js)). |

> The planned "scan Discord channels for gift codes" feature (Phase 5) will need **Message Content Intent**. Leave it off until that ships and `DISCORD_CODE_SOURCE_ENABLED` exists.
>
> Since **June 10, 2026**, an app can keep toggling privileged intents freely until it's visible to **10,000 users** across all its servers. After that you must [apply for privileged intent access](https://docs.discord.com/developers/gateway/getting-started-with-privileged-intent-review).

Click **Save Changes** if the portal shows the save bar.

---

## Step 3: Generate the token

1. Still on the **Bot** page, find the **Token** section and click **Reset Token**.
2. Confirm. Discord may ask for your password or 2FA code.
3. **Copy the token right away.** Discord shows it only once. If you lose it, reset it again, which invalidates the old one.
4. In the project folder, copy `.env.example` to `.env` and paste the token:

   ```env
   DC_TOKEN=paste-your-token-here
   ```

**Keep it secret**
- `.env` is already in `.gitignore`. Never commit the token, paste it in chat, or put it in screenshots or issues.
- Anyone with the token has full control of the bot.
- **If it leaks, reset it at once** (Bot → Token → Reset Token) and update `.env`. Discord also resets tokens it finds in public GitHub repositories.
- On a server or VPS, keep `.env` readable only by the user running the bot (`chmod 600 .env`).

---

## Step 4: Choose the invite scopes and permissions

Set these once on the **Installation** page and Discord keeps a reusable invite link.

1. Open **Installation** in the left sidebar.
2. **Installation Contexts**: tick **Guild Install** only. Untick **User Install**. BearTrapBot works only inside servers and ignores DMs.
3. **Install Link**: choose **Discord Provided Link**.
4. **Default Install Settings → Guild Install**:
   - **Scopes**: `bot` and `applications.commands`.
   - **Permissions**: exactly the four in the table below.
5. Click **Save Changes**.

### Permissions to tick

| Permission (portal name) | Why BearTrapBot needs it | What breaks without it |
|---|---|---|
| **View Channels** | Opens the reminder channel, the gift-code notification channel, and the `/config` panel message to edit it | Reminders fail with *Missing Access*, and the panel stops refreshing |
| **Send Messages** | Posts reminders | Reminders fail with *Missing Permissions* |
| **Embed Links** | Posts "New gift code" announcements as embeds | Announcements fail or show no embed |
| **Mention Everyone** (shown in server settings as *Mention @everyone, @here, and All Roles*) | Reminders ping `@everyone` by default, or a role that may not be mentionable | The reminder posts, but **nobody gets notified** |

Permission integer for exactly these four: **`150528`**.

**Don't tick** Administrator, Manage Server, Manage Roles, Manage Channels, Manage Messages, Kick/Ban Members, or anything else. The bot doesn't need them, and extra permissions only raise the damage if the token ever leaks.

> **Planned additions (don't add yet)**
> - **Read Message History**, for the Discord gift-code source (Phase 5). The integer becomes `216064`.
> - **Send Messages in Threads**, only if you point reminders at a thread.

### Alternative: build the link by hand

Use **OAuth2 → OAuth2 URL Generator** with the same scopes and permissions, or fill in this template:

```
https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&permissions=150528&integration_type=0&scope=bot+applications.commands
```

---

## Step 5: Add the bot to your server

1. Copy the **Install Link** from the Installation page (or the URL from Step 4) and open it in a browser.
2. Choose **Add to server**, pick your server and click **Authorize**. You need **Manage Server** there.
3. The bot joins with a role named after it that carries the permissions you picked.
4. **Check the reminder channel.** Channel permission overrides can still block the bot:
   - Right-click the channel → **Edit Channel** → **Permissions**.
   - Make sure the bot's role isn't denied View Channel, Send Messages, Embed Links or Mention Everyone.
   - For a **private** channel, add the bot's role to it explicitly.

---

## Step 6 (optional): Instant slash commands while testing

Global slash commands can take up to an hour to show up. For a test server, register them there instead, where they appear immediately.

> **Only do this for a bot that lives in one server.** A guild registration *replaces* the global one for that server rather than adding to it, so while `DEV_GUILD_ID` is set, every **other** server keeps whatever was registered globally last — usually an older, shorter command list. The bot warns about this on startup when it is in more than one server.
>
> It also leaves a mark: a server's own commands **shadow** the global ones of the same name, and keep doing so after you unset `DEV_GUILD_ID`. Clear them once with `npm run commands:clear -- <serverId>`.


1. In Discord, go to **User Settings → Advanced** and turn on **Developer Mode**.
2. Right-click your test server's icon and choose **Copy Server ID**.
3. Add it to `.env`:

   ```env
   DEV_GUILD_ID=123456789012345678
   ```

Then remove `DEV_GUILD_ID` — in production and as soon as the bot is in more than one server — so commands register globally again.

---

## Check it works

```bash
nvm use
npm install
npm run dev
```

You should see:

```
✅ Logged in as BearTrapBot#1234
🔧 Registered 9 commands in dev guild 123456789012345678   (or "… global commands")
```

In the server:
1. The bot shows as online in the member list.
2. `/config` opens the panel (needs Manage Server).
3. Set **📢 Channel**, add a daily event a couple of minutes ahead with lead `0`, and wait for the reminder to post and ping.

If the bot exits with `❌ Invalid environment: DC_TOKEN is required`, `.env` is missing or the variable is empty.

---

## Growing the bot

| Milestone | What Discord requires |
|---|---|
| **Other people install it** | Turn **Public Bot** on (Step 2). |
| **~75 servers** | Discord emails you a link to apply for verification early. |
| **100 servers** | The app must be **verified** to join more servers ([How do I get my app verified?](https://support-dev.discord.com/hc/en-us/articles/23926564536471-How-Do-I-Get-My-App-Verified)). |
| **10,000 users** (across all servers) | You must apply to keep any **privileged intent**, e.g. Message Content for the Phase 5 gift-code source ([privileged intent review](https://docs.discord.com/developers/gateway/getting-started-with-privileged-intent-review)). |

---

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `Login failed` / `An invalid token was provided` | The token was reset or copied wrong. Reset it (Step 3) and update `.env`. |
| `Used disallowed intents` | A privileged intent is requested but not enabled on the Bot page. The current code requests none, so check for local changes. |
| Slash commands don't appear | The invite lacked the `applications.commands` scope: re-invite with the Step 4 link. |
| Some commands appear, but not all of them | A scope mismatch. If `DEV_GUILD_ID` is set, only that server has the current list and the rest see the older global one — unset it and restart. If a server was once a `DEV_GUILD_ID`, its own commands shadow the global ones for ever: run `npm run commands:clear -- <serverId>` once. |
| A global command change hasn't appeared | Global registration can take up to an hour to propagate. The log line `Registered N global commands` confirms Discord accepted it. |
| Reminder not sent, log shows `Missing Access` | The bot can't see the channel: check the channel overrides (Step 5). |
| Reminder posted but nobody pinged | The bot lacks **Mention Everyone**, or a channel override denies it. |
| Saving **Public Bot: Off** gives an error about the install link | Set **Installation → Install Link** to **None** first, then turn Public Bot off. Invite with the OAuth2 URL Generator instead. |
| "You need the Manage Server permission" | Expected for `/config` and `/giftcode-status`. Ask a server admin. |

---

**References:** [Discord: Getting started](https://docs.discord.com/developers/quick-start/getting-started) · [Permissions reference](https://docs.discord.com/developers/topics/permissions) · [Privileged intent review](https://docs.discord.com/developers/gateway/getting-started-with-privileged-intent-review) · [App verification](https://support-dev.discord.com/hc/en-us/articles/23926564536471-How-Do-I-Get-My-App-Verified)
