# Valorant Daily Shop Discord Bot

A Node.js Discord bot that authenticates through a Riot browser login, stores a local session file, fetches your Valorant daily shop, resolves skin names and icons, and posts the shop automatically every day at 8:00 AM in the `Asia/Manila` timezone.

## Stack

- Node.js
- `discord.js@14`
- `node-cron`
- `axios`
- `dotenv`

## Files

- `bot.js` - Discord client, slash commands, cron scheduler, browser login bootstrap
- `valorant.js` - Riot browser auth flow, session storage, entitlements, storefront fetch, skin metadata resolver
- `.env.example` - environment variable template

## Setup

1. Install Node.js 18 or newer.
2. Create the project and install dependencies:

```bash
npm init -y
npm install discord.js@14 node-cron axios dotenv
```

3. Copy `.env.example` to `.env` and fill in your values.
4. Make sure `.env` and `.riot-session.json` stay in `.gitignore` and never share your Discord token or Riot session file.
5. Run the Riot login bootstrap once:

```bash
npm run login
```

6. Complete Riot login in your browser.
7. Copy the final `https://playvalorant.com/opt_in#access_token=...` URL from the browser address bar.
8. Paste that full URL into the terminal prompt.
9. Start the bot:

```bash
node bot.js
```

## Environment Variables

```env
DISCORD_TOKEN=your_discord_bot_token
DISCORD_CHANNEL_ID=your_target_channel_id
RIOT_REGION=ap
TIMEZONE=Asia/Manila
CRON_SCHEDULE=0 8 * * *
BOT_TITLE=Valorant Daily Shop
RIOT_SESSION_FILE=.riot-session.json
```

## Create the Discord Bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications).
2. Click `New Application`, give it a name, and open it.
3. Open the `Bot` tab and click `Add Bot`.
4. Under `Privileged Gateway Intents`, no extra intents are required for this bot.
5. Under `Token`, copy the bot token into `DISCORD_TOKEN`.
6. Open `OAuth2` -> `URL Generator`.
7. Select scopes:
   - `bot`
   - `applications.commands`
8. Select bot permissions:
   - `Send Messages`
   - `Embed Links`
   - `View Channels`
9. Open the generated invite URL and add the bot to your server.
10. Enable `Developer Mode` in Discord, right-click your target channel, and copy its ID into `DISCORD_CHANNEL_ID`.

## Commands

- `/login` - opens Riot login in your default browser, then waits for the final redirect URL in the bot terminal
- `/shop` - manually fetches and posts the current daily shop

## Features

- Uses interactive Riot browser login instead of storing username/password in `.env`
- Uses Riot's registered `https://playvalorant.com/opt_in` redirect because localhost redirect URLs are rejected
- Saves the Riot access token, entitlements token, PUUID, and account label to a local session file
- Fetches `SkinsPanelLayout` from Riot's current `store/v3/storefront` endpoint, with fallback support for the older v2 route
- Resolves each skin UUID with `https://valorant-api.com/v1/weapons/skinlevels/{uuid}`
- Posts automatically every day at 8:00 AM `Asia/Manila`
- Supports `/shop` for manual posting and `/login` for session refresh
- Logs errors clearly and keeps the bot running if the shop fetch fails

## Important Limitation

Riot browser sessions obtained through this unofficial flow are not permanent. The saved bot session will eventually expire, and when it does you must run `/login` again or use:

```bash
npm run login
```

If you need a truly unattended setup, this browser-token approach is not enough by itself because Riot does not provide a long-lived refresh token for this unofficial flow.

## Run with PM2

Install PM2 separately:

```bash
npm install -g pm2
```

Then run:

```bash
pm2 start bot.js --name valorant-shop-bot
pm2 save
pm2 startup
```

Useful PM2 commands:

```bash
pm2 logs valorant-shop-bot
pm2 restart valorant-shop-bot
pm2 stop valorant-shop-bot
```

## Notes

- `RIOT_REGION` defaults to `ap`, but set it to your real shard such as `na`, `eu`, `ap`, or `kr`.
- Riot's unofficial auth flow can change without notice, so this bot may require maintenance later.
- Treat `.riot-session.json` like a password. It contains live Riot auth material and should never be shared or committed.
