import crypto from 'node:crypto';
import { config } from '../config.js';
import { httpFetch, httpGetJson, httpGetText, resolveRedirectUrl } from '../utils/http.js';
import { runYtDlpJson } from '../utils/ytdlp.js';

const SOUNDCLOUD_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
]);

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

let cachedClientId = null;
let clientIdExpiresAt = 0;

export function isSoundCloudUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return SOUNDCLOUD_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isSoundCloudPlaylistUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const p = parsed.pathname.toLowerCase();
    return p.includes('/sets/') || p.endsWith('/likes') || p.endsWith('/tracks') || p.endsWith('/albums');
  } catch {
    return false;
  }
}

export function canonicalizeSoundCloudUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    // Strip tracking params (si, utm_*) while keeping secret_token for private share links
    const secretToken = parsed.searchParams.get('secret_token');
    const clean = new URL(`https://soundcloud.com${parsed.pathname}`);
    if (secretToken) {
      clean.searchParams.set('secret_token', secretToken);
    }
    return clean.toString();
  } catch {
    return urlStr;
  }
}

/**
 * Extracts a working public SoundCloud v2 client_id from m.soundcloud.com __NEXT_DATA__
 * (single fast HTTP request; works even when desktop soundcloud.com is DPI-blocked).
 */
export async function getSoundCloudClientId({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedClientId && Date.now() < clientIdExpiresAt) {
    return cachedClientId;
  }

  // Primary: m.soundcloud.com exposes runtimeConfig.clientId directly in __NEXT_DATA__
  try {
    const html = await httpGetText('https://m.soundcloud.com/', {
      headers: { 'User-Agent': MOBILE_USER_AGENT, Accept: 'text/html' },
      timeoutMs: 10000,
    });

    const nextMatch = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (nextMatch?.[1]) {
      try {
        const nextData = JSON.parse(nextMatch[1]);
        const runtimeClientId = nextData?.runtimeConfig?.clientId;
        if (typeof runtimeClientId === 'string' && runtimeClientId.length >= 16) {
          cachedClientId = runtimeClientId;
          clientIdExpiresAt = Date.now() + 6 * 60 * 60 * 1000;
          return cachedClientId;
        }
      } catch {
        // fall through to regex
      }
    }

    const inlineMatch = html.match(/client[_I]d["']?\s*[:=]\s*["']([a-zA-Z0-9]{20,40})["']/);
    if (inlineMatch?.[1]) {
      cachedClientId = inlineMatch[1];
      clientIdExpiresAt = Date.now() + 6 * 60 * 60 * 1000;
      return cachedClientId;
    }
  } catch {
    // Fall through to desktop soundcloud.com bundle scraping
  }

  // Fallback: desktop soundcloud.com JS bundles
  try {
    const html = await httpGetText('https://soundcloud.com/', {
      headers: { Accept: 'text/html' },
      timeoutMs: 8000,
    });
    const scriptUrls = [...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/[^"]+\.js[^"]*)"/gi)].map(
      (m) => m[1]
    );
    for (const scriptUrl of [...scriptUrls].reverse()) {
      try {
        const js = await httpGetText(scriptUrl, { timeoutMs: 8000 });
        const match = js.match(/client_id\s*:\s*["']([a-zA-Z0-9]{20,40})["']/);
        if (match?.[1]) {
          cachedClientId = match[1];
          clientIdExpiresAt = Date.now() + 6 * 60 * 60 * 1000;
          return cachedClientId;
        }
      } catch {
        // try next bundle
      }
    }
  } catch (err) {
    throw new Error(`Не удалось получить SoundCloud client_id: ${err.message}`);
  }

  throw new Error('Не удалось получить SoundCloud client_id.');
}

async function scApiGet(endpoint, { retryAuth = true, timeoutMs = 15000 } = {}) {
  const clientId = await getSoundCloudClientId();
  const sep = endpoint.includes('?') ? '&' : '?';
  const url = `${endpoint.startsWith('http') ? endpoint : `https://api-v2.soundcloud.com${endpoint}`}${sep}client_id=${encodeURIComponent(clientId)}`;

  try {
    return await httpGetJson(url, {
      headers: {
        'User-Agent': MOBILE_USER_AGENT,
        Origin: 'https://m.soundcloud.com',
        Referer: 'https://m.soundcloud.com/',
      },
      timeoutMs,
    });
  } catch (err) {
    if (retryAuth && (err.status === 401 || err.status === 403)) {
      await getSoundCloudClientId({ forceRefresh: true });
      return scApiGet(endpoint, { retryAuth: false, timeoutMs });
    }
    throw err;
  }
}

function normalizeScApiTrack(item) {
  if (!item || !item.id || !item.title) return null;
  const artwork = item.artwork_url || item.user?.avatar_url || null;
  const highResThumb = artwork ? artwork.replace('-large.', '-t500x500.') : null;
  const durationMs = item.full_duration || item.duration || 0;

  return {
    id: crypto.randomUUID(),
    title: String(item.title).trim(),
    author: item.publisher_metadata?.artist || item.user?.username || 'SoundCloud',
    duration: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : null,
    isLive: false,
    url: item.permalink_url || `https://soundcloud.com/tracks/${item.id}`,
    thumbnail: highResThumb,
    platform: 'soundcloud',
    resolverType: 'soundcloud',
    soundcloudTrackId: String(item.id),
    soundcloudTrackAuth: item.track_authorization || null,
    soundcloudTranscodings: Array.isArray(item.media?.transcodings) ? item.media.transcodings : null,
  };
}

function pickBestTranscoding(transcodings = []) {
  if (!Array.isArray(transcodings) || transcodings.length === 0) return null;

  // Prefer full streams over 30s snipped previews when available
  const full = transcodings.filter((t) => !t.snipped && t.url);
  const pool = full.length > 0 ? full : transcodings.filter((t) => t.url);
  if (pool.length === 0) return null;

  return (
    pool.find((t) => t.format?.protocol === 'progressive' && String(t.format?.mime_type || '').includes('mpeg')) ||
    pool.find((t) => t.format?.protocol === 'progressive') ||
    pool.find((t) => t.format?.protocol === 'hls' && String(t.format?.mime_type || '').includes('ogg')) ||
    pool.find((t) => t.format?.protocol === 'hls') ||
    pool[0]
  );
}

/**
 * Resolves a fresh playable audio stream URL (MP3 progressive or HLS .m3u8) directly via SoundCloud v2 API.
 */
export async function getSoundCloudStreamUrl(track) {
  let transcodings = track.soundcloudTranscodings;
  let trackAuth = track.soundcloudTrackAuth;

  // Refresh track info from api-v2 if transcodings aren't cached or to get fresh track_authorization
  if (track.soundcloudTrackId) {
    try {
      const fresh = await scApiGet(`/tracks/${encodeURIComponent(track.soundcloudTrackId)}`);
      if (Array.isArray(fresh?.media?.transcodings) && fresh.media.transcodings.length > 0) {
        transcodings = fresh.media.transcodings;
      }
      if (fresh?.track_authorization) {
        trackAuth = fresh.track_authorization;
      }
    } catch {
      // Fall back to cached transcodings if available
    }
  }

  const chosen = pickBestTranscoding(transcodings);
  if (!chosen?.url) {
    throw new Error('Для этого трека SoundCloud нет доступного аудиопотока (возможно, он ограничен по региону или Go+).');
  }

  const clientId = await getSoundCloudClientId();
  const params = new URLSearchParams({ client_id: clientId });
  if (trackAuth) {
    params.set('track_authorization', trackAuth);
  }
  const sep = chosen.url.includes('?') ? '&' : '?';
  const data = await httpGetJson(`${chosen.url}${sep}${params.toString()}`, {
    headers: { 'User-Agent': MOBILE_USER_AGENT },
    timeoutMs: 12000,
  });

  if (!data?.url) {
    throw new Error('SoundCloud API не вернул ссылку на аудиопоток.');
  }

  return {
    streamUrl: data.url,
    headers: { 'User-Agent': MOBILE_USER_AGENT },
    protocol: chosen.format?.protocol || 'unknown',
  };
}

async function hydrateScPlaylistTracks(rawTracks) {
  const limited = rawTracks.slice(0, config.maxPlaylistTracks);
  const hydratedById = new Map();
  const missingIds = [];

  for (const item of limited) {
    if (!item?.id) continue;
    if (item.title && item.media?.transcodings) {
      hydratedById.set(String(item.id), item);
    } else {
      missingIds.push(String(item.id));
    }
  }

  // SoundCloud /tracks endpoint supports up to 50 IDs per request
  for (let i = 0; i < missingIds.length; i += 50) {
    const chunk = missingIds.slice(i, i + 50);
    const fetched = await scApiGet(`/tracks?ids=${chunk.join(',')}`);
    if (Array.isArray(fetched)) {
      for (const t of fetched) {
        if (t?.id) hydratedById.set(String(t.id), t);
      }
    }
  }

  const ordered = [];
  for (const item of limited) {
    const full = hydratedById.get(String(item?.id));
    const normalized = normalizeScApiTrack(full);
    if (normalized) ordered.push(normalized);
  }
  return ordered;
}

async function resolveSoundCloudViaApi(urlStr) {
  const canonical = canonicalizeSoundCloudUrl(urlStr);
  const data = await scApiGet(`/resolve?url=${encodeURIComponent(canonical)}`);

  if (data?.kind === 'track') {
    const track = normalizeScApiTrack(data);
    if (!track) throw new Error('Трек SoundCloud недоступен.');
    return {
      type: 'track',
      platform: 'soundcloud',
      tracks: [track],
    };
  }

  if (data?.kind === 'playlist' && Array.isArray(data.tracks)) {
    const tracks = await hydrateScPlaylistTracks(data.tracks);
    if (tracks.length === 0) {
      throw new Error('Плейлист SoundCloud пуст или закрыт настройками приватности.');
    }
    const cover = data.artwork_url || tracks[0]?.thumbnail || null;
    return {
      type: 'playlist',
      platform: 'soundcloud',
      playlistTitle: data.title || 'Плейлист SoundCloud',
      playlistUrl: data.permalink_url || canonical,
      playlistThumbnail: cover ? cover.replace('-large.', '-t500x500.') : null,
      tracks,
      truncated: data.tracks.length > tracks.length,
      totalAvailable: data.tracks.length,
    };
  }

  if (data?.kind === 'user' && data.id) {
    const pathLower = new URL(canonical).pathname.toLowerCase();
    const endpoint = pathLower.endsWith('/likes')
      ? `/users/${data.id}/likes?limit=${Math.min(50, config.maxPlaylistTracks)}`
      : `/users/${data.id}/tracks?limit=${Math.min(50, config.maxPlaylistTracks)}`;
    const list = await scApiGet(endpoint);
    const items = (list?.collection || []).map((x) => x.track || x).filter(Boolean);
    const tracks = items.map((item) => normalizeScApiTrack(item)).filter(Boolean);
    if (tracks.length === 0) {
      throw new Error('У этого профиля SoundCloud не найдено доступных треков.');
    }
    return {
      type: 'playlist',
      platform: 'soundcloud',
      playlistTitle: `${data.username || 'SoundCloud'} — Треки`,
      playlistUrl: data.permalink_url || canonical,
      playlistThumbnail: tracks[0]?.thumbnail || null,
      tracks,
    };
  }

  throw new Error('Неподдерживаемый тип ссылки SoundCloud.');
}

function normalizeYtDlpSoundCloudEntry(entry) {
  const url = entry.webpage_url || entry.url;
  if (!url || !/^https?:\/\//i.test(url)) return null;

  const title = (entry.title || '').trim();
  if (!title) return null;

  const thumbnail =
    entry.thumbnail ||
    (Array.isArray(entry.thumbnails) && entry.thumbnails.length > 0
      ? entry.thumbnails[entry.thumbnails.length - 1]?.url
      : null);

  return {
    id: crypto.randomUUID(),
    title,
    author: entry.uploader || entry.artist || 'SoundCloud',
    duration: Number.isFinite(entry.duration) ? Math.round(entry.duration) : null,
    isLive: false,
    url,
    thumbnail,
    platform: 'soundcloud',
    resolverType: 'ytdlp',
  };
}

export async function resolveSoundCloudUrl(urlStr) {
  let finalUrl = urlStr;
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    if (host === 'on.soundcloud.com') {
      // Follow redirect without downloading full soundcloud.com HTML
      const res = await httpFetch(urlStr, {
        method: 'GET',
        redirect: 'manual',
        timeoutMs: 8000,
      });
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      finalUrl = loc ? new URL(loc, urlStr).toString() : await resolveRedirectUrl(urlStr);
    }
  } catch {
    // Keep original URL if redirect fails
  }

  // Primary: Native SoundCloud v2 API (fast, works even when soundcloud.com webpage is blocked)
  try {
    return await resolveSoundCloudViaApi(finalUrl);
  } catch (apiErr) {
    // Secondary fallback: yt-dlp (e.g. if SoundCloud changes client_id extraction)
    try {
      const expectPlaylist = isSoundCloudPlaylistUrl(finalUrl);
      const args = expectPlaylist
        ? ['--flat-playlist', '--dump-single-json', '--playlist-end', String(config.maxPlaylistTracks), finalUrl]
        : ['--dump-single-json', '--playlist-end', String(config.maxPlaylistTracks), finalUrl];

      const data = await runYtDlpJson(args, { timeoutMs: 35000 });

      if (data._type === 'playlist' || Array.isArray(data.entries)) {
        const tracks = (data.entries || [])
          .filter(Boolean)
          .map((entry) => normalizeYtDlpSoundCloudEntry(entry))
          .filter(Boolean);
        if (tracks.length === 0) throw new Error('Плейлист SoundCloud пуст или недоступен.');
        return {
          type: 'playlist',
          platform: 'soundcloud',
          playlistTitle: data.title || 'Плейлист SoundCloud',
          playlistUrl: data.webpage_url || finalUrl,
          playlistThumbnail: tracks[0]?.thumbnail || null,
          tracks,
          truncated: Number.isFinite(data.playlist_count) && data.playlist_count > tracks.length,
          totalAvailable: Number.isFinite(data.playlist_count) ? data.playlist_count : tracks.length,
        };
      }

      const track = normalizeYtDlpSoundCloudEntry(data);
      if (!track) throw new Error('Не удалось загрузить трек SoundCloud.');
      return { type: 'track', platform: 'soundcloud', tracks: [track] };
    } catch {
      throw apiErr;
    }
  }
}

export async function searchSoundCloud(query, limit = 5, { fastOnly = false } = {}) {
  const safeLimit = Math.min(10, Math.max(1, limit));

  // Primary: Native SoundCloud v2 API search (instant, works without soundcloud.com webpage)
  try {
    const data = await scApiGet(
      `/search/tracks?q=${encodeURIComponent(query)}&limit=${safeLimit}`,
      { timeoutMs: fastOnly ? 2200 : 15000 }
    );
    const collection = Array.isArray(data?.collection) ? data.collection : [];
    const tracks = collection.map((item) => normalizeScApiTrack(item)).filter(Boolean);
    if (tracks.length > 0 || fastOnly) {
      return tracks;
    }
  } catch {
    if (fastOnly) return [];
    // Fall back to yt-dlp
  }

  const data = await runYtDlpJson(
    ['--flat-playlist', '--dump-single-json', `scsearch${safeLimit}:${query}`],
    { timeoutMs: 25000 }
  );
  const entries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [];
  return entries.map((entry) => normalizeYtDlpSoundCloudEntry(entry)).filter(Boolean);
}
