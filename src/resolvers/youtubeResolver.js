import crypto from 'node:crypto';
import { config } from '../config.js';
import { parseTimeToSeconds } from '../utils/format.js';
import { httpGetJson } from '../utils/http.js';
import { runYtDlpJson } from '../utils/ytdlp.js';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

const INNERTUBE_BASE = 'https://youtubei.googleapis.com/youtubei/v1';

const IOS_USER_AGENT =
  'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

const IOS_CLIENT_CONTEXT = {
  client: {
    clientName: 'IOS',
    clientVersion: '20.10.4',
    deviceMake: 'Apple',
    deviceModel: 'iPhone16,2',
    osName: 'iPhone',
    osVersion: '18.3.2.22D82',
    hl: 'ru',
    gl: 'RU',
  },
};

const WEB_CLIENT_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250301.00.00',
    hl: 'ru',
    gl: 'RU',
  },
};

export function isYouTubeUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function extractYouTubeVideoId(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    let id = null;

    if (host === 'youtu.be' || host === 'www.youtu.be') {
      id = parsed.pathname.split('/').filter(Boolean)[0] || null;
    } else if (parsed.searchParams.get('v')) {
      id = parsed.searchParams.get('v');
    } else {
      const m = parsed.pathname.match(/^\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
      if (m) id = m[1];
    }

    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function parseYouTubeTimestamp(tParam) {
  if (!tParam) return 0;
  const raw = String(tParam).trim();
  if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);

  let total = 0;
  const regex = /(\d+)(h|m|s)/gi;
  let matched = false;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    matched = true;
    const val = Number.parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    if (unit === 'h') total += val * 3600;
    else if (unit === 'm') total += val * 60;
    else total += val;
  }
  return matched ? total : 0;
}

export function isYouTubePlaylistUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const listId = parsed.searchParams.get('list');
    if (parsed.pathname.startsWith('/playlist') && listId) return true;
    if (listId && listId.length >= 2) return true;
    return false;
  } catch {
    return false;
  }
}

function readRunsText(obj) {
  if (!obj) return '';
  if (typeof obj === 'string') return obj;
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((r) => r?.text || '').join('');
  }
  return '';
}

function createYouTubeTrack({ videoId, title, author, duration = null, isLive = false, thumbnail = null, startTime = 0 }) {
  return {
    id: crypto.randomUUID(),
    title: String(title || 'YouTube').trim(),
    author: String(author || 'YouTube').trim(),
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    isLive: Boolean(isLive),
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnail: thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    platform: 'youtube',
    resolverType: 'youtube',
    youtubeVideoId: videoId,
    startTime: startTime > 0 ? startTime : 0,
  };
}

async function innertubePost(endpoint, payload, { headers = {}, timeoutMs = 10000 } = {}) {
  return httpGetJson(`${INNERTUBE_BASE}/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(payload),
    timeoutMs,
  });
}

/**
 * Fetches track metadata AND direct audio stream URL from youtubei.googleapis.com (IOS client).
 * Fast (~500ms) and works even when www.youtube.com DNS is blocked.
 */
export async function getYouTubeDirectStream(videoId) {
  if (!videoId) return null;

  try {
    const data = await innertubePost(
      'player',
      {
        videoId,
        context: IOS_CLIENT_CONTEXT,
      },
      {
        headers: { 'User-Agent': IOS_USER_AGENT },
        timeoutMs: 10000,
      }
    );

    if (data?.playabilityStatus?.status !== 'OK') {
      return null;
    }

    const details = data.videoDetails || {};
    const streaming = data.streamingData || {};
    const isLive = Boolean(details.isLiveContent && streaming.hlsManifestUrl);
    const thumbs = details.thumbnail?.thumbnails || [];
    const thumbnail = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const duration = Number.parseInt(details.lengthSeconds, 10);

    const meta = {
      title: details.title || null,
      author: details.author || 'YouTube',
      duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      thumbnail,
      isLive,
    };

    if (isLive && streaming.hlsManifestUrl) {
      return {
        ...meta,
        streamUrl: streaming.hlsManifestUrl,
        headers: { 'User-Agent': IOS_USER_AGENT },
        isHls: true,
      };
    }

    const allFormats = [...(streaming.adaptiveFormats || []), ...(streaming.formats || [])];
    const audioFormats = allFormats.filter(
      (f) => f?.url && String(f.mimeType || '').toLowerCase().startsWith('audio/')
    );

    if (audioFormats.length === 0) {
      // Fall back to muxed mp4 if present
      const muxed = allFormats.filter((f) => f?.url);
      if (muxed.length === 0) return null;
      muxed.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      return {
        ...meta,
        streamUrl: muxed[0].url,
        headers: { 'User-Agent': IOS_USER_AGENT },
        contentLength: Number.parseInt(muxed[0].contentLength, 10) || null,
        isHls: false,
      };
    }

    // Prefer opus/webm then highest bitrate audio
    audioFormats.sort((a, b) => {
      const aOpus = String(a.mimeType || '').includes('opus') ? 1 : 0;
      const bOpus = String(b.mimeType || '').includes('opus') ? 1 : 0;
      if (aOpus !== bOpus) return bOpus - aOpus;
      return (b.bitrate || 0) - (a.bitrate || 0);
    });

    return {
      ...meta,
      streamUrl: audioFormats[0].url,
      headers: { 'User-Agent': IOS_USER_AGENT },
      contentLength: Number.parseInt(audioFormats[0].contentLength, 10) || null,
      isHls: false,
    };
  } catch {
    return null;
  }
}

async function resolveYouTubePlaylistViaInnerTube(playlistId, videoId, originalUrl) {
  const payload = {
    context: WEB_CLIENT_CONTEXT,
    playlistId,
    ...(videoId ? { videoId } : {}),
  };

  const data = await innertubePost('next', payload, { timeoutMs: 12000 });
  const playlistObj = data?.contents?.twoColumnWatchNextResults?.playlist?.playlist || null;
  const playlistTitle = playlistObj?.title || 'Плейлист YouTube';

  const seen = new Set();
  const tracks = [];
  const limit = playlistId.startsWith('RD') ? Math.min(25, config.maxPlaylistTracks) : config.maxPlaylistTracks;

  function walk(node) {
    if (!node || typeof node !== 'object' || tracks.length >= limit) return;
    if (node.playlistPanelVideoRenderer?.videoId) {
      const v = node.playlistPanelVideoRenderer;
      const vid = v.videoId;
      if (vid && !seen.has(vid)) {
        seen.add(vid);
        const title = readRunsText(v.title).trim();
        if (title && title !== '[Private video]' && title !== '[Deleted video]') {
          const author = readRunsText(v.shortBylineText) || readRunsText(v.longBylineText) || 'YouTube';
          const lenStr = readRunsText(v.lengthText).trim();
          const duration = lenStr ? parseTimeToSeconds(lenStr) : null;
          const thumbs = v.thumbnail?.thumbnails || [];
          const thumbnail = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : null;
          tracks.push(createYouTubeTrack({ videoId: vid, title, author, duration, thumbnail }));
        }
      }
      return;
    }
    for (const val of Object.values(node)) {
      if (Array.isArray(val)) val.forEach(walk);
      else if (val && typeof val === 'object') walk(val);
    }
  }
  walk(data);

  if (tracks.length === 0) {
    return null;
  }

  if (videoId && tracks.length > 1) {
    const idx = tracks.findIndex((t) => t.youtubeVideoId === videoId);
    if (idx > 0) {
      const reordered = [...tracks.slice(idx), ...tracks.slice(0, idx)];
      tracks.splice(0, tracks.length, ...reordered);
    }
  }

  const totalCount = Number.parseInt(playlistObj?.totalVideos, 10);
  return {
    type: 'playlist',
    platform: 'youtube',
    playlistTitle,
    playlistUrl: originalUrl,
    playlistThumbnail: tracks[0]?.thumbnail || null,
    tracks,
    truncated: Number.isFinite(totalCount) && totalCount > tracks.length,
    totalAvailable: Number.isFinite(totalCount) ? totalCount : tracks.length,
  };
}

function normalizeYtDlpYouTubeEntry(entry, startTime = 0) {
  const id = entry.id || extractYouTubeVideoId(entry.webpage_url || entry.url || '') || '';
  const url =
    entry.webpage_url ||
    (entry.url && /^https?:\/\//i.test(entry.url)
      ? entry.url
      : id
        ? `https://www.youtube.com/watch?v=${id}`
        : null);

  if (!url) return null;

  const title = (entry.title || '').trim();
  if (!title || title === '[Private video]' || title === '[Deleted video]') {
    return null;
  }

  const thumbnail =
    entry.thumbnail ||
    (Array.isArray(entry.thumbnails) && entry.thumbnails.length > 0
      ? entry.thumbnails[entry.thumbnails.length - 1]?.url
      : id
        ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
        : null);

  if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) {
    return createYouTubeTrack({
      videoId: id,
      title,
      author: entry.uploader || entry.channel || entry.artist || 'YouTube',
      duration: Number.isFinite(entry.duration) ? Math.round(entry.duration) : null,
      isLive: Boolean(entry.is_live || entry.live_status === 'is_live'),
      thumbnail,
      startTime,
    });
  }

  return {
    id: crypto.randomUUID(),
    title,
    author: entry.uploader || entry.channel || entry.artist || 'YouTube',
    duration: Number.isFinite(entry.duration) ? Math.round(entry.duration) : null,
    isLive: Boolean(entry.is_live || entry.live_status === 'is_live'),
    url,
    thumbnail,
    platform: 'youtube',
    resolverType: 'ytdlp',
    startTime: startTime > 0 ? startTime : 0,
  };
}

export async function resolveYouTubeUrl(urlStr) {
  const parsed = new URL(urlStr);
  const startTime = parseYouTubeTimestamp(parsed.searchParams.get('t') || parsed.searchParams.get('start'));
  const videoId = extractYouTubeVideoId(urlStr);

  if (isYouTubePlaylistUrl(urlStr)) {
    const listId = parsed.searchParams.get('list') || '';

    // Primary: fast native InnerTube API via youtubei.googleapis.com
    try {
      const innerPlaylist = await resolveYouTubePlaylistViaInnerTube(listId, videoId, urlStr);
      if (innerPlaylist) return innerPlaylist;
    } catch {
      // Fall through to yt-dlp
    }

    const isAutoMix = listId.startsWith('RD');
    const limit = isAutoMix ? Math.min(25, config.maxPlaylistTracks) : config.maxPlaylistTracks;

    const data = await runYtDlpJson(
      [
        '--flat-playlist',
        '--dump-single-json',
        '--playlist-end',
        String(limit),
        urlStr,
      ],
      { timeoutMs: 45000 }
    );

    const rawEntries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [];
    const tracks = rawEntries.map((entry) => normalizeYtDlpYouTubeEntry(entry)).filter(Boolean);

    if (tracks.length === 0) {
      throw new Error('Плейлист YouTube пуст или недоступен (возможно, он приватный).');
    }

    if (videoId && tracks.length > 1) {
      const idx = tracks.findIndex((t) => t.url.includes(`v=${videoId}`));
      if (idx > 0) {
        const reordered = [...tracks.slice(idx), ...tracks.slice(0, idx)];
        tracks.splice(0, tracks.length, ...reordered);
      }
    }

    return {
      type: 'playlist',
      platform: 'youtube',
      playlistTitle: data.title || 'Плейлист YouTube',
      playlistUrl: data.webpage_url || urlStr,
      playlistThumbnail: tracks[0]?.thumbnail || null,
      tracks,
      truncated: Number.isFinite(data.playlist_count) && data.playlist_count > tracks.length,
      totalAvailable: Number.isFinite(data.playlist_count) ? data.playlist_count : tracks.length,
    };
  }

  // Single video: try native InnerTube API first (instant, works even if www.youtube.com DNS is blocked)
  if (videoId) {
    const direct = await getYouTubeDirectStream(videoId);
    if (direct && direct.title) {
      return {
        type: 'track',
        platform: 'youtube',
        tracks: [
          createYouTubeTrack({
            videoId,
            title: direct.title,
            author: direct.author,
            duration: direct.duration,
            isLive: direct.isLive,
            thumbnail: direct.thumbnail,
            startTime,
          }),
        ],
      };
    }
  }

  const data = await runYtDlpJson(['--no-playlist', '--dump-single-json', urlStr], { timeoutMs: 30000 });
  const track = normalizeYtDlpYouTubeEntry(data, startTime);
  if (!track) {
    throw new Error('Не удалось получить информацию о видео YouTube.');
  }

  return {
    type: 'track',
    platform: 'youtube',
    tracks: [track],
  };
}

export async function searchYouTube(query, limit = 5, { fastOnly = false } = {}) {
  const safeLimit = Math.min(10, Math.max(1, limit));

  // Primary: native InnerTube Search API via youtubei.googleapis.com
  try {
    const data = await innertubePost(
      'search',
      {
        context: WEB_CLIENT_CONTEXT,
        query,
        params: 'EgIQAQ%3D%3D', // Videos only
      },
      { timeoutMs: fastOnly ? 2200 : 10000 }
    );

    const tracks = [];
    const seen = new Set();

    function walk(node) {
      if (!node || typeof node !== 'object' || tracks.length >= safeLimit) return;
      if (node.videoRenderer?.videoId) {
        const v = node.videoRenderer;
        const vid = v.videoId;
        if (vid && !seen.has(vid)) {
          seen.add(vid);
          const title = readRunsText(v.title).trim();
          const author = readRunsText(v.ownerText) || readRunsText(v.shortBylineText) || 'YouTube';
          const lenStr = readRunsText(v.lengthText).trim();
          const duration = lenStr ? parseTimeToSeconds(lenStr) : null;
          const isLive = !lenStr && JSON.stringify(v.badges || []).includes('LIVE');
          const thumbs = v.thumbnail?.thumbnails || [];
          const thumbnail = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : null;
          if (title) {
            tracks.push(createYouTubeTrack({ videoId: vid, title, author, duration, isLive, thumbnail }));
          }
        }
        return;
      }
      for (const val of Object.values(node)) {
        if (Array.isArray(val)) val.forEach(walk);
        else if (val && typeof val === 'object') walk(val);
      }
    }
    walk(data);

    if (tracks.length > 0 || fastOnly) {
      return tracks;
    }
  } catch {
    if (fastOnly) return [];
    // Fall back to yt-dlp
  }

  const data = await runYtDlpJson(
    ['--flat-playlist', '--dump-single-json', `ytsearch${safeLimit}:${query}`],
    { timeoutMs: 25000 }
  );

  const entries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [];
  return entries.map((entry) => normalizeYtDlpYouTubeEntry(entry)).filter(Boolean);
}
