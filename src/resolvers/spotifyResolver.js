import crypto from 'node:crypto';
import { config } from '../config.js';
import { httpFetch, httpGetJson, httpGetText, resolveRedirectUrl } from '../utils/http.js';
import { searchYouTube } from './youtubeResolver.js';

const SPOTIFY_HOSTS = new Set([
  'open.spotify.com',
  'play.spotify.com',
  'spotify.link',
  'spotify.app.link',
]);

let cachedToken = null;
let tokenExpiresAt = 0;

export function isSpotifyUrl(input) {
  const raw = String(input || '').trim();
  if (/^spotify:(track|album|playlist|artist):[a-zA-Z0-9]+$/i.test(raw)) {
    return true;
  }
  try {
    const parsed = new URL(raw);
    return SPOTIFY_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function parseSpotifyInput(input) {
  const raw = String(input || '').trim();
  const uriMatch = raw.match(/^spotify:(track|album|playlist|artist):([a-zA-Z0-9]+)$/i);
  if (uriMatch) {
    return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
  }

  try {
    const parsed = new URL(raw);
    // Strip optional locale prefix like /intl-ru/ or /intl-en/
    const cleanedPath = parsed.pathname.replace(/^\/intl-[a-z]{2}(?:-[a-z]{2})?\//i, '/');
    const match = cleanedPath.match(/^\/(?:embed\/)?(track|album|playlist|artist)\/([a-zA-Z0-9]+)/i);
    if (match) {
      return { type: match[1].toLowerCase(), id: match[2] };
    }
  } catch {
    return null;
  }
  return null;
}

export function hasSpotifyCredentials() {
  return Boolean(config.spotifyClientId && config.spotifyClientSecret);
}

async function getSpotifyAccessToken() {
  if (!hasSpotifyCredentials()) return null;
  if (cachedToken && Date.now() < tokenExpiresAt - 30_000) {
    return cachedToken;
  }

  const credentials = Buffer.from(
    `${config.spotifyClientId}:${config.spotifyClientSecret}`,
    'utf8'
  ).toString('base64');

  const response = await httpFetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    timeoutMs: 10000,
  });

  if (!response.ok) {
    throw new Error(`Ошибка авторизации Spotify API: HTTP ${response.status}`);
  }

  const data = await response.json();
  cachedToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  return cachedToken;
}

async function spotifyApiGet(endpoint) {
  const token = await getSpotifyAccessToken();
  if (!token) {
    throw new Error('Spotify API credentials not configured.');
  }
  const url = endpoint.startsWith('http') ? endpoint : `https://api.spotify.com/v1${endpoint}`;
  return httpGetJson(url, {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 15000,
  });
}

function buildMirrorTrack({ title, author, durationSec, url, thumbnail }) {
  const cleanTitle = (title || 'Без названия').trim();
  const rawAuthor = String(author || '').trim();
  const cleanAuthor = rawAuthor || 'Spotify';
  return {
    id: crypto.randomUUID(),
    title: cleanTitle,
    author: cleanAuthor,
    duration: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : null,
    isLive: false,
    url,
    thumbnail: thumbnail || null,
    platform: 'spotify',
    resolverType: 'mirror',
    searchQuery: rawAuthor ? `${rawAuthor} - ${cleanTitle}` : cleanTitle,
  };
}

function mapApiTrack(item, fallbackThumbnail = null) {
  if (!item || !item.name) return null;
  const artists = Array.isArray(item.artists)
    ? item.artists.map((a) => a.name).filter(Boolean).join(', ')
    : '';
  const thumbnail = item.album?.images?.[0]?.url || fallbackThumbnail || null;
  const url = item.external_urls?.spotify || (item.id ? `https://open.spotify.com/track/${item.id}` : 'https://open.spotify.com');

  return buildMirrorTrack({
    title: item.name,
    author: artists || 'Spotify',
    durationSec: Number.isFinite(item.duration_ms) ? item.duration_ms / 1000 : null,
    url,
    thumbnail,
  });
}

/**
 * Fallback parser that reads Spotify's public embed page (__NEXT_DATA__ JSON)
 * Works WITHOUT Spotify API keys for tracks, albums, artists, and public playlists (up to 100 tracks).
 */
export function parseSpotifyEmbedHtml(html, type, id) {
  const nextDataMatch = html.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i);
  if (!nextDataMatch) {
    throw new Error('Не удалось извлечь метаданные со страницы Spotify embed.');
  }

  const nextData = JSON.parse(nextDataMatch[1]);
  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  if (!entity) {
    throw new Error('Страница Spotify не содержит данных о треке или плейлисте.');
  }

  const coverImages = entity.visualIdentity?.image || entity.coverArt?.sources || [];
  const coverUrl = coverImages[0]?.url || null;

  if (type === 'track') {
    const artists = Array.isArray(entity.artists)
      ? entity.artists.map((a) => a.name).filter(Boolean).join(', ')
      : entity.subtitle || 'Spotify';

    return {
      type: 'track',
      platform: 'spotify',
      tracks: [
        buildMirrorTrack({
          title: entity.name || entity.title,
          author: artists,
          durationSec: Number.isFinite(entity.duration) ? entity.duration / 1000 : null,
          url: `https://open.spotify.com/track/${id}`,
          thumbnail: coverUrl,
        }),
      ],
    };
  }

  const rawList = Array.isArray(entity.trackList) ? entity.trackList : [];
  const limit = config.maxPlaylistTracks;
  const tracks = rawList
    .slice(0, limit)
    .map((t) => {
      const trackId = typeof t.uri === 'string' ? t.uri.split(':').pop() : null;
      return buildMirrorTrack({
        title: t.title || t.name,
        author: t.subtitle || entity.subtitle || 'Spotify',
        durationSec: Number.isFinite(t.duration) ? t.duration / 1000 : null,
        url: trackId ? `https://open.spotify.com/track/${trackId}` : `https://open.spotify.com/${type}/${id}`,
        thumbnail: coverUrl,
      });
    })
    .filter((t) => t.title);

  if (tracks.length === 0) {
    throw new Error('Плейлист/альбом Spotify пуст или закрыт настройками приватности.');
  }

  return {
    type: 'playlist',
    platform: 'spotify',
    playlistTitle: entity.name || entity.title || 'Плейлист Spotify',
    playlistUrl: `https://open.spotify.com/${type}/${id}`,
    playlistThumbnail: coverUrl,
    tracks,
    truncated: rawList.length > tracks.length,
    totalAvailable: rawList.length,
  };
}

async function resolveViaSpotifyEmbed(type, id) {
  const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;
  const html = await httpGetText(embedUrl, {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
    },
    timeoutMs: 15000,
  });

  try {
    return parseSpotifyEmbedHtml(html, type, id);
  } catch (embedErr) {
    // Fallback for single tracks when Spotify embed page is geo-restricted: public oEmbed endpoint
    if (type === 'track') {
      try {
        const canonicalUrl = `https://open.spotify.com/track/${id}`;
        const oembed = await httpGetJson(
          `https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`,
          { timeoutMs: 10000 }
        );
        if (oembed?.title) {
          return {
            type: 'track',
            platform: 'spotify',
            tracks: [
              buildMirrorTrack({
                title: oembed.title,
                author: '',
                durationSec: null,
                url: canonicalUrl,
                thumbnail: oembed.thumbnail_url || null,
              }),
            ],
          };
        }
      } catch {
        // fall through
      }
    }
    throw new Error(
      `${embedErr.message} (возможно, Spotify ограничен в текущем регионе — на сервере друга или через PROXY_URL это заработает).`
    );
  }
}

async function resolveViaSpotifyApi(type, id) {
  if (type === 'track') {
    const data = await spotifyApiGet(`/tracks/${id}`);
    const track = mapApiTrack(data);
    if (!track) throw new Error('Трек Spotify не найден.');
    return { type: 'track', platform: 'spotify', tracks: [track] };
  }

  if (type === 'album') {
    const album = await spotifyApiGet(`/albums/${id}`);
    const cover = album.images?.[0]?.url || null;
    const tracks = [];
    let page = album.tracks;

    while (page && tracks.length < config.maxPlaylistTracks) {
      for (const item of page.items || []) {
        if (tracks.length >= config.maxPlaylistTracks) break;
        const mapped = mapApiTrack(item, cover);
        if (mapped) tracks.push(mapped);
      }
      if (!page.next || tracks.length >= config.maxPlaylistTracks) break;
      page = await spotifyApiGet(page.next);
    }

    if (tracks.length === 0) throw new Error('Альбом Spotify пуст.');
    return {
      type: 'playlist',
      platform: 'spotify',
      playlistTitle: album.name || 'Альбом Spotify',
      playlistUrl: album.external_urls?.spotify || `https://open.spotify.com/album/${id}`,
      playlistThumbnail: cover,
      tracks,
      truncated: (album.tracks?.total || tracks.length) > tracks.length,
      totalAvailable: album.tracks?.total || tracks.length,
    };
  }

  if (type === 'playlist') {
    const playlist = await spotifyApiGet(`/playlists/${id}`);
    const cover = playlist.images?.[0]?.url || null;
    const tracks = [];
    let page = playlist.tracks;

    while (page && tracks.length < config.maxPlaylistTracks) {
      for (const entry of page.items || []) {
        if (tracks.length >= config.maxPlaylistTracks) break;
        const item = entry?.track;
        if (!item || item.is_local) continue;
        const mapped = mapApiTrack(item, cover);
        if (mapped) tracks.push(mapped);
      }
      if (!page.next || tracks.length >= config.maxPlaylistTracks) break;
      page = await spotifyApiGet(page.next);
    }

    if (tracks.length === 0) throw new Error('Плейлист Spotify пуст.');
    return {
      type: 'playlist',
      platform: 'spotify',
      playlistTitle: playlist.name || 'Плейлист Spotify',
      playlistUrl: playlist.external_urls?.spotify || `https://open.spotify.com/playlist/${id}`,
      playlistThumbnail: cover,
      tracks,
      truncated: (playlist.tracks?.total || tracks.length) > tracks.length,
      totalAvailable: playlist.tracks?.total || tracks.length,
    };
  }

  if (type === 'artist') {
    const [artist, top] = await Promise.all([
      spotifyApiGet(`/artists/${id}`),
      spotifyApiGet(`/artists/${id}/top-tracks?market=US`),
    ]);
    const cover = artist.images?.[0]?.url || null;
    const tracks = (top.tracks || [])
      .slice(0, config.maxPlaylistTracks)
      .map((item) => mapApiTrack(item, cover))
      .filter(Boolean);

    if (tracks.length === 0) throw new Error('Не найдены популярные треки исполнителя Spotify.');
    return {
      type: 'playlist',
      platform: 'spotify',
      playlistTitle: `${artist.name || 'Исполнитель'} — Популярное`,
      playlistUrl: artist.external_urls?.spotify || `https://open.spotify.com/artist/${id}`,
      playlistThumbnail: cover,
      tracks,
    };
  }

  throw new Error(`Неподдерживаемый тип ссылки Spotify: ${type}`);
}

export async function resolveSpotifyUrl(input) {
  let target = input.trim();
  try {
    const host = new URL(target).hostname.toLowerCase();
    if (host === 'spotify.link' || host === 'spotify.app.link') {
      target = await resolveRedirectUrl(target);
    }
  } catch {
    // Spotify URI or invalid URL
  }

  const parsed = parseSpotifyInput(target);
  if (!parsed) {
    throw new Error('Не удалось распознать ссылку Spotify (поддерживаются треки, альбомы, плейлисты и исполнители).');
  }

  // Prefer Official API when credentials are present (full pagination >100 tracks),
  // with automatic fallback to Embed parser (handles editorial playlists & zero-config setups).
  if (hasSpotifyCredentials()) {
    try {
      return await resolveViaSpotifyApi(parsed.type, parsed.id);
    } catch (apiErr) {
      try {
        return await resolveViaSpotifyEmbed(parsed.type, parsed.id);
      } catch {
        throw apiErr;
      }
    }
  }

  return resolveViaSpotifyEmbed(parsed.type, parsed.id);
}

/**
 * Searches Spotify catalog by title.
 * Uses Spotify Web API when configured, otherwise falls back to iTunes Music metadata
 * (matched to YouTube playback) or YouTube Music search so the command still works out of the box.
 */
export async function searchSpotify(query, limit = 5, { fastOnly = false } = {}) {
  const safeLimit = Math.min(10, Math.max(1, limit));

  if (hasSpotifyCredentials()) {
    const data = await spotifyApiGet(
      `/search?q=${encodeURIComponent(query)}&type=track&limit=${safeLimit}`
    );
    const items = data?.tracks?.items || [];
    return {
      tracks: items.map((item) => mapApiTrack(item)).filter(Boolean),
      note: null,
    };
  }

  // Zero-config fallback: query public iTunes catalog for clean music metadata and mirror audio via YouTube/SoundCloud
  try {
    const itunes = await httpGetJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=${safeLimit}`,
      { timeoutMs: fastOnly ? 2200 : 10000 }
    );
    const results = Array.isArray(itunes.results) ? itunes.results : [];
    if (results.length > 0) {
      return {
        tracks: results.map((item) =>
          buildMirrorTrack({
            title: item.trackName,
            author: item.artistName,
            durationSec: Number.isFinite(item.trackTimeMillis) ? item.trackTimeMillis / 1000 : null,
            url: item.trackViewUrl || `https://open.spotify.com/search/${encodeURIComponent(query)}`,
            thumbnail: item.artworkUrl100 ? item.artworkUrl100.replace('100x100', '300x300') : null,
          })
        ),
        note: 'Подсказка: добавьте SPOTIFY_CLIENT_ID и SPOTIFY_CLIENT_SECRET в .env для прямого поиска по каталогу Spotify.',
      };
    }
  } catch {
    if (fastOnly) return { tracks: [], note: null };
    // Fall through to YouTube search
  }

  const ytTracks = await searchYouTube(query, safeLimit, { fastOnly });
  return {
    tracks: ytTracks,
    note: 'SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET не заданы — выполнен резервный поиск на YouTube.',
  };
}
