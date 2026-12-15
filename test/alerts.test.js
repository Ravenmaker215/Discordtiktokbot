import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ChannelType,
  CommandInteractionOptionResolver,
  MessageFlags,
  PermissionFlagsBits
} from 'discord.js';
import { commandJson } from '../src/commands.js';
import { handleInteraction } from '../src/interactions.js';
import { LiveWatcher } from '../src/live-watcher.js';
import { SettingsStore, WatchStore } from '../src/storage.js';
import { normalizeTwitchUsername } from '../src/twitch-usernames.js';
import { normalizeChannelId, parseChannelFeed, resolveChannel } from '../src/youtube.js';

const creator = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
const image = 'https://example.org/photo.jpg';
const channel = { type: ChannelType.GuildText, guildId: '1', id: '10' };
const youtube_channel = { ...channel, id: '20' };
const setup = { role: { id: '30' }, channel, youtube_channel };

function feed(...ids) {
  return parseChannelFeed(
    '<feed><yt:channelId>' +
      creator.slice(2) +
      '</yt:channelId><title>A &amp; B</title>' +
      ids
        .map(
          (n) =>
            '<entry><yt:videoId>abcdefghij' +
            n +
            '</yt:videoId><yt:channelId>' +
            creator +
            '</yt:channelId><published>2026-01-0' +
            n +
            'T00:00:00Z</published><title>Clip ' +
            n +
            '</title><media:group><media:description>Original</media:description></media:group></entry>'
        )
        .join('') +
      '</feed>',
    creator
  );
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bot-tests-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = new SettingsStore(path.join(dir, 'settings.json'));
  const state = {
    youtube: feed(2, 1),
    twitch: { isLive: true, gameName: 'Chess', title: 'My stream' },
    tiktok: { isLive: false }
  };
  const services = {};
  const sent = [];
  const client = {
    channels: {
      fetch: async (id) => ({
        guildId: '1',
        isTextBased: () => true,
        send: async (payload) => {
          if (state.fail) throw new Error('Discord unavailable');
          sent.push({ channel: id, ...payload });
        }
      })
    }
  };
  for (const [platform, normalize] of Object.entries({
    youtube: normalizeChannelId,
    twitch: normalizeTwitchUsername,
    tiktok: undefined
  })) {
    services[platform] = {
      store: new WatchStore(path.join(dir, platform + '.json'), normalize),
      checker: { configured: true, fetchStatus: async () => state[platform] }
    };
  }

  function watcher(platform) {
    return new LiveWatcher({
      platform,
      client,
      settings,
      ...services[platform],
      logger: { warn() {} }
    });
  }

  async function run(command, values = {}, user = 'creator', guildId = '1') {
    const [commandName, sub] = command.split(' ');
    const definition = commandJson.find((c) => c.name === commandName);
    const subcommand = definition.options.find((c) => c.name === sub);
    if (sub) assert.ok(subcommand);
    const options = Object.entries(values).map(([name, value]) => {
      const { type } = subcommand.options.find((opt) => opt.name === name);
      return { name, type, value: value.id ?? value, role: value, channel: value };
    });
    let response;
    const interaction = {
      commandName,
      guildId,
      channel,
      user: { id: user },
      member: { roles: { cache: new Set(user === 'guest' ? [] : ['30']) } },
      memberPermissions: {
        has: (perm) => user === 'admin' && perm === PermissionFlagsBits.ManageGuild
      },
      inGuild: () => true,
      isChatInputCommand: () => true,
      options: new CommandInteractionOptionResolver(
        null,
        sub ? [{ name: sub, type: 1, options }] : []
      ),
      deferReply: async (reply) => assert.equal(reply.flags, MessageFlags.Ephemeral),
      editReply: async (data) => {
        response = data;
      }
    };
    await handleInteraction({ interaction, services, settings });
    assert.deepEqual(response.allowedMentions.parse, []);
    return response;
  }
  return { run, settings, services, sent, watcher, state };
}

test('public help and manager-only setup, role revocation and guild isolation', async (t) => {
  const { run, settings, services } = await fixture(t);
  assert.deepEqual(
    commandJson.filter((c) => c.default_member_permissions).map((c) => c.name),
    ['alerts']
  );
  assert.match((await run('help', {}, 'guest')).embeds[0].toJSON().description, /Manage Server/);
  assert.match((await run('alerts setup', setup)).content, /Manage Server/);
  assert.match((await run('youtube add', { creator })).content, /Manage Server/);
  await assert.rejects(run('alerts setup', { ...setup, role: { id: '1' } }, 'admin'), /@everyone/);
  await run('alerts setup', setup, 'admin');
  const persisted = new SettingsStore(settings.filePath);
  assert.equal((await persisted.get('1')).roleId, '30');
  assert.match((await run('help', {}, 'guest')).embeds[0].toJSON().description, /<@&30>/);
  await run('youtube add', { creator }, 'guest');
  await run('youtube add', { creator }, 'creator', '2');
  assert.equal((await services.youtube.store.list()).length, 0);
  await run('youtube add', { creator });
  await run('youtube remove', { creator }, 'guest');
  await run('alerts disable', {}, 'admin');
  await run('youtube remove', { creator });
  assert.equal((await services.youtube.store.list()).length, 1);
  await run('youtube remove', { creator }, 'admin');
  assert.equal((await services.youtube.store.list()).length, 0);
});

test('creator ownership covers duplicate adds, edits, games and removal', async (t) => {
  const { run, services } = await fixture(t);
  const username = 'my_user';
  await run('alerts setup', setup, 'admin');
  await assert.rejects(run('tiktok add', { username, channel }), /managers/);
  await assert.rejects(run('twitch add', { username, role: setup.role }), /managers/);
  await assert.rejects(run('twitch add', { username, image: 'file:///abc' }), /HTTPS/);
  await run('tiktok add', { username, game: 'Chess' });
  for (const sub of ['add', 'remove', 'game', 'cleargame', 'customize']) {
    const values = { username };
    if (sub === 'customize') values.image = image;
    if (sub === 'game') values.game = 'Go';
    await assert.rejects(run('tiktok ' + sub, values, 'second'), /Only the member/);
  }
  assert.equal((await services.tiktok.store.get('1', username)).game, 'Chess');
  await run('tiktok cleargame', { username });
  assert.equal((await services.tiktok.store.get('1', username)).game, null);
  const results = await Promise.allSettled(
    ['creator', 'second'].map((id) => run('twitch add', { username }, id))
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('YouTube baselines old videos, posts in sequence, retries and remembers across restarts', async (t) => {
  const { run, services, state, watcher, sent } = await fixture(t);
  await run('alerts setup', setup, 'admin');
  await run('youtube add', { creator });
  await watcher('youtube').tick();
  assert.equal(sent.length, 0);
  await run('youtube customize', { creator, description: 'Test @everyone', image });
  const preview = await run('youtube check', { creator });
  assert.equal(preview.embeds[0].toJSON().image.url, image);
  assert.equal(sent.length, 0);
  state.youtube = feed(4, 3, 2);
  state.fail = true;
  await watcher('youtube').tick();
  assert.equal(sent.length, 0);
  state.fail = false;
  await watcher('youtube').tick();
  services.youtube.store = new WatchStore(services.youtube.store.filePath, normalizeChannelId);
  await watcher('youtube').tick();
  assert.deepEqual(
    sent.map((m) => m.embeds[0].toJSON().title),
    ['Clip 3', 'Clip 4']
  );
  assert.equal(sent[0].channel, '20');
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: [] });
  assert.equal(sent[0].embeds[0].toJSON().image.url, image);
  assert.equal(sent[0].embeds[0].toJSON().description, 'Test @everyone');
  assert.equal(
    sent[0].components[0].toJSON().components[0].url,
    'https://www.youtube.com/watch?v=abcdefghij3'
  );
  await run('youtube customize', { creator, reset: 'both' });
  const reset = (await run('youtube check', { creator })).embeds[0].toJSON();
  assert.equal(reset.description, 'Original');
  assert.match(reset.image.url, /ytimg/);
  await run('youtube remove', { creator });
  state.youtube = feed(5);
  await watcher('youtube').tick();
  assert.equal(sent.length, 2);
});

test('admin destinations and ping roles, previews and stream customization', async (t) => {
  const { run, state, watcher, sent } = await fixture(t);
  await run('alerts setup', setup, 'admin');
  await run('youtube add', { creator, channel, role: { id: '55' } }, 'admin');
  state.youtube = feed(3);
  await watcher('youtube').tick();
  assert.equal(sent[0].channel, '10');
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ['55'] });
  assert.match(sent[0].content, /^<@&55>/);
  const username = 'my_user';
  for (const platform of ['tiktok', 'twitch']) {
    await run(platform + ' add', { username, image, description: 'Testing' });
    const check = await run(platform + ' check', { username });
    assert.equal(check.embeds[0].toJSON().description, 'Testing');
    state[platform].isLive = true;
    await watcher(platform).tick();
    await watcher(platform).tick();
    assert.equal(sent.at(-1).channel, '10');
    assert.equal(sent.at(-1).embeds[0].toJSON().image.url, image);
  }
  assert.equal(sent.length, 3);
  assert.equal(sent.at(-1).embeds[0].toJSON().fields[0].value, 'Chess');
});

test('existing alerts migrate without replay or reassignment', async (t) => {
  const { services, watcher, sent, run } = await fixture(t);
  const store = services.twitch.store;
  const username = 'legacy';
  await writeFile(
    store.filePath,
    JSON.stringify({
      version: 1,
      users: [{ username, channelId: '44', roleId: '55', lastKnownLive: true, addedBy: 'creator' }]
    })
  );
  await store.migrateLegacy(async () => '1');
  await run('alerts setup', setup, 'admin');
  await assert.rejects(run('twitch remove', { username }), /Only the member/);
  await watcher('twitch').tick();
  assert.equal(sent.length, 0);
  assert.equal((await store.get('1', username)).roleId, '55');
  const same = await store.add('2', username, { manager: true, id: 'admin' }, { channelId: '99' });
  assert.equal(same.created, true);
  assert.equal((await store.list()).length, 2);
  await watcher('twitch').tick();
  assert.equal(sent.length, 0);
  assert.match((await store.get('2', username)).lastError, /same server/);
});

test('YouTube handles, channel links, XML entities and bad responses', async (t) => {
  assert.equal(feed(1).hostName, 'A & B');
  assert.throws(() => parseChannelFeed('<html>bad</html>', creator), /expected/);
  assert.equal(await resolveChannel('https://youtube.com/channel/' + creator + '/videos'), creator);
  await assert.rejects(resolveChannel('https://example.com/@test'), /YouTube/);
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://www.youtube.com/@test');
    return new Response(
      '<link rel="canonical" href="https://www.youtube.com/channel/' + creator + '">'
    );
  });
  assert.equal(await resolveChannel('https://www.youtube.com/@test/videos'), creator);
  assert.equal(await resolveChannel('@test'), creator);
});
