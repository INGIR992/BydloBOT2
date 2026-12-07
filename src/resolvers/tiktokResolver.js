import crypto from 'node:crypto';
import { config } from '../config.js';
import { httpFetch, httpGetJson, httpGetText } from '../utils/http.js';
import { runYtDlpJson } from '../utils/ytdlp.js';

const TIKTOK_HOST_REGEX = /^(?:www\.|m\.|vm\.|vt\.|a\.|d\.)?(?:tiktok|tnktok|vxtiktok|tfxktok)\.com$/i;

const DISCORDBOT_UA = 'Discordbot/2.0 (+https://discordapp.com)';

export function isTikTokUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return TIKTOK_HOST_REGEX.test(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isTikTokShortUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return host.startsWith('vm.') || host.startsWith('vt.') || parsed.pathname.startsWith('/t/');
  } catch {
    return false;
  }
}

export function extractTikTokVideoId(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const m =
      parsed.pathname.match(/\/(?:video|photo)\/(\d{10,25})/) ||
      parsed.pathname.match(/\/v\/(\d{10,25})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function parseFxTikTokHtml(html, originalUrl) {
  const getMeta = (prop) => {
    const regex = new RegExp(
      `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`,
      'i'
    );
    const match = html.match(regex);
    const val = match?.[1] ?? match?.[2] ?? '';
    return val ? decodeHtmlEntities(val).trim() : null;
  };

  const streamUrl =
    getMeta('og:video:secure_url') ||
    getMeta('og:video') ||
    getMeta('twitter:player:stream') ||
    getMeta('twitter:player');

  if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
    return null;
  }

  const ogUrl = getMeta('og:url') || originalUrl;
  const ogTitle = getMeta('og:title') || getMeta('twitter:title') || 'TikTok';
  const ogDesc = getMeta('og:description') || getMeta('twitter:description') || '';
  const ogImage = getMeta('og:image') || getMeta('twitter:image') || null;
  const creator = getMeta('twitter:creator') || getMeta('twitter:site') || '';

  return {
    streamUrl,
    canonicalUrl: ogUrl,
    title: ogDesc || ogTitle,
    author: creator || ogTitle || 'TikTok',
    thumbnail: ogImage,
  };
}

async function expandShortTikTokUrl(urlStr) {
  try {
    const res = await httpFetch(urlStr, {
      method: 'GET',
      redirect: 'follow',
      timeoutMs: 8000,
    });
    const finalUrl = res.url || urlStr;
    await res.body?.cancel().catch(() => {});
    return finalUrl;
  } catch {
    return urlStr;
  }
}

function buildFxTikTokUrl(urlStr) {
  const parsed = new URL(urlStr);
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith('vm.')) {
    return `https://vm.tnktok.com${parsed.pathname}${parsed.search}`;
  }
  if (host.startsWith('vt.')) {
    return `https://vt.tnktok.com${parsed.pathname}${parsed.search}`;
  }
  return `https://a.tnktok.com${parsed.pathname}`;
}

async function fetchTikTokOEmbed(canonicalUrl) {
  try {
    const data = await httpGetJson(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(canonicalUrl)}`,
      { timeoutMs: 6000 }
    );
    return {
      title: data?.title ? String(data.title).trim() : null,
      author: data?.author_name ? String(data.author_name).trim() : null,
      thumbnail: data?.thumbnail_url || null,
    };
  } catch {
    return null;
  }
}

async function resolveViaFxTikTok(targetUrl) {
  const fxUrl = buildFxTikTokUrl(targetUrl);
  const html = await httpGetText(fxUrl, {
    headers: {
      'User-Agent': DISCORDBOT_UA,
      Accept: 'text/html,application/xhtml+xml',
    },
    timeoutMs: 12000,
  });

  const parsed = parseFxTikTokHtml(html, targetUrl);
  if (!parsed) {
    return null;
  }

  // Enrich caption, author name, and thumbnail via official TikTok oEmbed when available
  const oembed = await fetchTikTokOEmbed(parsed.canonicalUrl);
  const title = (oembed?.title || parsed.title || 'Видео TikTok').replace(/\s+/g, ' ').trim();
  const author = (oembed?.author || parsed.author || 'TikTok').trim();
  const thumbnail = oembed?.thumbnail || parsed.thumbnail || null;

  return {
    type: 'track',
    platform: 'tiktok',
    tracks: [
      {
        id: crypto.randomUUID(),
        title,
        author,
        duration: null,
        isLive: false,
        url: parsed.canonicalUrl,
        streamUrl: parsed.streamUrl,
        headers: { 'User-Agent': DISCORDBOT_UA },
        thumbnail,
        platform: 'tiktok',
        resolverType: 'tiktok',
      },
    ],
  };
}

export async function resolveTikTokUrl(urlStr) {
  let targetUrl = urlStr.trim();

  if (isTikTokShortUrl(targetUrl)) {
    targetUrl = await expandShortTikTokUrl(targetUrl);
  }

  // Normalize mirror domains (tnktok/vxtiktok) back to canonical tiktok.com URL for display/oEmbed
  const canonicalForYtDlp = targetUrl.replace(
    /^https?:\/\/(?:a\.|d\.|www\.)?(?:tnktok|vxtiktok|tfxktok)\.com/i,
    'https://www.tiktok.com'
  );

  // Playlists / collections on TikTok -> delegate to yt-dlp flat-playlist
  const pathnameLower = new URL(canonicalForYtDlp).pathname.toLowerCase();
  if (pathnameLower.includes('/playlist/') || pathnameLower.includes('/collection/')) {
    const data = await runYtDlpJson(
      ['--flat-playlist', '--dump-single-json', '--playlist-end', String(config.maxPlaylistTracks), canonicalForYtDlp],
      { timeoutMs: 35000 }
    );
    const entries = (data.entries || []).filter(Boolean);
    const tracks = entries
      .map((entry) => {
        const entryUrl = entry.webpage_url || entry.url;
        if (!entryUrl) return null;
        return {
          id: crypto.randomUUID(),
          title: (entry.title || 'Видео TikTok').trim(),
          author: entry.uploader || entry.creator || 'TikTok',
          duration: Number.isFinite(entry.duration) ? Math.round(entry.duration) : null,
          isLive: false,
          url: entryUrl,
          thumbnail: entry.thumbnail || null,
          platform: 'tiktok',
          resolverType: 'tiktok',
        };
      })
      .filter(Boolean);

    if (tracks.length > 0) {
      return {
        type: 'playlist',
        platform: 'tiktok',
        playlistTitle: data.title || 'Плейлист TikTok',
        playlistUrl: canonicalForYtDlp,
        playlistThumbnail: tracks[0]?.thumbnail || null,
        tracks,
      };
    }
  }

  // Primary: fxTikTok + oEmbed (fast, works on Russian IPs and supports /photo/ slideshows)
  try {
    const fxResult = await resolveViaFxTikTok(targetUrl);
    if (fxResult) return fxResult;
  } catch {
    // Fall through to yt-dlp
  }

  // Fallback: yt-dlp (works cleanly on foreign VPS, streams via yt-dlp pipe to preserve cookies)
  const data = await runYtDlpJson(['--no-playlist', '--dump-single-json', canonicalForYtDlp], {
    timeoutMs: 30000,
  });

  if (!data || (!data.title && !data.url)) {
    throw new Error('Не удалось загрузить видео из TikTok.');
  }

  return {
    type: 'track',
    platform: 'tiktok',
    tracks: [
      {
        id: crypto.randomUUID(),
        title: (data.title || data.description || 'Видео TikTok').trim(),
        author: data.uploader || data.creator || 'TikTok',
        duration: Number.isFinite(data.duration) ? Math.round(data.duration) : null,
        isLive: false,
        url: data.webpage_url || canonicalForYtDlp,
        thumbnail: data.thumbnail || null,
        platform: 'tiktok',
        resolverType: 'tiktok',
      },
    ],
  };
}

/**
 * Resolves a fresh stream URL for a TikTok track (used lazily for playlist items).
 */
export async function getTikTokStreamInfo(track) {
  if (track.streamUrl) {
    return {
      streamUrl: track.streamUrl,
      headers: track.headers || { 'User-Agent': DISCORDBOT_UA },
    };
  }
  const resolved = await resolveViaFxTikTok(track.url);
  const first = resolved?.tracks?.[0];
  if (first?.streamUrl) {
    return {
      streamUrl: first.streamUrl,
      headers: first.headers || { 'User-Agent': DISCORDBOT_UA },
    };
  }
  return null;
}
