import { ChannelType, EmbedBuilder, PermissionFlagsBits as Permissions } from 'discord.js';
import { checkChannel, destinationFor, platforms } from './alerts.js';
import { AccessDenied } from './storage.js';

function privateChannel(channel, interaction) {
  checkChannel(channel, interaction);
  const everyone = interaction.guild?.roles.everyone;
  if (
    channel.type !== ChannelType.GuildText ||
    !everyone ||
    channel.permissionsFor(everyone)?.has(Permissions.ViewChannel) !== false
  ) {
    throw new Error('Choose a private text channel with View Channel denied for @everyone.');
  }
  return channel;
}

function safeText(value, limit = 240) {
  return String(value)
    .replace(/https?:\/\/[^\s]+/gi, '[link]')
    .replace(/[`\r\n\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/@/g, '@\u200b')
    .slice(0, limit);
}

function display(key, value) {
  if (key === 'editorsPaused') return value ? 'Paused' : 'Enabled';
  if (!value) return 'None';
  if (key === 'editorIds') return value.map((id) => '<@' + id + '>').join(', ') || 'None';
  if (key === 'image' && value.startsWith('upload:')) return 'Uploaded image';
  if (key === 'image')
    return URL.canParse(value) ? 'Image from ' + new URL(value).hostname : 'Custom image';
  if (key.endsWith('ChannelId') || key === 'channelId') return '<#' + value + '>';
  if (key === 'roleId') return '<@&' + value + '>';
  return '`' + safeText(value) + '`';
}

function changeFields(before, after, platform, settings) {
  const labels = platform
    ? {
        channelId: 'Destination',
        roleId: 'Ping role',
        editorIds: 'Image and description editors',
        description: 'Description',
        image: 'Image',
        game: 'Game'
      }
    : {
        roleId: 'Creator role',
        editorsPaused: 'Assigned editors',
        channelId: 'Streams',
        youtubeChannelId: 'Videos',
        logChannelId: 'Audit channel'
      };
  return Object.entries(labels).flatMap(([key, name]) => {
    const old = before?.[key] || null;
    const current = after?.[key] || null;
    if (old === current) return [];
    const describe = (watch, value) =>
      key === 'channelId' && platform && watch?.memberAdded && !value
        ? display(key, destinationFor(platform, settings)) + ' (default)'
        : display(key, value);
    const from = describe(before, old);
    const to = describe(after, current);
    return [{ name, value: before && after ? from + ' -> ' + to : after ? to : from }];
  });
}

// Never forward raw command options, HTTP errors or signed image URLs to Discord.
export async function audit(ctx, action, { platform, before, after, target, denied = false } = {}) {
  const { interaction, settings } = ctx;
  const destinations = new Set(
    !platform && before && after
      ? [before.logChannelId, after.logChannelId]
      : [settings.logChannelId]
  );
  for (const id of destinations) {
    if (!id) continue;
    try {
      const channel = privateChannel(
        await interaction.client.channels.fetch(id, { force: true }),
        interaction
      );
      const embed = new EmbedBuilder()
        .setTitle(action)
        .setTimestamp()
        .setColor(denied ? 0xed4245 : after ? 0x34986a : 0xe09735)
        .addFields({
          name: 'By',
          value: '<@' + interaction.user.id + '> (`' + interaction.user.id + '`)'
        });
      const account = platform && (after || before);
      if (account) {
        const label = platforms[platform].label;
        embed.addFields({ name: label, value: '`' + safeText(account.username) + '`' });
        if (account.addedBy)
          embed.addFields({ name: 'Added by', value: '<@' + account.addedBy + '>' });
        if (!account.channelId && account.memberAdded && !before?.channelId) {
          embed.addFields({
            name: 'Destination',
            value: display('channelId', destinationFor(platform, settings)) + ' (default)'
          });
        }
      }
      if (target) embed.addFields({ name: 'Attempt', value: '`' + safeText(target) + '`' });
      embed.addFields(...changeFields(before, after, platform, settings));
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch {
      // A missing or newly public channel must never block the actual watch change.
      ctx.auditFailed = true;
      console.warn(
        'Audit delivery failed for server ' + interaction.guildId + ', channel ' + id + '.'
      );
    }
  }
}

export async function changeSettings(ctx, changes, title, expectedLogChannel) {
  const { interaction, settingsStore } = ctx;
  const { previous, settings } = await settingsStore.set(
    interaction.guildId,
    changes,
    expectedLogChannel
  );
  ctx.settings = settings;
  await audit(ctx, title, { before: previous, after: settings });
}

export async function setLogChannel(ctx, channel) {
  if (channel) {
    privateChannel(channel, ctx.interaction);
    if (!channel.permissionsFor(ctx.interaction.member)?.has(Permissions.ViewChannel)) {
      throw new AccessDenied('Choose a staff channel you can view.');
    }
  }
  await changeSettings(
    ctx,
    { logChannelId: channel?.id ?? null },
    channel ? 'Audit channel configured' : 'Audit logging disabled',
    ctx.settings.logChannelId ?? null
  );
}

export async function editWatch(ctx, platform, username, changes, expected) {
  const { services, interaction, actor } = ctx;
  const { user, previous } = await services[platform].store.edit(
    interaction.guildId,
    username,
    actor,
    changes,
    expected
  );
  if (changes) ctx.changedWatch = { platform, user };
  await audit(
    ctx,
    changes?.editorIds ? 'Alert editors changed' : changes ? 'Watch updated' : 'Watch removed',
    {
      platform,
      before: previous,
      after: changes ? user : null
    }
  );
  return user;
}
