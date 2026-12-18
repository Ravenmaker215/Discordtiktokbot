import { setTimeout as sleep } from 'node:timers/promises';
import { destinationFor, sendAlert } from './alerts.js';

export class LiveWatcher {
  constructor({
    client,
    platform,
    store,
    checker,
    settings,
    pollMs,
    defaultAlertChannelId,
    logger = console
  }) {
    Object.assign(this, {
      client,
      platform,
      store,
      checker,
      settings,
      pollMs,
      defaultAlertChannelId,
      logger
    });
    this.stopped = true;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(1000);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  schedule(delayMs) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      try {
        await this.tick();
      } catch (error) {
        this.logger.warn(this.platform + ' polling failed:', error.message);
      } finally {
        this.schedule(this.pollMs);
      }
    }, delayMs);
  }

  async tick() {
    const users = await this.store.list();
    for (const watch of users) {
      try {
        if (this.platform === 'youtube') await this.checkUploads(watch);
        else await this.checkStream(watch);
      } catch (error) {
        this.logger.warn(
          'Failed to check ' + this.platform + ' ' + watch.username + ': ' + error.message
        );
        await this.store.updateStatus(watch, {
          lastCheckedAt: new Date().toISOString(),
          lastError: error.message
        });
      }
    }
  }

  async deliver(watch, status) {
    // Re-read after network requests in case the creator edited or removed the watch.
    const user = await this.store.get(watch.guildId, watch.username);
    if (!user || user.id !== watch.id) return false;
    const channelId =
      user.channelId ||
      (user.memberAdded
        ? destinationFor(this.platform, await this.settings.get(user.guildId))
        : this.defaultAlertChannelId);
    await sendAlert(this.client, this.platform, user, status, channelId, this.store);
    return true;
  }

  async checkStream(watch) {
    let status;
    try {
      status = await this.checker.fetchStatus(watch.username);
    } catch {
      await sleep(1500);
      status = await this.checker.fetchStatus(watch.username);
    }
    const now = new Date().toISOString();
    const changes = {
      lastKnownLive: status.isLive,
      lastCheckedAt: now,
      lastError: null,
      lastRoomId: status.roomId
    };
    if (status.isLive && !watch.lastKnownLive) {
      if (!(await this.deliver(watch, status))) return;
      changes.lastLiveAt = now;
      changes.lastNotifiedAt = now;
    } else if (!status.isLive && watch.lastKnownLive) {
      changes.lastOfflineAt = now;
    }
    await this.store.updateStatus(watch, changes);
  }

  async checkUploads(watch) {
    const { videos, hostName } = await this.checker.fetchStatus(watch.username);
    const seen = new Set(watch.seenVideos);
    let sincePublished = watch.sincePublished;
    // Save each successful post. A failed send stays pending for the next poll.
    for (const video of videos) {
      if (seen.has(video.id) || video.published < watch.sincePublished) continue;
      if (!(await this.deliver(watch, video))) return;
      seen.add(video.id);
      // Keep an age boundary even after very old IDs leave the bounded history.
      if (seen.size > 100) {
        sincePublished = Math.max(sincePublished, Math.min(videos[0].published, Date.now()));
      }
      await this.store.updateStatus(watch, {
        sincePublished,
        seenVideos: [...seen].slice(-100),
        lastNotifiedAt: new Date().toISOString()
      });
    }
    await this.store.updateStatus(watch, {
      displayName: hostName,
      lastCheckedAt: new Date().toISOString(),
      lastError: null
    });
  }
}
