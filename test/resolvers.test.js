import test from 'node:test';
import assert from 'node:assert/strict';

import { detectPlatform, normalizeSource } from '../src/resolvers/index.js';
import {
  extractTitleFromUrl,
  hasDirectMediaExtension,
  isDiscordCdnMediaUrl,
  parseM3uPlaylist,
  parsePlsPlaylist,
} from '../src/resolvers/directResolver.js';
import {
  extractYouTubeVideoId,
  isYouTubePlaylistUrl,
  isYouTubeUrl,
  parseYouTubeTimestamp,
} from '../src/resolvers/youtubeResolver.js';
import {
  canonicalizeSoundCloudUrl,
  isSoundCloudPlaylistUrl,
  isSoundCloudUrl,
} from '../src/resolvers/soundcloudResolver.js';
import {
  isSpotifyUrl,
  parseSpotifyEmbedHtml,
  parseSpotifyInput,
} from '../src/resolvers/spotifyResolver.js';
import {
  extractTikTokVideoId,
  isTikTokShortUrl,
  isTikTokUrl,
  parseFxTikTokHtml,
} from '../src/resolvers/tiktokResolver.js';
import { formatDuration, parseTimeToSeconds } from '../src/utils/format.js';
import { formatFfmpegHeaders } from '../src/audio/streamFactory.js';
import { GuildPlayer } from '../src/audio/GuildPlayer.js';
import { config } from '../src/config.js';
import { getSlashCommandsJson } from '../src/bot/commands.js';
import { formatAutocompleteChoices } from '../src/bot/interactionHandler.js';

test('Platform detection routes all supported URLs and plain search queries correctly', () => {
  assert.equal(detectPlatform('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(detectPlatform('https://music.youtube.com/playlist?list=PL12345'), 'youtube');
  assert.equal(detectPlatform('https://youtu.be/dQw4w9WgXcQ?t=42'), 'youtube');

  assert.equal(detectPlatform('https://soundcloud.com/artist/sets/my-playlist'), 'soundcloud');
  assert.equal(detectPlatform('https://on.soundcloud.com/abc123'), 'soundcloud');

  assert.equal(detectPlatform('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'), 'spotify');
  assert.equal(detectPlatform('https://open.spotify.com/intl-ru/track/4cOdK2wGLETKBW3PvgPWqT'), 'spotify');
  assert.equal(detectPlatform('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M'), 'spotify');

  assert.equal(detectPlatform('https://www.tiktok.com/@tiktok/video/7106594312292453675'), 'tiktok');
  assert.equal(detectPlatform('https://vm.tiktok.com/ZM8abcdef/'), 'tiktok');
  assert.equal(detectPlatform('https://vt.tiktok.com/ZS8abcdef/'), 'tiktok');
  assert.equal(detectPlatform('https://www.tiktok.com/@user/photo/7106594312292453675'), 'tiktok');

  assert.equal(detectPlatform('https://example.com/audio/song.mp3'), 'url');
  assert.equal(detectPlatform('Daft Punk Around The World'), 'search');
});

test('Source aliases normalize cleanly', () => {
  assert.equal(normalizeSource('sp'), 'spotify');
  assert.equal(normalizeSource('sc'), 'soundcloud');
  assert.equal(normalizeSource('yt'), 'youtube');
  assert.equal(normalizeSource('unknown'), 'youtube');
});

test('YouTube URL, playlist detection, and timestamp parsing', () => {
  assert.equal(isYouTubeUrl('https://music.youtube.com/watch?v=abc'), true);
  assert.equal(isYouTubePlaylistUrl('https://www.youtube.com/playlist?list=PLxyz123'), true);
  assert.equal(isYouTubePlaylistUrl('https://www.youtube.com/watch?v=abc&list=PLxyz123'), true);
  assert.equal(isYouTubePlaylistUrl('https://www.youtube.com/watch?v=abc'), false);

  assert.equal(parseYouTubeTimestamp('90'), 90);
  assert.equal(parseYouTubeTimestamp('1m30s'), 90);
  assert.equal(parseYouTubeTimestamp('1h2m3s'), 3723);
  assert.equal(parseYouTubeTimestamp(''), 0);

  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=g5Lbg5qhEh8'), 'g5Lbg5qhEh8');
  assert.equal(extractYouTubeVideoId('https://youtu.be/g5Lbg5qhEh8?t=30'), 'g5Lbg5qhEh8');
  assert.equal(extractYouTubeVideoId('https://youtube.com/shorts/g5Lbg5qhEh8'), 'g5Lbg5qhEh8');
});

test('SoundCloud URL and playlist detection', () => {
  assert.equal(isSoundCloudUrl('https://soundcloud.com/foo/bar'), true);
  assert.equal(isSoundCloudPlaylistUrl('https://soundcloud.com/foo/sets/chill-mix'), true);
  assert.equal(isSoundCloudPlaylistUrl('https://soundcloud.com/foo/bar'), false);
  assert.equal(
    canonicalizeSoundCloudUrl('https://m.soundcloud.com/dima/sets/mix?si=123&utm_source=clipboard'),
    'https://soundcloud.com/dima/sets/mix'
  );
  assert.equal(
    canonicalizeSoundCloudUrl('https://soundcloud.com/dima/sets/private?secret_token=s-abc&si=123'),
    'https://soundcloud.com/dima/sets/private?secret_token=s-abc'
  );
});

test('Spotify URL parsing and Embed __NEXT_DATA__ HTML parsing', () => {
  assert.equal(isSpotifyUrl('https://open.spotify.com/intl-ru/playlist/abc123?si=999'), true);
  assert.deepEqual(
    parseSpotifyInput('https://open.spotify.com/intl-ru/playlist/abc123?si=999'),
    { type: 'playlist', id: 'abc123' }
  );
  assert.deepEqual(parseSpotifyInput('spotify:track:4cOdK2wGLETKBW3PvgPWqT'), {
    type: 'track',
    id: '4cOdK2wGLETKBW3PvgPWqT',
  });

  const mockEmbedHtml = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              name: 'My Test Playlist',
              visualIdentity: { image: [{ url: 'https://i.scdn.co/image/cover1' }] },
              trackList: [
                {
                  title: 'Track One',
                  subtitle: 'Artist A',
                  duration: 215000,
                  uri: 'spotify:track:111AAA',
                },
                {
                  title: 'Track Two',
                  subtitle: 'Artist B',
                  duration: 180000,
                  uri: 'spotify:track:222BBB',
                },
              ],
            },
          },
        },
      },
    },
  })}</script></body></html>`;

  const parsed = parseSpotifyEmbedHtml(mockEmbedHtml, 'playlist', 'pl123');
  assert.equal(parsed.type, 'playlist');
  assert.equal(parsed.playlistTitle, 'My Test Playlist');
  assert.equal(parsed.tracks.length, 2);
  assert.equal(parsed.tracks[0].title, 'Track One');
  assert.equal(parsed.tracks[0].author, 'Artist A');
  assert.equal(parsed.tracks[0].duration, 215);
  assert.equal(parsed.tracks[0].url, 'https://open.spotify.com/track/111AAA');
  assert.equal(parsed.tracks[0].resolverType, 'mirror');
});

test('TikTok URL parsing and fxTikTok HTML meta extraction', () => {
  assert.equal(isTikTokUrl('https://www.tiktok.com/@tiktok/video/7106594312292453675'), true);
  assert.equal(isTikTokUrl('https://vm.tiktok.com/ZM12345/'), true);
  assert.equal(isTikTokShortUrl('https://vm.tiktok.com/ZM12345/'), true);
  assert.equal(isTikTokShortUrl('https://www.tiktok.com/t/ZT12345/'), true);
  assert.equal(isTikTokShortUrl('https://www.tiktok.com/@user/video/7106594312292453675'), false);
  assert.equal(extractTikTokVideoId('https://www.tiktok.com/@user/photo/7106594312292453675'), '7106594312292453675');

  const html = `<html><head>
    <meta property="og:title" content="TikTok (@cooluser)"/>
    <meta property="og:description" content="Funny &amp; cool sound"/>
    <meta property="og:url" content="https://www.tiktok.com/@cooluser/video/7106594312292453675"/>
    <meta property="og:video" content="https://a.tnktok.com/generate/video/7106594312292453675.mp4"/>
    <meta property="twitter:creator" content="@cooluser"/>
  </head></html>`;

  const parsed = parseFxTikTokHtml(html, 'https://vm.tiktok.com/abc');
  assert.equal(parsed.streamUrl, 'https://a.tnktok.com/generate/video/7106594312292453675.mp4');
  assert.equal(parsed.title, 'Funny & cool sound');
  assert.equal(parsed.author, '@cooluser');
  assert.equal(parsed.canonicalUrl, 'https://www.tiktok.com/@cooluser/video/7106594312292453675');
});

test('Direct media extensions, Discord CDN links, M3U/HLS and PLS playlists', () => {
  assert.equal(hasDirectMediaExtension('https://cdn.example.com/music/song.flac?token=abc'), true);
  assert.equal(hasDirectMediaExtension('https://cdn.example.com/video/clip.mp4'), true);
  assert.equal(hasDirectMediaExtension('https://example.com/page.html'), false);
  assert.equal(isDiscordCdnMediaUrl('https://cdn.discordapp.com/attachments/1/2/voice.ogg?ex=1'), true);
  assert.equal(extractTitleFromUrl('https://example.com/My_Cool%20Track.mp3'), 'My Cool Track');

  const hls = parseM3uPlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:10\nseg1.ts\n', 'https://example.com/live.m3u8');
  assert.equal(hls.isHlsStream, true);

  const staticM3u = parseM3uPlaylist(
    '#EXTM3U\n#EXTINF:123,Artist - First Song\nhttps://example.com/1.mp3\n#EXTINF:200,Second Song\n/tracks/2.ogg\n',
    'https://example.com/list.m3u'
  );
  assert.equal(staticM3u.isHlsStream, false);
  assert.equal(staticM3u.entries.length, 2);
  assert.equal(staticM3u.entries[0].title, 'Artist - First Song');
  assert.equal(staticM3u.entries[0].duration, 123);
  assert.equal(staticM3u.entries[1].url, 'https://example.com/tracks/2.ogg');

  const pls = parsePlsPlaylist(
    '[playlist]\nFile1=https://radio.example.com/stream\nTitle1=Chill Radio\nLength1=-1\n',
    'https://radio.example.com/listen.pls'
  );
  assert.equal(pls.length, 1);
  assert.equal(pls[0].title, 'Chill Radio');
  assert.equal(pls[0].duration, null);
});

test('Format helpers, FFmpeg headers sanitization, and slash command definitions', () => {
  assert.equal(formatDuration(0), '—');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatDuration(100, true), '🔴 ЭФИР');

  assert.equal(parseTimeToSeconds('90'), 90);
  assert.equal(parseTimeToSeconds('1:30'), 90);
  assert.equal(parseTimeToSeconds('1:02:03'), 3723);
  assert.equal(parseTimeToSeconds('1:75'), null);
  assert.equal(parseTimeToSeconds('invalid'), null);

  const headerStr = formatFfmpegHeaders({
    'User-Agent': 'Bot\r\nInjected: bad',
    Referer: 'https://example.com',
  });
  assert.equal(headerStr, 'User-Agent: BotInjected: bad\r\nReferer: https://example.com\r\n');

  const commands = getSlashCommandsJson();
  assert.ok(commands.length >= 14);
  const names = new Set(commands.map((c) => c.name));
  for (const required of ['play', 'search', 'pause', 'skip', 'stop', 'queue', 'nowplaying', 'volume', 'loop', 'shuffle', 'seek', 'remove', 'clear', 'help']) {
    assert.ok(names.has(required), `Missing slash command: ${required}`);
  }

  // Verify /play stays in English while other commands & all options have clean Russian localizations
  const ruCmdNames = new Set();
  for (const cmd of commands) {
    if (cmd.name === 'play') {
      assert.equal(cmd.name_localizations?.ru, undefined, '/play should stay in English');
    } else {
      const ruName = cmd.name_localizations?.ru;
      assert.ok(ruName && /^[а-яё0-9_-]{1,32}$/.test(ruName), `Invalid ru localization for /${cmd.name}: ${ruName}`);
      assert.ok(!ruCmdNames.has(ruName), `Duplicate ru command name: ${ruName}`);
      ruCmdNames.add(ruName);
    }
    for (const opt of cmd.options || []) {
      const ruOpt = opt.name_localizations?.ru;
      assert.ok(ruOpt && /^[а-яё0-9_-]{1,32}$/.test(ruOpt), `Invalid ru option localization for ${cmd.name}.${opt.name}: ${ruOpt}`);
    }
  }

  // Verify live autocomplete is enabled on /play and /search query options
  const playCmd = commands.find((c) => c.name === 'play');
  const searchCmd = commands.find((c) => c.name === 'search');
  assert.equal(playCmd.options.find((o) => o.name === 'query')?.autocomplete, true);
  assert.equal(searchCmd.options.find((o) => o.name === 'query')?.autocomplete, true);

  // Verify autocomplete formatting strictly enforces Discord's 100-char limits
  const longSlugUrl = `https://soundcloud.com/very-long-artist-name/${'a'.repeat(120)}`;
  const choices = formatAutocompleteChoices(
    [
      {
        title: 'A'.repeat(130),
        author: 'Long Artist',
        duration: 215,
        isLive: false,
        url: 'https://www.youtube.com/watch?v=5NV6Rdv1a3I',
        platform: 'youtube',
      },
      {
        title: 'Long SoundCloud Track',
        author: 'SC Artist',
        duration: 180,
        isLive: false,
        url: longSlugUrl,
        platform: 'soundcloud',
      },
    ],
    'youtube'
  );
  assert.equal(choices.length, 2);
  for (const c of choices) {
    assert.ok(c.name.length <= 100, `Choice name exceeded 100 chars: ${c.name.length}`);
    assert.ok(c.value.length <= 100, `Choice value exceeded 100 chars: ${c.value.length}`);
  }
  assert.equal(choices[0].value, 'https://www.youtube.com/watch?v=5NV6Rdv1a3I');
  assert.equal(choices[1].value, 'SC Artist — Long SoundCloud Track');
});

test('GuildPlayer auto-disconnect timers (alone in channel and idle/paused)', async () => {
  const origIdle = config.idleTimeoutSeconds;
  const origAlone = config.aloneTimeoutSeconds;
  try {
    config.idleTimeoutSeconds = 0.05;
    config.aloneTimeoutSeconds = 0.05;

    // 1. Alone timer must disconnect even while a track is actively playing
    let destroyedAlone = false;
    const p1 = new GuildPlayer('g1', () => {
      destroyedAlone = true;
    });
    p1.currentTrack = { title: 'Playing Song' };
    p1.scheduleAloneDisconnect();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(destroyedAlone, true);

    // 2. Idle timer must disconnect when paused (not playing music)
    let destroyedPaused = false;
    const p2 = new GuildPlayer('g2', () => {
      destroyedPaused = true;
    });
    p2.currentTrack = { title: 'Paused Song' };
    p2.paused = true;
    p2.scheduleIdleDisconnect();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(destroyedPaused, true);

    // 3. Clearing aloneTimer when a human returns prevents disconnect
    let destroyedReturned = false;
    const p3 = new GuildPlayer('g3', () => {
      destroyedReturned = true;
    });
    p3.currentTrack = { title: 'Song' };
    p3.scheduleAloneDisconnect();
    p3.clearAloneTimer();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(destroyedReturned, false);
    p3.destroy();
  } finally {
    config.idleTimeoutSeconds = origIdle;
    config.aloneTimeoutSeconds = origAlone;
  }
});
