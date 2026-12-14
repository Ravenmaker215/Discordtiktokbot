# Discord creator alerts

Post TikTok and Twitch live alerts and new public YouTube uploads to Discord. Everyone can use `/help` for a private guide. Only people with Manage Server can change the server settings.

## Updating an existing Railway bot

1. Back up the existing data volume. Keep the existing `DATA_FILE` and `TWITCH_DATA_FILE` paths. The bot stores YouTube watches and server settings next to `DATA_FILE`.
2. Upload the contents of the update folder at the root of the GitHub repository. Keep the `src`, `test` and `scripts` directories intact and include `package.json` for the new HTML and feed parser. No credentials or live data belong in GitHub.
3. Keep the Railway start command `npm run commands:deploy && npm start`. This registers the new commands and updates permissions for the old ones. Run one replica with a persistent volume. For example, with a volume mounted at `/app/data`, use `DATA_FILE=/app/data/watched-users.json` and `TWITCH_DATA_FILE=/app/data/twitch-watched-users.json`.
4. After deployment, check the logs for slash command deployment and YouTube polling. Check `/tiktok list` and `/twitch list`. Existing entries keep their destinations and role pings. They remain under manager control.
5. Run `/alerts setup` in Discord. Choose your own roles and text or announcement channels.

## Server managers

```text
/alerts setup role:@Creators channel:#streams youtube_channel:#videos
/alerts settings
/alerts disable
```

The optional YouTube destination defaults to the stream channel. Changes to these destinations apply to member entries without an explicit manager override. Give the creator role to people you trust. The bot checks who added the entry in Discord. It does not verify ownership of the external account. Removing a role or disabling access stops members from making further changes. Existing alerts continue until removed.

Managers can add or update any account and optionally set a specific destination and notification role. The notification role is separate from the role that grants permission to add accounts.

```text
/youtube add creator:@YourHandle channel:#videos role:@VideoAlerts
/twitch add username:yourname channel:#streams role:@LiveAlerts
```

## Creators

Type `/help` in the server. These examples use Discord's slash command fields.

```text
/youtube add creator:@YourHandle
/tiktok add username:yourname
/twitch add username:yourname
/youtube customize creator:@YourHandle description:New episode! image:https://example.org/cover.png
/youtube check creator:@YourHandle
/youtube list
/youtube customize creator:@YourHandle reset:both
/youtube remove creator:@YourHandle
```

All three platforms support `add`, `customize`, `check`, `list` and `remove`. Use `username` for streams and `creator` for YouTube. Choose a direct public HTTPS image URL and up to 1,500 characters of text. Use `reset` to restore the default image, description or both. The private preview never pings a role. Members only manage accounts they added. Ask a manager for help with older entries.

Twitch supplies the game automatically. On TikTok, use `/tiktok game username:yourname game:Chess` or `/tiktok cleargame username:yourname`.

YouTube accepts an @handle, a channel URL or a channel ID beginning with UC. Use the channel ID if a handle lookup fails. No YouTube key is required. The first read skips all existing videos. The bot checks the public feed every five minutes by default (optional `YOUTUBE_POLL_SECONDS`). Shorts and other items in the feed can appear. Feed delays and long downtime can cause late or missed alerts.

## New installation

- Install Node.js 22.12 or newer. Run `npm install`. Use `npm run check` and `npm test` for offline checks.
- In the [Discord Developer Portal](https://discord.com/developers/applications), invite the bot with the bot and applications.commands scopes. Give it View Channel, Send Messages and Embed Links in every destination. For pings, the notification role must be mentionable or the bot must have permission to mention it.
- Set `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` in Railway variables or a local `.env`. Set `DISCORD_GUILD_ID` to limit commands to one server. Otherwise they register globally.
- To enable Twitch, register an application in the [Twitch Developer Console](https://dev.twitch.tv/console/apps). Set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. Twitch is optional.
- Register the commands with `npm run commands:deploy` and start the bot with `npm start`. Keep API credentials private.

The TikTok integration uses `tiktok-live-connector` and may need updates when TikTok changes its site.
