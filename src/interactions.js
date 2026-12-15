import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits as Permissions,
  ChannelType
} from 'discord.js';
import { buildAlert, customImage, destinationFor, platforms } from './alerts.js';
import { resolveChannel } from './youtube.js';

function hasRole(interaction, roleId) {
  const roles = interaction.member?.roles;
  return Boolean(
    roleId &&
    roleId !== interaction.guildId &&
    (Array.isArray(roles) ? roles.includes(roleId) : roles?.cache?.has(roleId))
  );
}

function settingsSummary(settings) {
  if (!settings.roleId) return 'Only members with Manage Server can manage alerts.';
  return (
    'Members with <@&' +
    settings.roleId +
    '> can add accounts.\n' +
    'Streams go to <#' +
    settings.channelId +
    '>. Videos go to <#' +
    destinationFor('youtube', settings) +
    '>.'
  );
}

function help(settings, manager, allowed) {
  const embed = new EmbedBuilder()
    .setTitle('Creator alerts')
    .setColor(0x5865f2)
    .setDescription(settingsSummary(settings));
  if (!allowed) {
    embed.addFields({
      name: 'Getting access',
      value: settings.roleId
        ? 'Ask a server manager for the creator role before adding your channel.'
        : 'Ask a server manager to enable creator access with `/alerts setup`.'
    });
  }
  embed.addFields(
    {
      name: 'Add your channel',
      value: [
        '`/youtube add creator:@YourHandle` for future uploads',
        '`/twitch add username:yourname` for Twitch streams',
        '`/tiktok add username:yourname` for TikTok streams',
        'Leave channel and role blank unless you manage the server.'
      ].join('\n')
    },
    {
      name: 'Choose your look',
      value: [
        'Use `/youtube customize`, `/twitch customize` or `/tiktok customize`.',
        'Enter the account, then add a description, a direct HTTPS image link, or reset either field.',
        'Use `/tiktok game` to set the game. Twitch supplies its own.'
      ].join('\n')
    },
    {
      name: 'Check or remove',
      value: [
        'Choose your platform, then use `list` to see your accounts, `check` for a private preview or `remove` to stop alerts.',
        'Example: `/youtube check creator:@YourHandle`'
      ].join('\n')
    }
  );
  if (manager) {
    embed.addFields({
      name: 'Server managers',
      value: [
        'Use `/alerts setup` to select the creator role, posting channel and optional YouTube channel.',
        'Use `/alerts disable` to close member access. Existing alerts continue.',
        'On an add command, choose a channel and an optional role to ping. This is separate from the creator role.'
      ].join('\n')
    });
  }
  return { embeds: [embed] };
}

function checkChannel(channel, interaction) {
  if (
    !channel ||
    channel.guildId !== interaction.guildId ||
    ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)
  ) {
    throw new Error('Choose a text or announcement channel in this server.');
  }
  const bot = interaction.guild?.members?.me;
  if (
    bot &&
    !channel
      .permissionsFor(bot)
      ?.has([Permissions.ViewChannel, Permissions.SendMessages, Permissions.EmbedLinks])
  ) {
    throw new Error(
      'Give the bot View Channel, Send Messages and Embed Links in the destination first.'
    );
  }
  return channel.id;
}

async function setup(interaction, settings, current) {
  const { options, guildId } = interaction;
  const sub = options.getSubcommand();
  if (sub === 'settings') return settingsSummary(current);
  if (sub === 'disable') {
    await settings.set(guildId, { ...current, roleId: null });
    return 'Only server managers can make changes. Existing alerts will continue.';
  }
  const role = options.getRole('role', true);
  if (role.id === guildId || role.managed) {
    throw new Error(
      'Choose a creator role you can assign to members, not @everyone or a managed role.'
    );
  }
  const youtube = options.getChannel('youtube_channel');
  const updated = {
    roleId: role.id,
    channelId: checkChannel(options.getChannel('channel', true), interaction),
    youtubeChannelId: youtube ? checkChannel(youtube, interaction) : null
  };
  await settings.set(guildId, updated);
  return settingsSummary(updated) + '\nGive that role to your creators and have them type `/help`.';
}

function appearance(options) {
  const result = {};
  const reset = options.getString('reset');
  if (reset === 'both' || reset === 'image') result.image = null;
  if (reset === 'both' || reset === 'description') result.description = null;
  const image = options.getString('image');
  if (image) result.image = customImage(image.trim());
  const text = options.getString('description');
  if (text) result.description = text.trim() || null;
  return result;
}

function accountName(platform, user) {
  if (platform === 'youtube') return (user.displayName || 'YouTube') + ' (`' + user.username + '`)';
  return (platform === 'tiktok' ? '@' : '') + user.username;
}

function listAccounts(platform, users, settings, actor) {
  const { label, color } = platforms[platform];
  const visible = users.filter(
    (user) => actor.manager || (user.memberAdded && user.addedBy === actor.id)
  );
  const lines = visible.map((user) => {
    const where = user.channelId || destinationFor(platform, settings);
    const checked = user.lastCheckedAt
      ? 'checked <t:' + Math.floor(Date.parse(user.lastCheckedAt) / 1000) + ':R>'
      : 'waiting for first check';
    const status = user.lastError
      ? 'check failed'
      : platform === 'youtube' || !user.lastCheckedAt
        ? null
        : user.lastKnownLive
          ? 'LIVE'
          : 'offline';
    return [accountName(platform, user), user.game, status, where && '<#' + where + '>', checked]
      .filter(Boolean)
      .join(' | ');
  });
  const text = lines.join('\n') || 'No accounts yet. Try `/' + platform + ' add`.';
  const embed = new EmbedBuilder()
    .setTitle(label + ' accounts (' + visible.length + ')')
    .setColor(color)
    .setDescription(text.length > 4000 ? text.slice(0, 3980) + '\n...' : text);
  return { embeds: [embed] };
}

async function preview(platform, checker, username, saved) {
  const result = await checker.fetchStatus(username);
  const status = platform === 'youtube' ? result.videos.at(-1) : result;
  if (!status) return 'This YouTube channel has no public videos in its feed yet.';
  const watch = { ...saved, username, roleId: null };
  const alert = buildAlert(platform, watch, status);
  if (status.isLive === false) {
    alert.embeds[0].setTitle(username + ' is offline. Sample alert');
    alert.components = [];
    alert.content = 'Offline right now. This is a private preview.';
  } else {
    alert.content = 'Private preview';
  }
  return alert;
}

async function add(interaction, service, username, actor, settings) {
  const { options, guildId, commandName: platform } = interaction;
  const { store, checker } = service;
  const channel = options.getChannel('channel');
  const role = options.getRole('role');
  if (!actor.manager && (channel || role)) {
    throw new Error(
      'Only server managers can choose the destination or ping role. Leave both blank.'
    );
  }
  if (role?.id === guildId) throw new Error('Choose a specific role instead of @everyone.');
  const fields = appearance(options);
  const initial = {};
  if (actor.manager) {
    if (channel) fields.channelId = checkChannel(channel, interaction);
    else if (destinationFor(platform, settings))
      initial.channelId = destinationFor(platform, settings);
    else initial.channelId = checkChannel(interaction.channel, interaction);
    if (role) fields.roleId = role.id;
  } else if (!destinationFor(platform, settings)) {
    throw new Error('Ask a server manager to configure the posting channel with /alerts setup.');
  }
  const game = options.getString('game');
  if (game) fields.game = game.trim();
  if (platform === 'youtube') {
    const { hostName, videos } = await checker.fetchStatus(username);
    initial.displayName = hostName;
    initial.seenVideos = videos.map((video) => video.id);
    initial.sincePublished = Math.min(Date.now(), videos.at(-1)?.published ?? Infinity);
  }

  const { created, user } = await store.add(guildId, username, actor, fields, initial);
  const where = user.channelId || destinationFor(platform, settings);
  const { label, color, url } = platforms[platform];
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(
      (
        (created ? 'Now watching ' : 'Updated ') +
        (user.displayName || username) +
        ' on ' +
        label
      ).slice(0, 256)
    )
    .setURL(url(username))
    .addFields(
      { name: 'Alert channel', value: '<#' + where + '>', inline: true },
      {
        name: 'Role ping',
        value: user.roleId ? '<@&' + user.roleId + '>' : 'No role ping',
        inline: true
      }
    );
  if (user.game) embed.addFields({ name: 'Game', value: user.game, inline: true });
  const note = platform === 'youtube' ? 'Only new uploads will be posted. ' : '';
  embed.setDescription(note + 'Use `/' + platform + ' check` for a private preview.');
  return { embeds: [embed] };
}

async function dispatch(interaction, services, settingsStore) {
  const { commandName: platform, guildId, options } = interaction;
  const settings = await settingsStore.get(guildId);
  const manager = Boolean(
    interaction.memberPermissions?.has(Permissions.ManageGuild) ||
    interaction.memberPermissions?.has(Permissions.Administrator)
  );
  const allowed = manager || hasRole(interaction, settings.roleId);
  if (platform === 'help') return help(settings, manager, allowed);
  if (platform === 'alerts') {
    if (!manager) return 'You need Manage Server to change alert settings.';
    return setup(interaction, settingsStore, settings);
  }
  if (!allowed) return settingsSummary(settings) + '\nUse `/help` for instructions.';

  const actor = { id: interaction.user.id, manager };
  const service = services[platform];
  const { store, checker } = service;
  const sub = options.getSubcommand();
  if (sub === 'list') return listAccounts(platform, await store.list(guildId), settings, actor);
  if (platform === 'twitch' && !checker.configured && ['add', 'check'].includes(sub)) {
    return 'Twitch needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Railway. Ask a server manager.';
  }
  const input = options.getString(platform === 'youtube' ? 'creator' : 'username', true);
  const username =
    platform === 'youtube' ? await resolveChannel(input) : store.normalizeUsername(input);
  if (sub === 'add') return add(interaction, service, username, actor, settings);
  if (sub === 'check') {
    const user = await store.get(guildId, username);
    const own = manager || (user?.memberAdded && user.addedBy === actor.id);
    return preview(platform, checker, username, own ? user : null);
  }
  if (sub === 'remove') {
    const removed = await store.edit(guildId, username, actor, null);
    return 'Stopped watching ' + accountName(platform, removed) + '.';
  }
  let changes;
  if (sub === 'customize') changes = appearance(options);
  else if (platform === 'tiktok' && sub === 'game')
    changes = { game: options.getString('game', true).trim() };
  else if (platform === 'tiktok' && sub === 'cleargame') changes = { game: null };
  else return 'Unknown command. Use `/help` for available commands.';
  if (!Object.keys(changes).length) return 'Choose an image, a description or a reset option.';
  const updated = await store.edit(guildId, username, actor, changes);
  return (
    'Updated ' +
    accountName(platform, updated) +
    '. Use `/' +
    platform +
    ' check` for a private preview.'
  );
}

export async function handleInteraction({ interaction, services, settings }) {
  if (!interaction.isChatInputCommand()) return;
  if (!['help', 'alerts', ...Object.keys(services)].includes(interaction.commandName)) return;
  if (!interaction.inGuild()) {
    await interaction.reply({
      content: 'Please use this command in a server.',
      flags: MessageFlags.Ephemeral
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const response = await dispatch(interaction, services, settings);
  await interaction.editReply({
    ...(typeof response === 'string' ? { content: response } : response),
    allowedMentions: { parse: [] }
  });
}
