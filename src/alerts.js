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
  if (
    ['media.discordapp.net', 'cdn.discordapp.com'].includes(url.hostname) &&
    url.pathname.startsWith('/attachments/')
  ) {
    url.hostname = 'cdn.discordapp.com';
    url.search = '';
  }
  if (
    url.pathname.startsWith('/ephemeral-attachments/') ||
    (url.hostname === 'discord.com' && url.pathname.startsWith('/channels/'))
  )
    throw new Error(
      'Use the image upload field or a direct public image link, not a temporary attachment or message link.'
    );
  return url.href;
}

const maxBytes = 5 * 1024 * 1024;

// Only Discord-resolved uploads are downloaded. Never fetch a URL supplied in the text box.
export async function uploadedImage(file) {
  const url = URL.canParse(file.url) && new URL(file.url);
  if (
    !url ||
    url.origin !== 'https://cdn.discordapp.com' ||
    !/^\/(?:ephemeral-)?attachments\//.test(url.pathname) ||
    url.username ||
    url.password
  )
    throw new Error('Choose an image using the Discord file picker.');
  const extension = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp'
  }[file.contentType];
  if (!extension || !file.width || !file.height || !(file.size > 0 && file.size <= maxBytes))
    throw new Error('Choose a PNG, JPG, GIF or WebP image up to 5 MB.');
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
    if (!response.ok) throw new Error();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > file.size) throw new Error();
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const signature = { png: '89504e470d0a1a0a', jpg: 'ffd8ff', gif: '47494638', webp: '52494646' }[
      extension
    ];
    if (
      size !== file.size ||
      !bytes.subarray(0, 8).toString('hex').startsWith(signature) ||
      (extension === 'webp' && bytes.toString('ascii', 8, 12) !== 'WEBP')
    )
      throw new Error();
    return { bytes, extension };
  } catch {
    throw new Error(
      'Could not read that Discord image. Try a new upload or a public HTTPS image link.'
    );
  }
}

function clip(value, limit) {
  return value.length > limit ? value.slice(0, limit - 3) + '...' : value;
}

export function buildAlert(platform, user, status, upload = null) {
  const { label, color, url } = platforms[platform];
  const video = platform === 'youtube';
  const tiktok = platform === 'tiktok';
  const link = video ? status.url : url(user.username);
  const display = status.hostName || user.displayName || (tiktok ? '@' : '') + user.username;
  const author = { name: clip(display, 256) };
  if (video) author.url = url(user.username);
  if (status.avatarUrl) author.iconURL = status.avatarUrl;
  const announcement = video
    ? escapeMarkdown(clip(display, 150)) + ' posted a new YouTube video'
    : (platform === 'tiktok' ? '@' + user.username : escapeMarkdown(display)) +
      ' is LIVE on ' +
      label;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor(author)
    .setTitle(
      clip(
        status.title ||
          (video ? announcement : display + (tiktok ? ' is LIVE on TikTok' : ' is live on Twitch')),
        256
      )
    )
    .setURL(link)
    .setTimestamp(status.published ?? Date.now());
  const description =
    user.description ||
    status.description ||
    (video
      ? null
      : tiktok
        ? 'Tap through to watch the live stream.'
        : 'Tap through to watch the stream.');
  if (description) embed.setDescription(clip(description, video ? 1500 : 4096));
  const image = upload
    ? 'attachment://' + upload.name
    : (user.image?.startsWith('https://') && user.image) || status.previewImageUrl;
  if (image) embed.setImage(image);
  else if (status.avatarUrl) embed.setThumbnail(status.avatarUrl);
  const game = status.gameName || user.game;
  if (game) embed.addFields({ name: 'Game', value: clip(game, 1024), inline: true });
  const started = Date.parse(status.startedAt);
  if (platform === 'twitch' && Number.isFinite(started)) {
    embed.addFields({
      name: 'Started',
      value: '<t:' + Math.floor(started / 1000) + ':R>',
      inline: true
    });
  }
  if (tiktok) {
    embed.addFields({ name: 'Room', value: String(status.roomId ?? 'Unknown'), inline: true });
  }
  const button = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setURL(link)
    .setLabel(video ? 'Watch Video' : 'Watch Stream');
  return {
    content: (user.roleId ? '<@&' + user.roleId + '> ' : '') + announcement,
    embeds: [embed],
    ...(upload ? { files: [upload] } : {}),
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [], roles: user.roleId ? [user.roleId] : [] }
  };
}

export function canAttach(channel) {
  const bot = channel?.guild?.members?.me;
  return !bot || channel.permissionsFor(bot)?.has(Permissions.AttachFiles);
}

export async function sendAlert(client, platform, user, status, channelId, store) {
  if (!channelId) throw new Error('Missing alert channel.');
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || channel.guildId !== user.guildId) {
    throw new Error('The destination must be a text channel in the same server.');
  }
  let upload = await store.readImage(user);
  if (upload && !canAttach(channel)) {
    console.warn('Missing Attach Files in channel ' + channelId + '. Using the automatic image.');
    upload = null;
  }
  await channel.send(buildAlert(platform, user, status, upload));
}
