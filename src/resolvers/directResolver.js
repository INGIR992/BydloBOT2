import crypto from 'node:crypto';
import path from 'node:path';
import { config } from '../config.js';
import { isValidHttpUrl } from '../utils/format.js';
import { httpFetch, httpGetText } from '../utils/http.js';

const DIRECT_AUDIO_EXTS = new Set([
  '.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.aac', '.m4a', '.wma', '.alac', '.aiff', '.aif', '.amr',
]);

const DIRECT_VIDEO_EXTS = new Set([
  '.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.flv', '.ts', '.3gp', '.ogv',
]);

const PLAYLIST_EXTS = new Set(['.m3u', '.m3u8', '.pls']);

const DIRECT_MIME_PREFIXES = ['audio/', 'video/'];
const DIRECT_MIME_EXACT = new Set([
  'application/ogg',
  'application/x-ogg',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'audio/x-scpls',
]);

export function getUrlExtension(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const ext = path.extname(parsed.pathname).toLowerCase();
    return ext;
  } catch {
    return '';
  }
}

export function extractTitleFromUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const base = path.basename(parsed.pathname);
    if (base && base !== '/') {
      const decoded = decodeURIComponent(base).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_+]+/g, ' ').trim();
      if (decoded) return decoded;
    }
    return parsed.hostname;
  } catch {
    return 'Медиафайл';
  }
}

export function hasDirectMediaExtension(urlStr) {
  const ext = getUrlExtension(urlStr);
  return DIRECT_AUDIO_EXTS.has(ext) || DIRECT_VIDEO_EXTS.has(ext) || PLAYLIST_EXTS.has(ext);
}

export function isDiscordCdnMediaUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      (host === 'cdn.discordapp.com' || host === 'media.discordapp.net') &&
      parsed.pathname.includes('/attachments/')
    );
  } catch {
    return false;
  }
}

export function parseM3uPlaylist(content, baseUrl) {
  const text = String(content || '');
  // HLS live/VOD media or master manifest -> treat as a single stream handled by FFmpeg
  if (
    /#EXT-X-TARGETDURATION/i.test(text) ||
    /#EXT-X-STREAM-INF/i.test(text) ||
    /#EXT-X-MEDIA-SEQUENCE/i.test(text)
  ) {
    return { isHlsStream: true, entries: [] };
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const entries = [];
  let pendingTitle = null;
  let pendingDuration = null;

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const match = line.match(/^#EXTINF:\s*(-?\d+(?:\.\d+)?)\s*,(.*)$/);
      if (match) {
        const dur = Number.parseFloat(match[1]);
        pendingDuration = Number.isFinite(dur) && dur > 0 ? Math.round(dur) : null;
        pendingTitle = match[2].trim() || null;
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    let resolvedUrl = line;
    try {
      resolvedUrl = new URL(line, baseUrl).toString();
    } catch {
      continue;
    }

    if (isValidHttpUrl(resolvedUrl)) {
      entries.push({
        url: resolvedUrl,
        title: pendingTitle || extractTitleFromUrl(resolvedUrl),
        duration: pendingDuration,
      });
    }
    pendingTitle = null;
    pendingDuration = null;
  }

  return { isHlsStream: false, entries };
}

export function parsePlsPlaylist(content, baseUrl) {
  const lines = String(content || '').split(/\r?\n/);
  const files = new Map();
  const titles = new Map();
  const lengths = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const fileMatch = line.match(/^File(\d+)=(.+)$/i);
    if (fileMatch) {
      files.set(fileMatch[1], fileMatch[2].trim());
      continue;
    }
    const titleMatch = line.match(/^Title(\d+)=(.+)$/i);
    if (titleMatch) {
      titles.set(titleMatch[1], titleMatch[2].trim());
      continue;
    }
    const lenMatch = line.match(/^Length(\d+)=(-?\d+)$/i);
    if (lenMatch) {
      const dur = Number.parseInt(lenMatch[2], 10);
      if (dur > 0) lengths.set(lenMatch[1], dur);
    }
  }

  const entries = [];
  const indices = [...files.keys()].sort((a, b) => Number(a) - Number(b));
  for (const idx of indices) {
    let resolvedUrl = files.get(idx);
    try {
      resolvedUrl = new URL(resolvedUrl, baseUrl).toString();
    } catch {
      continue;
    }
    if (isValidHttpUrl(resolvedUrl)) {
      entries.push({
        url: resolvedUrl,
        title: titles.get(idx) || extractTitleFromUrl(resolvedUrl),
        duration: lengths.get(idx) ?? null,
      });
    }
  }

  return entries;
}

export function createDirectTrack({ url, title, author, duration = null, isLive = false, thumbnail = null, headers = {} }) {
  return {
    id: crypto.randomUUID(),
    title: title || extractTitleFromUrl(url),
    author: author || new URL(url).hostname,
    duration,
    isLive,
    url,
    streamUrl: url,
    headers,
    thumbnail,
    platform: 'direct',
    resolverType: 'direct',
  };
}

export function resolveAttachment(attachment) {
  const name = (attachment.name || 'Медиафайл').replace(/\.[a-z0-9]{2,5}$/i, '');
  return {
    type: 'track',
    platform: 'direct',
    tracks: [
      createDirectTrack({
        url: attachment.url,
        title: name,
        author: 'Вложение Discord',
        duration: Number.isFinite(attachment.duration) ? Math.round(attachment.duration) : null,
      }),
    ],
  };
}

/**
 * Probes an HTTP/HTTPS URL via HEAD (or Range GET fallback) to see if it serves
 * a direct audio/video file or playlist without needing yt-dlp.
 */
export async function probeDirectMediaUrl(url) {
  const ext = getUrlExtension(url);
  let contentType = '';
  let contentDisposition = '';
  let finalUrl = url;

  try {
    let response = await httpFetch(url, { method: 'HEAD', timeoutMs: 7000 });
    if (response.status === 405 || response.status === 403 || response.status === 501) {
      response = await httpFetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        timeoutMs: 7000,
      });
      await response.body?.cancel().catch(() => {});
    }

    if (response.ok || response.status === 206) {
      finalUrl = response.url || url;
      contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      contentDisposition = response.headers.get('content-disposition') || '';
    }
  } catch {
    // If probe fails but extension explicitly indicates direct media, still allow FFmpeg attempt
    if (!hasDirectMediaExtension(url) && !isDiscordCdnMediaUrl(url)) {
      return null;
    }
  }

  // Handle M3U / M3U8 playlists vs HLS streams
  if (
    ext === '.m3u' ||
    ext === '.m3u8' ||
    contentType === 'application/vnd.apple.mpegurl' ||
    contentType === 'application/x-mpegurl' ||
    contentType === 'audio/mpegurl' ||
    contentType === 'audio/x-mpegurl'
  ) {
    try {
      const body = await httpGetText(finalUrl, { timeoutMs: 10000 });
      const parsed = parseM3uPlaylist(body, finalUrl);
      if (!parsed.isHlsStream && parsed.entries.length > 0) {
        const sliced = parsed.entries.slice(0, config.maxPlaylistTracks);
        return {
          type: 'playlist',
          platform: 'direct',
          playlistTitle: extractTitleFromUrl(finalUrl),
          playlistUrl: finalUrl,
          tracks: sliced.map((entry) =>
            createDirectTrack({
              url: entry.url,
              title: entry.title,
              duration: entry.duration,
            })
          ),
          truncated: parsed.entries.length > sliced.length,
          totalAvailable: parsed.entries.length,
        };
      }
      return {
        type: 'track',
        platform: 'direct',
        tracks: [
          createDirectTrack({
            url: finalUrl,
            title: extractTitleFromUrl(finalUrl),
            isLive: true,
          }),
        ],
      };
    } catch {
      return {
        type: 'track',
        platform: 'direct',
        tracks: [
          createDirectTrack({
            url: finalUrl,
            title: extractTitleFromUrl(finalUrl),
            isLive: ext === '.m3u8',
          }),
        ],
      };
    }
  }

  // Handle PLS radio playlists
  if (ext === '.pls' || contentType === 'audio/x-scpls') {
    try {
      const body = await httpGetText(finalUrl, { timeoutMs: 10000 });
      const entries = parsePlsPlaylist(body, finalUrl);
      if (entries.length > 0) {
        const sliced = entries.slice(0, config.maxPlaylistTracks);
        return {
          type: sliced.length > 1 ? 'playlist' : 'track',
          platform: 'direct',
          playlistTitle: extractTitleFromUrl(finalUrl),
          playlistUrl: finalUrl,
          tracks: sliced.map((entry) =>
            createDirectTrack({
              url: entry.url,
              title: entry.title,
              duration: entry.duration,
              isLive: entry.duration === null,
            })
          ),
        };
      }
    } catch {
      // fall through
    }
  }

  const isDirectMime =
    DIRECT_MIME_PREFIXES.some((prefix) => contentType.startsWith(prefix)) ||
    DIRECT_MIME_EXACT.has(contentType);

  let dispositionFilename = '';
  const dispMatch = contentDisposition.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
  if (dispMatch) {
    try {
      dispositionFilename = decodeURIComponent(dispMatch[1].replace(/"/g, '').trim());
    } catch {
      dispositionFilename = dispMatch[1].replace(/"/g, '').trim();
    }
  }

  const dispositionHasMediaExt =
    dispositionFilename &&
    (DIRECT_AUDIO_EXTS.has(path.extname(dispositionFilename).toLowerCase()) ||
      DIRECT_VIDEO_EXTS.has(path.extname(dispositionFilename).toLowerCase()));

  if (isDirectMime || hasDirectMediaExtension(finalUrl) || isDiscordCdnMediaUrl(finalUrl) || dispositionHasMediaExt) {
    const cleanTitle = dispositionFilename
      ? dispositionFilename.replace(/\.[a-z0-9]{2,5}$/i, '')
      : extractTitleFromUrl(finalUrl);

    return {
      type: 'track',
      platform: 'direct',
      tracks: [
        createDirectTrack({
          url: finalUrl,
          title: cleanTitle,
        }),
      ],
    };
  }

  return null;
}
