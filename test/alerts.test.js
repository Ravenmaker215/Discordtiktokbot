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
  const everyone = { id: '1' };
  const guild = { roles: { everyone }, ownerId: 'owner' };
  const staff = (id = '50') => ({
    ...channel,
    id,
    permissionsFor: (who) => ({ has: () => who !== everyone || Boolean(state.public) }),
    send: async (payload) => {
      if (state.fail) throw new Error('Discord unavailable');
      sent.push({ channel: id, ...payload });
    }
  });
  const client = {
    channels: {
      fetch: async (id) => ({
        ...staff(id),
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
      return { name, type, value: value.id ?? value, role: value, channel: value, user: value };
    });
    let response;
    const interaction = {
      commandName,
      guildId,
      client,
      guild,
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
  async function click(
    source,
    action,
    { select, fields, user = 'admin', manager = true, guildId = '1', label } = {}
  ) {
    const modal = Boolean(fields);
    const components = modal
      ? []
      : source.components.map((r) =>
          r.toJSON().components.map((c) => ({ ...c, customId: c.custom_id }))
        );
    if (!modal) {
      assert.ok(components.length <= 5);
      const ids = components.flat().map((c) => c.customId);
      assert.ok(ids.every((id) => id.length <= 100));
      assert.equal(new Set(ids).size, ids.length);
    }
    const target = modal
      ? source.toJSON()
      : components
          .flat()
          .find((c) => c.customId.split(':')[2] === action && (!label || c.label === label));
    assert.ok(target && !target.disabled, 'Missing or disabled ' + action);
    let response;
    let deferred = false;
    const interaction = {
      guildId,
      guild,
      client,
      customId: target.custom_id,
      message: { components: components.map((components) => ({ components })) },
      inGuild: () => true,
      isChatInputCommand: () => false,
      isMessageComponent: () => !modal,
      isModalSubmit: () => modal,
      isFromMessage: () => true,
      user: { id: user },
      member: { id: user },
      memberPermissions: { has: () => manager },
      values: [select?.id ?? select ?? target.options?.[0]?.value],
      channels: new Map([[select?.id, select]]),
      roles: new Map([[select?.id, select]]),
      fields: { getTextInputValue: (key) => fields[key] ?? '' },
      deferUpdate: async () => {
        deferred = true;
      },
      deferReply: async (data) => {
        assert.equal(data.flags, MessageFlags.Ephemeral);
        deferred = true;
      },
      editReply: async (data) => {
        assert.ok(deferred);
        assert.deepEqual(data.allowedMentions.parse, []);
        response = data;
      },
      showModal: async (data) => {
        assert.ok(!deferred);
        response = data;
      }
    };
    await handleInteraction({ interaction, services, settings });
    return response;
  }
  return { run, click, staff, settings, services, sent, watcher, state };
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

test('owner menu filters accounts, edits a watch, restores defaults and confirms removal', async (t) => {
  const { run, click, services, staff } = await fixture(t);
  const username = 'my_user';
  await run('alerts setup', setup, 'admin');
  await run('youtube add', { creator }, 'second');
  await run('tiktok add', { username, description: 'First' });
  const all = await run('alerts manage', {}, 'admin');
  assert.match(all.embeds[0].toJSON().title, /2 watched/);
  const filtered = await click(all, 'member', { select: { id: 'creator' } });
  assert.match(filtered.embeds[0].toJSON().title, /1 watched/);
  assert.match(filtered.embeds[0].toJSON().description, /my\_user|my\\_user/);
  const account = await click(filtered, 'open');
  const modal = await click(account, 'edit');
  assert.equal(modal.toJSON().components[0].component.value, 'First');
  await assert.rejects(click(modal, 'save', { fields: { image: 'file:///private' } }), /HTTPS/);
  const edited = await click(modal, 'save', {
    fields: { image, description: 'Second', game: 'Chess' }
  });
  const moved = await click(edited, 'destination', { select: staff('40') });
  await assert.rejects(click(moved, 'ping', { select: { id: '1' } }), /@everyone/);
  const pinging = await click(moved, 'ping', { select: { id: '55' } });
  const watch = () => services.tiktok.store.get('1', username);
  const saved = await watch();
  assert.deepEqual(
    [saved.image, saved.game, saved.description, saved.channelId, saved.roleId, saved.addedBy],
    [image, 'Chess', 'Second', '40', '55', 'creator']
  );
  const quiet = await click(pinging, 'silent');
  const restored = await click(quiet, 'default');
  assert.equal((await watch()).roleId, null);
  assert.equal((await watch()).channelId, null);
  const cleared = await click(await click(restored, 'edit'), 'save', { fields: {} });
  assert.equal((await watch()).description, null);
  const confirm = await click(cleared, 'remove');
  const canceled = await click(confirm, 'cancel');
  assert.ok(await watch());
  const next = await click(canceled, 'remove');
  await services.tiktok.store.updateStatus(saved, { lastKnownLive: true });
  await click(next, 'confirm');
  assert.equal(await watch(), undefined);
  assert.equal((await services.youtube.store.list('1')).length, 1);
});

test('menus recheck permissions, server, revision and account identity on every click', async (t) => {
  const { run, click, services, sent, staff } = await fixture(t);
  await run('alerts logs', { channel: staff() }, 'admin');
  const username = 'example';
  await run('twitch add', { username }, 'admin');
  const open = async () => click(await run('alerts manage', {}, 'admin'), 'open');
  const pending = await click(await open(), 'remove');
  for (const opts of [{ manager: false }, { user: 'someone' }]) {
    assert.match((await click(pending, 'confirm', opts)).content, /Manage Server/);
    assert.match(sent.at(-1).embeds[0].toJSON().title, /Blocked/);
  }
  await assert.rejects(click(pending, 'confirm', { guildId: '2' }), /changed or removed/);
  await run('twitch customize', { username, image }, 'admin');
  await assert.rejects(click(pending, 'confirm'), /changed or removed/);
  const second = await click(await open(), 'remove');
  const previous = await services.twitch.store.get('1', username);
  await run('twitch remove', { username }, 'admin');
  await run('twitch add', { username }, 'admin');
  await assert.rejects(click(second, 'confirm'), /changed or removed/);
  await assert.rejects(
    services.twitch.store.edit('1', username, { manager: true }, null, {
      id: previous.id,
      revision: 0
    }),
    /changed/
  );
  assert.equal((await services.twitch.store.list('1')).length, 1);
});

test('menus page and filter by platform, including accounts added by another manager', async (t) => {
  const { run, click } = await fixture(t);
  for (let i = 0; i < 10; i++) await run('twitch add', { username: 'user' + i }, 'admin');
  await run('youtube add', { creator }, 'owner');
  const list = await run('alerts manage', { member: { id: 'admin' }, platform: 'twitch' }, 'admin');
  const next = await click(list, 'list', { label: 'Next' });
  assert.match(next.embeds[0].toJSON().footer.text, /2 of 2/);
  const back = await click(await click(next, 'open'), 'list');
  assert.match(back.embeds[0].toJSON().footer.text, /2 of 2/);
  const empty = await click(back, 'list', { label: 'YouTube' });
  assert.match(empty.embeds[0].toJSON().description, /No matching/);
  const youtube = await click(empty, 'list', { label: 'Clear member' });
  const details = await click(youtube, 'open');
  assert.match(details.embeds[0].toJSON().description, /UC_x5/);
  assert.equal((await click(details, 'edit')).toJSON().components.length, 2);
});

test('private audit trail records changes, roles and blocked writes without pinging or leaking signed URLs', async (t) => {
  const { run, click, settings, sent, staff, state } = await fixture(t);
  await run('alerts setup', setup, 'admin');
  assert.equal(sent.length, 0);
  state.public = true;
  await assert.rejects(run('alerts logs', { channel: staff() }, 'admin'), /private/);
  state.public = false;
  await assert.rejects(
    run('alerts logs', { channel: { ...staff(), guildId: '2' } }, 'admin'),
    /this server/
  );
  const logs = await click(await run('alerts logs', {}, 'admin'), 'logchannel', {
    select: staff()
  });
  assert.equal(sent[0].channel, '50');
  await run('alerts setup', setup, 'admin');
  const username = 'example';
  await run('tiktok add', {
    username,
    description: 'Hi @everyone',
    image: image + '?token=private'
  });
  const added = JSON.stringify(sent.at(-1));
  assert.match(added, /creator/);
  assert.match(added, /<#10>/);
  assert.doesNotMatch(added, /token=private|@everyone/);
  await run('tiktok customize', { username, description: 'Hello' });
  assert.match(JSON.stringify(sent.at(-1)), /Hi .*Hello/);
  await assert.rejects(run('tiktok remove', { username }, 'second'), /Only the member/);
  assert.match(JSON.stringify(sent.at(-1)), /Blocked.*second.*example/);
  await run('tiktok add', { username }, 'guest');
  assert.match(JSON.stringify(sent.at(-1)), /Blocked.*guest/);
  const count = sent.length;
  await run('tiktok list');
  await run('tiktok check', { username });
  await run('help');
  assert.equal(sent.length, count);
  await run('alerts disable', {}, 'admin');
  assert.equal((await settings.get('1')).logChannelId, '50');
  const changed = await click(logs, 'logchannel', { select: staff('60') });
  assert.deepEqual(
    sent.slice(-2).map((m) => m.channel),
    ['50', '60']
  );
  await assert.rejects(click(logs, 'logchannel', { select: staff('70') }), /changed/);
  await click(await click(changed, 'askstop'), 'stop');
  assert.equal((await settings.get('1')).logChannelId, null);
  assert.equal(sent.at(-1).channel, '60');
  assert.ok(sent.every((m) => m.allowedMentions.parse.length === 0));
});

test('server settings menu updates defaults; audit delivery fails closed without losing changes', async (t) => {
  const { run, click, settings, staff, state, sent } = await fixture(t);
  const start = await run('alerts settings', {}, 'admin');
  await assert.rejects(click(start, 'creators', { select: setup.role }), /stream channel/);
  const streams = await click(start, 'streams', { select: staff('10') });
  const videos = await click(streams, 'videos', { select: staff('20') });
  const creators = await click(videos, 'creators', { select: setup.role });
  assert.deepEqual(await settings.get('1'), {
    roleId: '30',
    channelId: '10',
    youtubeChannelId: '20'
  });
  await run('alerts logs', { channel: staff() }, 'admin');
  state.public = true;
  const same = await click(creators, 'same');
  assert.match(same.content, /log delivery failed/);
  assert.equal((await settings.get('1')).youtubeChannelId, null);
  state.public = false;
  state.fail = true;
  assert.match((await click(same, 'restrict')).content, /log delivery failed/);
  assert.equal((await settings.get('1')).roleId, null);
  assert.equal(sent.length, 1);
});
