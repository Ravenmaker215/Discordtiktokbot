import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeTikTokUsername } from './usernames.js';

class JsonFile {
  constructor(filePath, initial) {
    this.filePath = filePath;
    this.initial = initial;
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      return JSON.parse(await fs.readFile(this.filePath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return structuredClone(this.initial);
      throw error;
    }
  }

  update(mutator) {
    const next = this.queue.then(async () => {
      const data = await this.load();
      const result = await mutator(data);
      const temp = this.filePath + '.tmp';
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(temp, JSON.stringify(data, null, 2) + '\n');
      await fs.rename(temp, this.filePath);
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }
}

export class SettingsStore extends JsonFile {
  constructor(filePath) {
    super(filePath, { guilds: {} });
  }

  async get(guildId) {
    return (await this.load()).guilds[guildId] ?? {};
  }

  set(guildId, changes, expectedLogChannel) {
    return this.update((data) => {
      const previous = data.guilds[guildId] ?? {};
      if (
        expectedLogChannel !== undefined &&
        (previous.logChannelId ?? null) !== expectedLogChannel
      ) {
        throw new Error('Log channel changed. Reopen /alerts logs.');
      }
      const settings = { ...previous, ...changes };
      data.guilds[guildId] = settings;
      return { previous, settings };
    });
  }
}

export class AccessDenied extends Error {}

function ownsWatch(user, actor) {
  return actor.creator && user.memberAdded && user.addedBy === actor.id;
}

export function canCustomize(user, actor) {
  return Boolean(
    user &&
    (actor.manager ||
      ownsWatch(user, actor) ||
      (actor.editorsEnabled && user.editorIds?.includes(actor.id)))
  );
}

function authorize(user, actor, changes) {
  if (actor.manager) return;
  const own = ownsWatch(user, actor);
  if (changes === null && own) return;
  if (
    changes &&
    canCustomize(user, actor) &&
    Object.keys(changes).every(
      (key) => key === 'image' || key === 'description' || (own && key === 'game')
    )
  )
    return;
  throw new AccessDenied(
    'Only the member who added this account or a server manager can manage it. For the image and description, ask a manager to assign you in /alerts manage.'
  );
}

const uploadPattern = /^upload:([a-f0-9-]{36}\.(?:png|jpg|gif|webp))$/;

export class WatchStore extends JsonFile {
  constructor(filePath, normalizeUsername = normalizeTikTokUsername) {
    super(filePath, { version: 2, users: [] });
    this.normalizeUsername = normalizeUsername;
    this.imageDir = filePath + '.images';
  }

  async readImage(user) {
    const name = uploadPattern.exec(user.image)?.[1];
    if (!name) return null;
    try {
      return {
        name: 'alert.' + name.split('.').pop(),
        attachment: await fs.readFile(path.join(this.imageDir, name))
      };
    } catch {
      console.warn('Uploaded image unavailable for watch ' + user.id + '. Using the default.');
      return null;
    }
  }

  // Store only a unique filename in JSON. Replace the old file after the JSON commit succeeds.
  async changeWatch(changes, mutate) {
    let staged;
    let result;
    try {
      result = await this.update(async (data) => {
        const next = mutate(data);
        if (Buffer.isBuffer(changes?.image?.bytes)) {
          const { bytes, extension } = changes.image;
          const name = randomUUID() + '.' + extension;
          if (!uploadPattern.test('upload:' + name)) throw new Error('Unsupported image type.');
          await fs.mkdir(this.imageDir, { recursive: true });
          staged = path.join(this.imageDir, name);
          await fs.writeFile(staged, bytes, { flag: 'wx' });
          next.user.image = 'upload:' + name;
        }
        return next;
      });
    } catch (error) {
      if (staged) await fs.unlink(staged).catch(() => {});
      throw error;
    }
    const old = uploadPattern.exec(result.previous?.image)?.[1];
    if (old && (changes === null || result.previous.image !== result.user.image)) {
      await fs.unlink(path.join(this.imageDir, old)).catch(() => {});
    }
    return result;
  }

  // Old lists had no guild ID. Bind them to their actual alert channel when possible.
  async migrateLegacy(resolveGuild) {
    const { users } = await this.load();
    if (users.every((user) => user.guildId && user.id)) return;
    const legacy = users.filter((user) => !user.guildId);
    const guilds = new Map();
    for (const { channelId } of legacy) {
      if (!guilds.has(channelId)) guilds.set(channelId, await resolveGuild(channelId));
    }
    await this.update((data) => {
      data.version = 2;
      for (const user of data.users) {
        user.guildId ??= guilds.get(user.channelId);
        user.id ??= randomUUID();
      }
    });
  }

  async list(guildId) {
    const { users } = await this.load();
    return users
      .filter((user) => user.guildId && (!guildId || user.guildId === guildId))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  async get(guildId, username) {
    const key = this.normalizeUsername(username);
    return (await this.load()).users.find(
      (user) => user.guildId === guildId && user.username === key
    );
  }

  // Check ownership inside the write queue, including when two people add at once.
  add(guildId, username, actor, fields, initial = {}) {
    const key = this.normalizeUsername(username);
    return this.changeWatch(fields, (data) => {
      if (!actor.manager && !actor.creator)
        throw new AccessDenied('You need the creator role to add accounts.');
      const existing = data.users.find((u) => u.guildId === guildId && u.username === key);
      const now = new Date().toISOString();
      if (existing) {
        if (!actor.manager && !ownsWatch(existing, actor)) {
          throw new AccessDenied(
            'Only the member who added this account or a manager can add it again. Use /myalerts for assigned accounts.'
          );
        }
        authorize(existing, actor, fields);
        const previous = { ...existing };
        Object.assign(existing, fields, { updatedAt: now, revision: (existing.revision ?? 0) + 1 });
        return { created: false, user: existing, previous };
      }
      const user = {
        ...initial,
        ...fields,
        id: randomUUID(),
        guildId,
        username: key,
        addedBy: actor.id,
        memberAdded: !actor.manager,
        addedAt: now,
        updatedAt: now,
        lastKnownLive: false,
        lastCheckedAt: null,
        lastNotifiedAt: null,
        lastError: null
      };
      data.users.push(user);
      return { created: true, user };
    });
  }

  edit(guildId, username, actor, changes, expected) {
    const key = this.normalizeUsername(username);
    return this.changeWatch(changes, (data) => {
      const user = data.users.find((u) => u.guildId === guildId && u.username === key);
      if (!user) throw new Error("That account is not on this server's watch list.");
      authorize(user, actor, changes);
      // Only configuration writes invalidate a panel. Background polls do not.
      if (expected && (user.id !== expected.id || (user.revision ?? 0) !== expected.revision)) {
        throw new Error('This account changed. Reopen the account before editing it.');
      }
      const previous = { ...user };
      if (changes === null) {
        data.users.splice(data.users.indexOf(user), 1);
      } else {
        Object.assign(user, changes, {
          updatedAt: new Date().toISOString(),
          revision: (user.revision ?? 0) + 1
        });
      }
      return { user, previous };
    });
  }

  updateStatus(watch, status) {
    return this.update((data) => {
      const user = data.users.find((u) => u.id === watch.id && u.guildId === watch.guildId);
      if (user) Object.assign(user, status);
      return user;
    });
  }
}
