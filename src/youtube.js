import { DomUtils, parseDocument } from 'htmlparser2';

const channelId = /^UC[\w-]{22}$/;
const videoId = /^[\w-]{11}$/;
const origin = 'https://www.youtube.com';

export function normalizeChannelId(input) {
  if (!channelId.test(input)) throw new Error('Use a YouTube channel ID starting with UC.');
  return input;
}

function channelReference(input) {
  let value = input.trim();
  if (/^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\//i.test(value)) {
    const url = new URL(/^https?:/i.test(value) ? value : 'https://' + value);
    const [, first, second] = url.pathname.split('/');
    if (first === 'channel') return normalizeChannelId(second);
    value = decodeURIComponent(first);
    if (!value.startsWith('@')) throw new Error('Use the channel link, not a video link.');
  }
  if (channelId.test(value)) return value;
  if (!/^@[\p{L}\p{N}\p{M}_.\u00b7-]{1,60}$/u.test(value)) {
    throw new Error('Enter a YouTube @handle, channel URL or UC channel ID.');
  }
  return value;
}

async function request(path) {
  const response = await fetch(origin + path, {
    signal: AbortSignal.timeout(15000),
    redirect: 'error'
  });
  if (!response.ok)
    throw new Error(
      'YouTube returned HTTP ' + response.status + '. Check the channel or try again later.'
    );
  return response.text();
}

export async function resolveChannel(input) {
  const value = channelReference(input);
  if (channelId.test(value)) return value;
  const html = await request('/@' + encodeURIComponent(value.slice(1)));
  const doc = parseDocument(html);
  for (const { attribs } of DomUtils.getElementsByTagName('link', doc)) {
    if (!attribs.href || !URL.canParse(attribs.href, origin)) continue;
    const link = new URL(attribs.href, origin);
    if (link.origin !== origin) continue;
    const id =
      attribs.rel === 'canonical' && link.pathname.startsWith('/channel/')
        ? link.pathname.split('/')[2]
        : attribs.type === 'application/rss+xml' && link.searchParams.get('channel_id');
    if (channelId.test(id)) return id;
  }
  throw new Error('Could not resolve that YouTube handle. Try the UC channel ID instead.');
}

function childText(parent, name) {
  const element = parent.children.find((child) => child.name === name);
  return element ? DomUtils.textContent(element).trim() : '';
}

export function parseChannelFeed(xml, id) {
  const doc = parseDocument(xml, { xmlMode: true });
  const feed = doc.children.find((node) => node.name === 'feed');
  // YouTube sometimes omits the leading UC from the feed-level ID.
  if (!feed || ![id, id.slice(2)].includes(childText(feed, 'yt:channelId'))) {
    throw new Error('YouTube did not return the expected channel feed.');
  }
  const hostName = childText(feed, 'title') || id;
  const videos = [];
  for (const entry of feed.children.filter((node) => node.name === 'entry')) {
    const key = childText(entry, 'yt:videoId');
    const published = Date.parse(childText(entry, 'published'));
    const owner = childText(entry, 'yt:channelId');
    if (!videoId.test(key) || !Number.isFinite(published) || (owner && owner !== id)) {
      throw new Error('Incomplete YouTube video data. Please try again later.');
    }
    const group = entry.children.find((node) => node.name === 'media:group');
    videos.push({
      id: key,
      hostName,
      published,
      title: childText(entry, 'title') || 'New YouTube video',
      description: group && childText(group, 'media:description'),
      url: origin + '/watch?v=' + key,
      previewImageUrl: 'https://i.ytimg.com/vi/' + key + '/hqdefault.jpg'
    });
  }
  return { hostName, videos: videos.sort((a, b) => a.published - b.published) };
}

export async function fetchChannelFeed(id) {
  const xml = await request('/feeds/videos.xml?channel_id=' + normalizeChannelId(id));
  return parseChannelFeed(xml, id);
}
