import { EmbedBuilder, MessageFlags, PermissionFlagsBits as Permissions } from 'discord.js';
import {
  buildAlert,
  canAttach,
  checkChannel,
  checkCreatorRole,
  customImage,
  destinationFor,
  platforms,
  uploadedImage
} from './alerts.js';
import { audit, changeSettings, editWatch, setLogChannel } from './audit.js';
import { AccessDenied, canCustomize } from './storage.js';
import {
  managementButtons,
  browse,
  logPanel,
  settingsPanel,
  manage,
  myAlerts,
  memberMenu,
  myAlertsButton
} from './management.js';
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
  if (!settings.roleId) return 'Only members with Manage Server can add accounts.';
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
        'Use `/myalerts` to edit your own or assigned accounts. A manager can assign you without giving you the creator role.',
        'Choose Edit alert to change the description, upload a picture (up to 5 MB) or paste an HTTPS image link.',
        'You can also use `/youtube customize`, `/twitch customize` or `/tiktok customize`.',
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
        'Use `/alerts manage` to choose an account, assign image and description editors, or remove an account.',
        'Use `/alerts logs` to record changes and blocked attempts in a private staff channel.',
        'Use `/alerts disable` to close member access. Existing alerts continue.',
        'On an add command, choose a channel and an optional role to ping. This is separate from the creator role.'
      ].join('\n')
    });
  }
  return { embeds: [embed] };
}

async function setup(ctx) {
  const { interaction } = ctx;
  const { options, guildId } = interaction;
  const sub = options.getSubcommand();
  if (sub === 'manage')
    return browse(ctx, options.getString('platform') || 'all', options.getUser('member')?.id);
  if (sub === 'settings') return settingsPanel(ctx);
  if (sub === 'logs') {
    const channel = options.getChannel('channel');
    if (channel) await setLogChannel(ctx, channel);
    return logPanel(ctx);
  }
  if (sub === 'disable') {
    await changeSettings(
      ctx,
      { roleId: null, editorsPaused: true },
      'Creator and editor access disabled'
    );
    return 'Only server managers can make changes. Existing alerts will continue.';
  }
  const role = options.getRole('role', true);
  const youtube = options.getChannel('youtube_channel');
  const updated = {
    editorsPaused: false,
    roleId: checkCreatorRole(role, guildId),
    channelId: checkChannel(options.getChannel('channel', true), interaction),
    youtubeChannelId: youtube ? checkChannel(youtube, interaction) : null
  };
  await changeSettings(ctx, updated, 'Creator settings changed');
  return settingsSummary(updated) + '\nGive that role to your creators and have them type `/help`.';
}

async function appearance(options) {
  const result = {};
  const reset = options.getString('reset');
  if (reset === 'both' || reset === 'image') result.image = null;
  if (reset === 'both' || reset === 'description') result.description = null;
  const image = options.getString('image');
  const upload = options.getAttachment('upload');
  if (image && upload) throw new Error('Choose either an upload or an image link, not both.');
  if (upload) result.image = await uploadedImage(upload);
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
  const visible = users.filter((user) => canCustomize(user, actor));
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

async function preview(platform, { checker, store }, username, saved) {
  const result = await checker.fetchStatus(username);
  const status = platform === 'youtube' ? result.videos.at(-1) : result;
  if (!status) return 'This YouTube channel has no public videos in its feed yet.';
  const watch = { ...saved, username, roleId: null };
  const alert = buildAlert(platform, watch, status, await store.readImage(watch));
  if (status.isLive === false) {
    alert.embeds[0].setTitle(username + ' is offline. Sample alert');
    alert.components = [];
    alert.content = 'Offline right now. This is a private preview.';
  } else {
    alert.content = 'Private preview';
  }
  return alert;
}

async function add(ctx, service, username) {
  const { interaction, actor, settings } = ctx;
  const { options, guildId, commandName: platform } = interaction;
  const { store, checker } = service;
  const channel = options.getChannel('channel');
  const role = options.getRole('role');
  if (!actor.manager && (channel || role)) {
    throw new AccessDenied(
      'Only server managers can choose the destination or ping role. Leave both blank.'
    );
  }
  if (role?.id === guildId) throw new Error('Choose a specific role instead of @everyone.');
  const fields = await appearance(options);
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

  const { created, user, previous } = await store.add(guildId, username, actor, fields, initial);
  ctx.changedWatch = { platform, user };
  await audit(ctx, created ? 'Watch added' : 'Watch updated', {
    platform,
    before: previous,
    after: user
  });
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
  embed.setDescription(note + 'Use `/myalerts` for a private sample.');
  return { embeds: [embed] };
}

async function dispatch(ctx) {
  const { interaction, services, settings, actor } = ctx;
  const { commandName: platform, guildId, options } = interaction;
  const { manager } = actor;
  const allowed = manager || actor.creator;
  if (platform === 'help') return help(settings, manager, allowed);
  if (platform === 'myalerts') return myAlerts(ctx);
  const sub = options.getSubcommand();
  ctx.attempt = '/' + platform + ' ' + sub;
  if (platform === 'alerts') {
    if (!manager) {
      await audit(ctx, 'Blocked: Manage Server required', { denied: true, target: ctx.attempt });
      return 'You need Manage Server to change alert settings.';
    }
    return setup(ctx);
  }
  const service = services[platform];
  const { store, checker } = service;
  // An assignment grants access only to this watch, never to the platform's add/remove commands.
  const assignedOnly =
    !allowed &&
    actor.editorsEnabled &&
    ['customize', 'list', 'check'].includes(sub) &&
    (await store.list(guildId)).some((user) => canCustomize(user, actor));
  if (!allowed && !assignedOnly) {
    if (!['list', 'check'].includes(sub))
      await audit(ctx, 'Blocked: creator role required', { denied: true, target: ctx.attempt });
    return (
      settingsSummary(settings) +
      '\nUse `/myalerts` for assigned accounts or `/help` for instructions.'
    );
  }

  if (sub === 'list') return listAccounts(platform, await store.list(guildId), settings, actor);
  if (platform === 'twitch' && !checker.configured && ['add', 'check'].includes(sub)) {
    return 'Twitch needs TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Railway. Ask a server manager.';
  }
  const input = options.getString(platform === 'youtube' ? 'creator' : 'username', true);
  const username =
    platform === 'youtube' ? await resolveChannel(input) : store.normalizeUsername(input);
  ctx.attempt += ' ' + username;
  if (sub === 'add') return add(ctx, service, username);
  if (sub === 'check' || sub === 'customize') {
    const user = await store.get(guildId, username);
    const editable = canCustomize(user, actor);
    if (assignedOnly && !editable)
      throw new AccessDenied(
        'This account is not assigned to you. Use /myalerts to see your accounts.'
      );
    if (sub === 'check') return preview(platform, service, username, editable ? user : null);
    if (!editable)
      throw new AccessDenied(
        'Only the member who added this account, an assigned editor or a manager can customize it. Ask a manager to assign you in /alerts manage.'
      );
  }
  if (sub === 'remove') {
    const removed = await editWatch(ctx, platform, username, null);
    return 'Stopped watching ' + accountName(platform, removed) + '.';
  }
  let changes;
  if (sub === 'customize') {
    changes = await appearance(options);
  } else if (platform === 'tiktok' && sub === 'game')
    changes = { game: options.getString('game', true).trim() };
  else if (platform === 'tiktok' && sub === 'cleargame') changes = { game: null };
  else return 'Unknown command. Use `/help` for available commands.';
  if (!Object.keys(changes).length) return 'Choose an image, a description or a reset option.';
  const updated = await editWatch(ctx, platform, username, changes);
  return (
    'Updated ' +
    accountName(platform, updated) +
    '. Use `/myalerts` for a private sample. Changes apply to future alerts.'
  );
}

export async function handleInteraction({ interaction, services, settings }) {
  const slash = interaction.isChatInputCommand();
  if (slash) {
    if (!['help', 'alerts', 'myalerts', ...Object.keys(services)].includes(interaction.commandName))
      return;
  } else if (
    !/^(am|ma):/.test(interaction.customId) ||
    !(
      interaction.isMessageComponent() ||
      (interaction.isModalSubmit() && interaction.isFromMessage())
    )
  )
    return;
  if (!interaction.inGuild()) {
    await interaction.reply({
      content: 'Please use this command in a server.',
      flags: MessageFlags.Ephemeral
    });
    return;
  }
  const manager = Boolean(
    interaction.guild?.ownerId === interaction.user.id ||
    interaction.memberPermissions?.has(Permissions.ManageGuild) ||
    interaction.memberPermissions?.has(Permissions.Administrator)
  );
  const actor = { id: interaction.user.id, manager };
  const [menu, owner, action] = interaction.customId?.split(':') ?? [];
  const blocked = !slash && ((menu === 'am' && !manager) || owner !== actor.id);
  if (slash || blocked) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  else if (action !== 'edit') await interaction.deferUpdate();
  const ctx = {
    interaction,
    services,
    actor,
    settingsStore: settings,
    settings: await settings.get(interaction.guildId),
    attempt: 'Management menu'
  };
  actor.creator = hasRole(interaction, ctx.settings.roleId);
  actor.editorsEnabled = !ctx.settings.editorsPaused;
  if (blocked) {
    await audit(ctx, 'Blocked: unauthorized menu access', { denied: true, target: ctx.attempt });
    return interaction.editReply({
      content: 'You need Manage Server and your own /alerts manage menu.',
      allowedMentions: { parse: [] }
    });
  }
  let result;
  try {
    result = slash
      ? await dispatch(ctx)
      : menu === 'ma'
        ? await memberMenu(ctx)
        : await manage(ctx);
  } catch (error) {
    if (error instanceof AccessDenied)
      await audit(ctx, 'Blocked: access denied', { denied: true, target: ctx.attempt });
    throw error;
  }
  if (!result) return; // A modal was opened instead.
  const response = typeof result === 'string' ? { content: result } : result;
  if (
    slash &&
    (interaction.commandName === 'help' ||
      (Object.hasOwn(services, interaction.commandName) &&
        ['list', 'add', 'customize'].includes(interaction.options.getSubcommand())))
  ) {
    response.components = [manager ? managementButtons(ctx) : myAlertsButton(ctx)];
  }
  if (ctx.changedWatch?.user.image?.startsWith('upload:')) {
    const { user, platform } = ctx.changedWatch;
    const where = user.channelId || destinationFor(platform, ctx.settings);
    if (!canAttach(interaction.guild?.channels?.cache?.get(where))) {
      response.content =
        (response.content || '') +
        '\nImage saved. The posting channel needs Attach Files for the bot, or you can use an HTTPS image link.';
    }
  }
  if (ctx.auditFailed && manager) {
    response.content =
      (response.content || '') +
      '\nChange saved, but log delivery failed. Check the staff channel and bot permissions.';
  }
  await interaction.editReply({ ...response, allowedMentions: { parse: [] } });
}
