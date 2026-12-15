import { ActivityType, Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { config, requireBotConfig } from './config.js';
import { handleInteraction } from './interactions.js';
import { LiveWatcher } from './live-watcher.js';
import { SettingsStore, WatchStore } from './storage.js';
import { TikTokLiveChecker } from './tiktok-checker.js';
import { TwitchLiveChecker } from './twitch-checker.js';
import { normalizeTwitchUsername } from './twitch-usernames.js';
import { fetchChannelFeed, normalizeChannelId } from './youtube.js';

requireBotConfig();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const settings = new SettingsStore(config.settingsFile);
const services = {
  tiktok: {
    store: new WatchStore(config.dataFile),
    checker: new TikTokLiveChecker({ signApiKey: config.tiktokSignApiKey }),
    pollMs: config.pollMs
  },
  twitch: {
    store: new WatchStore(config.twitchDataFile, normalizeTwitchUsername),
    checker: new TwitchLiveChecker({
      clientId: config.twitchClientId,
      clientSecret: config.twitchClientSecret
    }),
    pollMs: config.twitchPollMs
  },
  youtube: {
    store: new WatchStore(config.youtubeDataFile, normalizeChannelId),
    checker: { fetchStatus: fetchChannelFeed },
    pollMs: config.youtubePollMs
  }
};
const watchers = [];

const activityTypes = {
  PLAYING: ActivityType.Playing,
  STREAMING: ActivityType.Streaming,
  LISTENING: ActivityType.Listening,
  WATCHING: ActivityType.Watching,
  COMPETING: ActivityType.Competing
};

function applyBotPresence(readyClient) {
  if (!config.botActivityName) {
    readyClient.user.setStatus(config.botStatus);
    return;
  }

  readyClient.user.setPresence({
    status: config.botStatus,
    activities: [
      {
        name: config.botActivityName,
        type: activityTypes[config.botActivityType] ?? ActivityType.Playing
      }
    ]
  });

  console.log(
    `Discord activity set to ${config.botActivityType.toLowerCase()} ${config.botActivityName}.`
  );
}

async function resolveLegacyGuild(channelId) {
  const id = channelId || config.defaultAlertChannelId;
  if (id) {
    try {
      const channel = await client.channels.fetch(id);
      if (channel?.guildId) return channel.guildId;
    } catch {
      console.warn('Could not find the old alert channel ' + id + '.');
    }
  }
  const guild =
    config.discordGuildId ||
    (client.guilds.cache.size === 1 ? client.guilds.cache.first().id : null);
  if (!guild) console.warn('An older watch has no identifiable server. Check DISCORD_GUILD_ID.');
  return guild;
}

const readyPlatforms = new Set();
client.once(Events.ClientReady, async (readyClient) => {
  console.log('Logged in as ' + readyClient.user.tag + '.');
  applyBotPresence(readyClient);
  for (const [platform, service] of Object.entries(services)) {
    try {
      await service.store.migrateLegacy(resolveLegacyGuild);
      readyPlatforms.add(platform);
      if (platform === 'twitch' && !config.twitchEnabled) {
        console.log(
          'Twitch alerts disabled. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET to enable them.'
        );
        continue;
      }
      const watcher = new LiveWatcher({
        client,
        platform,
        settings,
        ...service,
        defaultAlertChannelId: config.defaultAlertChannelId
      });
      watchers.push(watcher);
      console.log(platform + ' polling every ' + service.pollMs / 1000 + 's.');
      watcher.start();
    } catch (error) {
      console.error('Could not start ' + platform + ' alerts:', error.message);
    }
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (
      interaction.isChatInputCommand() &&
      services[interaction.commandName] &&
      !readyPlatforms.has(interaction.commandName)
    ) {
      await interaction.reply({
        content: 'This watch list is not ready yet. Try again shortly or check the startup logs.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }
    await handleInteraction({ interaction, services, settings });
  } catch (error) {
    const content =
      error.code || error instanceof TypeError || error instanceof SyntaxError
        ? 'Could not complete the command. Check the account and try again later.'
        : error.message.slice(0, 1900);
    const response = { content, allowedMentions: { parse: [] } };
    try {
      if (interaction.deferred || interaction.replied) await interaction.editReply(response);
      else await interaction.reply({ ...response, flags: MessageFlags.Ephemeral });
    } catch (replyError) {
      console.warn('Discord could not deliver a reply:', replyError.message);
    }
  }
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function shutdown() {
  for (const watcher of watchers) watcher.stop();
  client.destroy();
  process.exit(0);
}

await client.login(config.discordToken);
