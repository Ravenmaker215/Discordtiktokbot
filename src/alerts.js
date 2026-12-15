import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits as Permissions,
  EmbedBuilder,
  escapeMarkdown
} from 'discord.js';
import { liveUrlFor } from './usernames.js';
import { twitchChannelUrlFor } from './twitch-usernames.js';

export const platforms = {
  tiktok: { label: 'TikTok', color: 0xfe2c55, url: liveUrlFor },
  twitch: { label: 'Twitch', color: 0x9146ff, url: twitchChannelUrlFor },
  youtube: {
    label: 'YouTube',
    color: 0xff0000,
    url: (id) => 'https://www.youtube.com/channel/' + id
  }
};

export function destinationFor(platform, settings) {
  return (platform === 'youtube' && settings.youtubeChannelId) || settings.channelId;
}

export function checkChannel(channel, interaction) {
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

export function checkCreatorRole(role, guildId) {
  if (!role || role.id === guildId || role.managed || (role.guild && role.guild.id !== guildId)) {
    throw new Error('Choose an assignable creator role instead of @everyone or a managed role.');
  }
  return role.id;
}

export function customImage(value) {
  const url = URL.canParse(value) && new URL(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.href.length > 2000) {
    throw new Error('Use a direct, public HTTPS image link under 2,000 characters.');
  }
  if (url.hostname === 'cdn.discordapp.com' && url.pathname.startsWith('/attachments/')) {
    url.search = '';
  }
  return url.href;
}

function clip(value, limit) {
  return value.length > limit ? value.slice(0, limit - 3) + '...' : value;
}

export function buildAlert(platform, user, status) {
  const { label, color, url } = platforms[platform];
  const video = platform === 'youtube';
  const link = video ? status.url : url(user.username);
  const display = status.hostName || user.displayName || user.username;
  const author = { name: clip(display, 256), url: url(user.username) };
  if (status.avatarUrl) author.iconURL = status.avatarUrl;
  const announcement = video
    ? escapeMarkdown(clip(display, 150)) + ' posted a new YouTube video'
    : (platform === 'tiktok' ? '@' + user.username : escapeMarkdown(display)) +
      ' is LIVE on ' +
      label;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor(author)
    .setTitle(clip(status.title || announcement, 256))
    .setURL(link)
    .setTimestamp(status.published ?? Date.now());
  const description = user.description || status.description;
  if (description) embed.setDescription(clip(description, 1500));
  const image = user.image || status.previewImageUrl;
  if (image) embed.setImage(image);
  else if (status.avatarUrl) embed.setThumbnail(status.avatarUrl);
  const game = status.gameName || user.game;
  if (game) embed.addFields({ name: 'Game', value: clip(game, 1024), inline: true });
  const started = Date.parse(status.startedAt);
  if (Number.isFinite(started)) {
    embed.addFields({
      name: 'Started',
      value: '<t:' + Math.floor(started / 1000) + ':R>',
      inline: true
    });
  }
  if (platform === 'tiktok' && status.roomId) {
    embed.addFields({ name: 'Room', value: String(status.roomId), inline: true });
  }
  const button = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setURL(link)
    .setLabel(video ? 'Watch Video' : 'Watch Stream');
  return {
    content: (user.roleId ? '<@&' + user.roleId + '> ' : '') + announcement,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [], roles: user.roleId ? [user.roleId] : [] }
  };
}

export async function sendAlert(client, platform, user, status, channelId) {
  if (!channelId) throw new Error('Missing alert channel.');
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || channel.guildId !== user.guildId) {
    throw new Error('The destination must be a text channel in the same server.');
  }
  await channel.send(buildAlert(platform, user, status));
}
