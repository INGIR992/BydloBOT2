import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function clamp(value, min, max, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const config = {
  discordToken: (process.env.DISCORD_TOKEN || '').trim(),
  discordGuildId: (process.env.DISCORD_GUILD_ID || '').trim(),
  botPrefix: (process.env.BOT_PREFIX || '!').trim() || '!',
  enablePrefixCommands: (process.env.ENABLE_PREFIX_COMMANDS || 'true').trim().toLowerCase() !== 'false',

  spotifyClientId: (process.env.SPOTIFY_CLIENT_ID || '').trim(),
  spotifyClientSecret: (process.env.SPOTIFY_CLIENT_SECRET || '').trim(),

  defaultVolume: clamp(process.env.DEFAULT_VOLUME, 0, 200, 80),
  idleTimeoutSeconds: parsePositiveInt(process.env.IDLE_TIMEOUT_SECONDS, 600),
  aloneTimeoutSeconds: parsePositiveInt(
    process.env.ALONE_TIMEOUT_SECONDS ?? process.env.IDLE_TIMEOUT_SECONDS,
    600
  ),
  maxPlaylistTracks: clamp(process.env.MAX_PLAYLIST_TRACKS, 1, 1000, 200),

  ytdlpCookiesFile: (process.env.YTDLP_COOKIES_FILE || '').trim(),
  proxyUrl: (
    process.env.PROXY_URL ||
    process.env.YTDLP_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    ''
  ).trim(),
  ytdlpProxy: (process.env.YTDLP_PROXY || process.env.PROXY_URL || '').trim(),
  ffmpegPath: (process.env.FFMPEG_PATH || '').trim(),
  ytdlpPath: (process.env.YTDLP_PATH || '').trim(),
};

export function validateStartupConfig() {
  if (!config.discordToken) {
    throw new Error(
      'Не указан DISCORD_TOKEN. Скопируйте .env.example в .env и впишите токен вашего Discord-бота.'
    );
  }
}
