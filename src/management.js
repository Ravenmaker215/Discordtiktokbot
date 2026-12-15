import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  LabelBuilder,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  escapeMarkdown
} from 'discord.js';
import {
  checkChannel,
  checkCreatorRole,
  customImage,
  destinationFor,
  platforms
} from './alerts.js';
import { changeSettings, editWatch, setLogChannel } from './audit.js';

const pageSize = 8;
const row = (...controls) => new ActionRowBuilder().addComponents(...controls);
const id = (ctx, ...parts) => ['am', ctx.actor.id, ...parts].join(':');
const button = (customId, label, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled);
const channelPicker = (customId, placeholder, ...types) =>
  row(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .addChannelTypes(ChannelType.GuildText, ...types)
  );
const rolePicker = (customId, placeholder) =>
  row(new RoleSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder));
const field = (name, value) => ({ name, value, inline: true });
const panel = (embed, components, content = null) => ({ content, embeds: [embed], components });
const channelName = (channelId) => (channelId ? '<#' + channelId + '>' : 'Not set');
const roleName = (roleId) => (roleId ? '<@&' + roleId + '>' : 'None');
const account = (user) => (user.displayName || user.username).replace(/[\r\n]/g, ' ').slice(0, 65);
const route = (ctx, platform, user) =>
  channelName(user.channelId || (user.memberAdded ? destinationFor(platform, ctx.settings) : null));

export function managementButtons(ctx) {
  return row(
    button(id(ctx, 'list'), 'Manage accounts', ButtonStyle.Primary),
    button(id(ctx, 'settings'), 'Server settings'),
    button(id(ctx, 'logs'), 'Audit logs')
  );
}

export async function browse(ctx, filter = 'all', member = '', page = 0, notice = null) {
  const { services, interaction } = ctx;
  const groups = await Promise.all(
    Object.keys(platforms)
      .filter((key) => filter === 'all' || key === filter)
      .map(async (platform) =>
        (await services[platform].store.list(interaction.guildId))
          .filter((user) => !member || user.addedBy === member)
          .map((user) => ({ user, platform }))
      )
  );
  const entries = groups.flat();
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  page = Math.min(Math.max(0, page), pages - 1);
  const visible = entries.slice(page * pageSize, (page + 1) * pageSize);
  const listId = (p) => id(ctx, 'list', filter, member, p);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle((platforms[filter]?.label || 'All platforms') + ' | ' + entries.length + ' watched')
    .setDescription(
      (member ? 'Added by <@' + member + '>\n\n' : '') +
        (visible
          .map(
            ({ user, platform }, i) =>
              i +
              1 +
              '. **' +
              escapeMarkdown(account(user)) +
              '** | ' +
              platforms[platform].label +
              ' | ' +
              route(ctx, platform, user) +
              (user.addedBy ? ' | <@' + user.addedBy + '>' : '') +
              (user.lastError ? ' | Check failed' : '')
          )
          .join('\n') || 'No matching accounts.')
    )
    .setFooter({ text: 'Page ' + (page + 1) + ' of ' + pages });
  const components = [];
  if (visible.length) {
    components.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(id(ctx, 'open', filter, member, page))
          .setPlaceholder('Select an account to manage')
          .addOptions(
            visible.map(({ user, platform }, i) => ({
              label: i + 1 + '. ' + account(user) + ' | ' + platforms[platform].label,
              value: platform + ':' + user.id,
              description: user.username.slice(0, 100)
            }))
          )
      )
    );
  }
  components.push(
    row(
      ...['all', ...Object.keys(platforms)].map((key) =>
        button(
          id(ctx, 'list', key, member, 0, 'filter'),
          platforms[key]?.label || 'All',
          key === filter ? ButtonStyle.Primary : ButtonStyle.Secondary,
          key === filter
        )
      )
    ),
    row(
      new UserSelectMenuBuilder()
        .setCustomId(id(ctx, 'member', filter))
        .setPlaceholder('Filter by who added the account')
    ),
    row(
      button(listId(page - 1), 'Previous', ButtonStyle.Secondary, page === 0),
      button(listId(page), 'Refresh'),
      button(listId(page + 1), 'Next', ButtonStyle.Secondary, page + 1 >= pages),
      button(
        id(ctx, 'list', filter, '', 0, 'reset'),
        'Clear member',
        ButtonStyle.Secondary,
        !member
      )
    ),
    row(button(id(ctx, 'settings'), 'Server settings'), button(id(ctx, 'logs'), 'Audit logs'))
  );
  return panel(embed, components, notice);
}

export function settingsPanel(ctx, notice) {
  const s = ctx.settings;
  const embed = new EmbedBuilder()
    .setTitle('Server settings')
    .setColor(0x5865f2)
    .setDescription(
      'The creator role lets members manage their own accounts. Explicit account destinations override these defaults.'
    )
    .addFields(
      field('Creator access', s.roleId ? roleName(s.roleId) : 'Managers only'),
      field('Streams', channelName(s.channelId)),
      field('YouTube', s.youtubeChannelId ? channelName(s.youtubeChannelId) : 'Same as streams'),
      field('Audit logs', s.logChannelId ? channelName(s.logChannelId) : 'Off')
    );
  return panel(
    embed,
    [
      channelPicker(
        id(ctx, 'streams'),
        'Change the default stream channel',
        ChannelType.GuildAnnouncement
      ),
      channelPicker(
        id(ctx, 'videos'),
        'Change the default YouTube channel',
        ChannelType.GuildAnnouncement
      ),
      rolePicker(id(ctx, 'creators'), 'Set the creator role'),
      row(
        button(
          id(ctx, 'same'),
          'Use streams for YouTube',
          ButtonStyle.Secondary,
          !s.youtubeChannelId
        ),
        button(id(ctx, 'restrict'), 'Disable creator access', ButtonStyle.Danger, !s.roleId)
      ),
      row(button(id(ctx, 'list'), 'Accounts'), button(id(ctx, 'logs'), 'Audit logs'))
    ],
    notice
  );
}

export function logPanel(ctx, confirm = false) {
  const logId = ctx.settings.logChannelId;
  const embed = new EmbedBuilder()
    .setTitle(confirm ? 'Disable audit logging?' : 'Audit logs')
    .setColor(confirm ? 0xed4245 : 0x5865f2)
    .setDescription(
      (logId ? 'Current channel: ' + channelName(logId) : 'Logging is off.') +
        (confirm
          ? '\nChanges and blocked attempts will no longer be reported.'
          : '\nRecords account and settings changes and denied access attempts. No role pings. Choose a private text channel and check which staff roles can read it.')
    );
  if (confirm)
    return panel(embed, [
      row(
        button(id(ctx, 'stop', logId), 'Confirm disable', ButtonStyle.Danger),
        button(id(ctx, 'logs'), 'Cancel')
      )
    ]);
  return panel(embed, [
    channelPicker(id(ctx, 'logchannel', logId || 'off'), 'Select a private staff channel'),
    row(
      button(id(ctx, 'list'), 'Accounts'),
      button(id(ctx, 'settings'), 'Server settings'),
      button(id(ctx, 'askstop'), 'Disable logs', ButtonStyle.Danger, !logId)
    )
  ]);
}

function watchId(ctx, action, platform, user) {
  return id(ctx, action, platform, user.id, user.revision ?? 0);
}

// Keep the original filters on the Back button, separate from the watch's stable identity.
function backId(ctx) {
  const { interaction } = ctx;
  const [, , action, filter, member, page] = interaction.customId.split(':');
  if (action === 'open') return id(ctx, 'list', filter, member, page);
  return (
    interaction.message?.components
      .flatMap((r) => r.components)
      .find((c) => c.customId?.startsWith(id(ctx, 'list') + ':'))?.customId || id(ctx, 'list')
  );
}

function details(ctx, platform, user, confirm = false, notice = null) {
  const { label, color, url } = platforms[platform];
  const control = (action) => watchId(ctx, action, platform, user);
  const checked = Date.parse(user.lastCheckedAt);
  const status = user.lastError
    ? 'Check failed'
    : !Number.isFinite(checked)
      ? 'Waiting for first check'
      : platform === 'youtube'
        ? 'Feed checked'
        : user.lastKnownLive
          ? 'Live'
          : 'Offline';
  const embed = new EmbedBuilder()
    .setTitle(label + ' | ' + account(user))
    .setURL(url(user.username))
    .setColor(confirm ? 0xed4245 : color)
    .setDescription(
      (confirm
        ? '**Stop alerts for this account?** This does not remove anyone from Discord.\n'
        : '') +
        '`' +
        user.username +
        '`'
    )
    .addFields(
      field('Added by', user.addedBy ? '<@' + user.addedBy + '>' : 'Unknown'),
      field(
        'Destination',
        route(ctx, platform, user) + (!user.channelId && user.memberAdded ? ' (default)' : '')
      ),
      field('Ping role', roleName(user.roleId)),
      field(
        'Status',
        status + (Number.isFinite(checked) ? ' <t:' + Math.floor(checked / 1000) + ':R>' : '')
      ),
      field('Image', user.image ? 'Custom' : 'Automatic')
    );
  if (platform === 'tiktok')
    embed.addFields(field('Game', user.game ? escapeMarkdown(user.game) : 'Automatic'));
  if (user.description)
    embed.addFields({
      name: 'Description',
      value: escapeMarkdown(user.description).slice(0, 1000)
    });
  const back = button(backId(ctx), 'Back to accounts');
  if (confirm)
    return panel(embed, [
      row(
        button(control('confirm'), 'Confirm removal', ButtonStyle.Danger),
        button(control('cancel'), 'Cancel'),
        back
      )
    ]);
  return panel(
    embed,
    [
      channelPicker(
        control('destination'),
        'Change the posting channel',
        ChannelType.GuildAnnouncement
      ),
      rolePicker(control('ping'), 'Change the ping role'),
      row(
        button(control('edit'), 'Edit alert', ButtonStyle.Primary),
        button(control('silent'), 'Clear ping', ButtonStyle.Secondary, !user.roleId),
        ...(user.memberAdded
          ? [
              button(
                control('default'),
                'Use default channel',
                ButtonStyle.Secondary,
                !user.channelId
              )
            ]
          : [])
      ),
      row(back, button(control('remove'), 'Remove account', ButtonStyle.Danger))
    ],
    notice
  );
}

function editModal(ctx, platform, user) {
  function input(key, label, limit, style = TextInputStyle.Short) {
    const text = new TextInputBuilder()
      .setCustomId(key)
      .setStyle(style)
      .setRequired(false)
      .setMaxLength(limit)
      .setPlaceholder('Leave blank for automatic');
    if (user[key]) text.setValue(user[key].slice(0, limit));
    return new LabelBuilder().setLabel(label).setTextInputComponent(text);
  }
  const modal = new ModalBuilder()
    .setCustomId(watchId(ctx, 'save', platform, user))
    .setTitle(('Edit ' + user.username).slice(0, 45))
    .addLabelComponents(
      input('description', 'Alert description', 1500, TextInputStyle.Paragraph),
      input('image', 'Public HTTPS image link', 2000)
    );
  if (platform === 'tiktok') modal.addLabelComponents(input('game', 'Game or category', 80));
  return modal;
}

async function selectedChannel(interaction) {
  const channel = interaction.channels.get(interaction.values[0]);
  if (channel?.permissionsFor) return channel;
  const resolved = await interaction.guild.channels.fetch(interaction.values[0]);
  if (!resolved) throw new Error('That channel is no longer available.');
  return resolved;
}

export async function manage(ctx) {
  const { interaction, settings, services } = ctx;
  const { guildId, values } = interaction;
  const [, , action, key, ref, num] = interaction.customId.split(':');
  switch (action) {
    case 'list':
      return browse(ctx, key, ref, Number(num || 0));
    case 'member':
      return browse(ctx, key, values[0]);
    case 'settings':
      return settingsPanel(ctx);
    case 'logs':
      return logPanel(ctx);
    case 'askstop':
      return logPanel(ctx, true);
    case 'stop':
      if (!key || key !== settings.logChannelId)
        throw new Error('Log channel changed. Reopen /alerts logs.');
      await setLogChannel(ctx, null);
      return logPanel(ctx);
    case 'logchannel':
      if (key !== (settings.logChannelId || 'off'))
        throw new Error('Log channel changed. Reopen /alerts logs.');
      await setLogChannel(ctx, await selectedChannel(interaction));
      return logPanel(ctx);
    case 'streams':
    case 'videos': {
      const channelId = checkChannel(await selectedChannel(interaction), interaction);
      await changeSettings(
        ctx,
        { [action === 'streams' ? 'channelId' : 'youtubeChannelId']: channelId },
        'Default destination changed'
      );
      return settingsPanel(ctx, 'Destination updated.');
    }
    case 'same':
      await changeSettings(ctx, { youtubeChannelId: null }, 'YouTube now uses the stream channel');
      return settingsPanel(ctx, 'YouTube now uses the stream channel.');
    case 'creators':
      if (!settings.channelId) throw new Error('Choose a stream channel first.');
      await changeSettings(
        ctx,
        { roleId: checkCreatorRole(interaction.roles.get(values[0]), guildId) },
        'Creator role changed'
      );
      return settingsPanel(ctx, 'Creator role updated.');
    case 'restrict':
      await changeSettings(ctx, { roleId: null }, 'Creator access disabled');
      return settingsPanel(ctx, 'Only managers can make changes. Existing alerts will continue.');
  }
  const [platform, watch] = action === 'open' ? values[0].split(':') : [key, ref];
  if (!Object.hasOwn(platforms, platform)) throw new Error('Open /alerts manage again.');
  const user = (await services[platform].store.list(guildId)).find((u) => u.id === watch);
  if (!user || (action !== 'open' && Number(num) !== (user.revision ?? 0))) {
    throw new Error('This account was changed or removed. Reopen /alerts manage.');
  }
  const expected = { id: watch, revision: Number(num) };
  let changes;
  switch (action) {
    case 'open':
    case 'cancel':
      return details(ctx, platform, user);
    case 'edit':
      await interaction.showModal(editModal(ctx, platform, user));
      return;
    case 'remove':
      return details(ctx, platform, user, true);
    case 'confirm': {
      await editWatch(ctx, platform, user.username, null, expected);
      const [, , , filter, member, page] = backId(ctx).split(':');
      return browse(
        ctx,
        filter,
        member,
        Number(page || 0),
        'Stopped watching ' + user.username + ' on ' + platforms[platform].label + '.'
      );
    }
    case 'save': {
      const value = (key) => interaction.fields.getTextInputValue(key).trim() || null;
      const image = value('image');
      changes = { description: value('description'), image: image && customImage(image) };
      if (platform === 'tiktok') changes.game = value('game');
      break;
    }
    case 'ping': {
      const role = interaction.roles.get(values[0]);
      if (!role || role.id === guildId || (role.guild?.id && role.guild.id !== guildId))
        throw new Error('Choose a specific server role instead of @everyone.');
      changes = { roleId: role.id };
      break;
    }
    case 'silent':
      changes = { roleId: null };
      break;
    case 'destination':
      changes = { channelId: checkChannel(await selectedChannel(interaction), interaction) };
      break;
    case 'default':
      if (!user.memberAdded || !destinationFor(platform, settings))
        throw new Error('No default channel is available.');
      changes = { channelId: null };
      break;
    default:
      throw new Error('Please reopen /alerts manage.');
  }
  const updated = await editWatch(ctx, platform, user.username, changes, expected);
  return details(ctx, platform, updated, false, 'Alert updated.');
}
