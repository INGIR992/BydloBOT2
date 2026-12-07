import crypto from 'node:crypto';
import { config } from '../config.js';
import { isValidHttpUrl } from '../utils/format.js';
import { runYtDlpJson } from '../utils/ytdlp.js';
import { probeDirectMediaUrl, resolveAttachment } from './directResolver.js';
import { isYouTubeUrl, resolveYouTubeUrl, searchYouTube } from './youtubeResolver.js';
import { isSoundCloudUrl, resolveSoundCloudUrl, searchSoundCloud } from './soundcloudResolver.js';
import { isSpotifyUrl, resolveSpotifyUrl, searchSpotify } from './spotifyResolver.js';
import { isTikTokUrl, resolveTikTokUrl } from './tiktokResolver.js';

export const SEARCH_SOURCES = {
  youtube: 'youtube',
  yt: 'youtube',
  spotify: 'spotify',
  sp: 'spotify',
  soundcloud: 'soundcloud',
  sc: 'soundcloud',
};

export function normalizeSource(source) {
  const key = String(source || 'youtube').trim().toLowerCase();
  return SEARCH_SOURCES[key] || 'youtube';
}

export function detectPlatform(input) {
  const raw = String(input || '').trim();
  if (isSpotifyUrl(raw)) return 'spotify';
  if (isYouTubeUrl(raw)) return 'youtube';
  if (isSoundCloudUrl(raw)) return 'soundcloud';
  if (isTikTokUrl(raw)) return 'tiktok';
  if (isValidHttpUrl(raw)) return 'url';
  return 'search';
}

async function resolveGenericYtDlpUrl(urlStr) {
  const data = await runYtDlpJson(
    ['--flat-playlist', '--dump-single-json', '--playlist-end', String(config.maxPlaylistTracks), urlStr],
    { timeoutMs: 40000 }
  );

  if (data._type === 'playlist' || Array.isArray(data.entries)) {
    const entries = (data.entries || []).filter(Boolean);
    const tracks = entries
      .map((entry) => {
        const entryUrl = entry.webpage_url || entry.url;
        if (!entryUrl || !isValidHttpUrl(entryUrl)) return null;
        return {
          id: crypto.randomUUID(),
          title: (entry.title || 'Без названия').trim(),
          author: entry.uploader || entry.channel || entry.extractor || 'Веб-медиа',
          duration: Number.isFinite(entry.duration) ? Math.round(entry.duration) : null,
          isLive: Boolean(entry.is_live),
          url: entryUrl,
          thumbnail: entry.thumbnail || null,
          platform: 'generic',
          resolverType: 'ytdlp',
        };
      })
      .filter(Boolean);

    if (tracks.length === 0) {
      throw new Error('Не удалось извлечь треки по этой ссылке.');
    }

    return {
      type: tracks.length > 1 ? 'playlist' : 'track',
      platform: 'generic',
      playlistTitle: data.title || 'Плейлист',
      playlistUrl: data.webpage_url || urlStr,
      playlistThumbnail: tracks[0]?.thumbnail || null,
      tracks,
    };
  }

  return {
    type: 'track',
    platform: 'generic',
    tracks: [
      {
        id: crypto.randomUUID(),
        title: (data.title || 'Веб-медиа').trim(),
        author: data.uploader || data.channel || data.extractor || new URL(urlStr).hostname,
        duration: Number.isFinite(data.duration) ? Math.round(data.duration) : null,
        isLive: Boolean(data.is_live),
        url: data.webpage_url || urlStr,
        thumbnail: data.thumbnail || null,
        platform: 'generic',
        resolverType: 'ytdlp',
      },
    ],
  };
}

/**
 * Searches tracks by title on a specific platform: youtube | spotify | soundcloud.
 */
export async function searchByPlatform(query, source = 'youtube', limit = 5, { fastOnly = false } = {}) {
  const normalized = normalizeSource(source);
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    throw new Error('Укажите название трека для поиска.');
  }

  if (normalized === 'youtube') {
    const tracks = await searchYouTube(cleanQuery, limit, { fastOnly });
    return { platform: 'youtube', tracks, note: null };
  }

  if (normalized === 'soundcloud') {
    const tracks = await searchSoundCloud(cleanQuery, limit, { fastOnly });
    return { platform: 'soundcloud', tracks, note: null };
  }

  if (normalized === 'spotify') {
    const { tracks, note } = await searchSpotify(cleanQuery, limit, { fastOnly });
    return { platform: 'spotify', tracks, note };
  }

  const tracks = await searchYouTube(cleanQuery, limit, { fastOnly });
  return { platform: 'youtube', tracks, note: null };
}

/**
 * Main unified entry point for /play and !play.
 * Accepts any media URL, platform track/playlist URL, Discord attachment, or search query + platform.
 */
export async function resolveQuery(input, { source = 'youtube', attachment = null } = {}) {
  if (attachment && attachment.url) {
    return resolveAttachment(attachment);
  }

  const raw = String(input || '').trim();
  if (!raw) {
    throw new Error('Укажите ссылку на медиа/плейлист или название трека.');
  }

  const detected = detectPlatform(raw);

  if (detected === 'spotify') {
    return resolveSpotifyUrl(raw);
  }

  if (detected === 'youtube') {
    return resolveYouTubeUrl(raw);
  }

  if (detected === 'soundcloud') {
    return resolveSoundCloudUrl(raw);
  }

  if (detected === 'tiktok') {
    return resolveTikTokUrl(raw);
  }

  if (detected === 'url') {
    // 1. Check if URL is a direct audio/video file, radio stream, M3U/PLS playlist, or Discord CDN file
    const directResult = await probeDirectMediaUrl(raw);
    if (directResult) {
      return directResult;
    }

    // 2. Otherwise delegate to yt-dlp (supports 1000+ media websites: VK, Twitch, TikTok, Vimeo, Bandcamp, etc.)
    return resolveGenericYtDlpUrl(raw);
  }

  // Plain text search query on chosen platform
  const { platform, tracks, note } = await searchByPlatform(raw, source, 1);
  if (!tracks || tracks.length === 0) {
    throw new Error(`По запросу «${raw}» ничего не найдено.`);
  }

  return {
    type: 'track',
    platform,
    tracks: [tracks[0]],
    note,
  };
}
