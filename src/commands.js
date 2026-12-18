import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';

function destination(option, name, description, required = false) {
  return option
    .setName(name)
    .setDescription(description)
    .setRequired(required)
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
}

const setup = new SlashCommandBuilder()
  .setName('alerts')
  .setDescription('Set up creator access and posting channels')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('manage')
      .setDescription('Browse, edit or remove watched accounts')
      .addStringOption((opt) =>
        opt
          .setName('platform')
          .setDescription('Filter by platform')
          .addChoices(
            { name: 'TikTok', value: 'tiktok' },
            { name: 'Twitch', value: 'twitch' },
            { name: 'YouTube', value: 'youtube' }
          )
      )
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Show accounts added by or assigned to this member')
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('logs')
      .setDescription('Set, change or disable the private audit channel')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Private staff channel for changes and denied attempts')
          .addChannelTypes(ChannelType.GuildText)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName('setup')
      .setDescription('Choose who can add accounts and where member alerts go')
      .addRoleOption((opt) =>
        opt.setName('role').setDescription('Role allowed to add accounts').setRequired(true)
      )
      .addChannelOption((opt) => destination(opt, 'channel', 'Post member alerts here', true))
      .addChannelOption((opt) =>
        destination(opt, 'youtube_channel', 'Optional separate channel for member videos')
      )
  )
  .addSubcommand((sub) =>
    sub.setName('settings').setDescription('Show the creator role and destinations')
  )
  .addSubcommand((sub) =>
    sub
      .setName('disable')
      .setDescription('Restrict changes to server managers and keep existing alerts')
  );

const help = new SlashCommandBuilder()
  .setName('help')
  .setDescription('Learn how to add your channel and customize your alerts privately');

const mine = new SlashCommandBuilder()
  .setName('myalerts')
  .setDescription('Privately edit the image and description for your own or assigned alerts');

function appearance(sub) {
  return sub
    .addStringOption((opt) =>
      opt
        .setName('description')
        .setDescription('Custom text for the alert')
        .setMinLength(1)
        .setMaxLength(1500)
    )
    .addStringOption((opt) =>
      opt.setName('image').setDescription('Direct HTTPS link to a public image').setMaxLength(2000)
    )
    .addAttachmentOption((opt) =>
      opt
        .setName('upload')
        .setDescription('Upload a PNG, JPG, GIF or WebP up to 5 MB instead of an image link')
    );
}

function game(opt) {
  return opt.setName('game').setDescription('Game or category for this account').setMaxLength(80);
}

function platformCommand(name, label) {
  const youtube = name === 'youtube';
  const account = (opt) =>
    opt
      .setName(youtube ? 'creator' : 'username')
      .setDescription(
        youtube
          ? 'YouTube @handle, channel URL or UC channel ID'
          : label + ' username or profile URL'
      )
      .setRequired(true)
      .setMaxLength(500);

  const command = new SlashCommandBuilder()
    .setName(name)
    // Clear the previous Manage Server default. Membership is checked per interaction.
    .setDefaultMemberPermissions(null)
    .setDescription('Manage ' + label + (youtube ? ' video alerts' : ' live alerts'))
    .addSubcommand((sub) => {
      sub
        .setName('add')
        .setDescription('Add an account or update its alert')
        .addStringOption(account)
        .addChannelOption((opt) =>
          destination(opt, 'channel', 'Server managers only. Choose where to post')
        )
        .addRoleOption((opt) =>
          opt.setName('role').setDescription('Server managers only. Optional role to ping')
        );
      if (name === 'tiktok') sub.addStringOption(game);
      return appearance(sub);
    })
    .addSubcommand((sub) =>
      appearance(
        sub
          .setName('customize')
          .setDescription('Change the alert image or description')
          .addStringOption(account)
      ).addStringOption((opt) =>
        opt
          .setName('reset')
          .setDescription('Restore the default for a field')
          .addChoices(
            { name: 'Image', value: 'image' },
            { name: 'Description', value: 'description' },
            { name: 'Both', value: 'both' }
          )
      )
    )
    .addSubcommand((sub) =>
      sub.setName('remove').setDescription('Stop watching an account').addStringOption(account)
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('Show the accounts you manage'))
    .addSubcommand((sub) =>
      sub
        .setName('check')
        .setDescription(
          youtube ? 'Preview the latest video privately' : 'Check live status privately'
        )
        .addStringOption(account)
    );

  if (name === 'tiktok') {
    command
      .addSubcommand((sub) =>
        sub
          .setName('game')
          .setDescription('Set a game or category')
          .addStringOption(account)
          .addStringOption((opt) => game(opt).setRequired(true))
      )
      .addSubcommand((sub) =>
        sub
          .setName('cleargame')
          .setDescription('Clear the saved game or category')
          .addStringOption(account)
      );
  }
  return command;
}

export const tiktokCommand = platformCommand('tiktok', 'TikTok');
export const twitchCommand = platformCommand('twitch', 'Twitch');
export const youtubeCommand = platformCommand('youtube', 'YouTube');
export const commands = [help, mine, setup, tiktokCommand, twitchCommand, youtubeCommand];
export const commandJson = commands.map((command) => command.toJSON());
