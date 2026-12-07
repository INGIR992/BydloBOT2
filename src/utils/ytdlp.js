import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '../config.js';
import { downloadYtDlp, getLocalYtDlpPath } from '../../scripts/setup-ytdlp.js';

const execFileAsync = promisify(execFile);

let cachedBinaryPath = null;

function commandExists(cmd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, ['--version'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

/**
 * Resolves the yt-dlp executable path in order:
 * 1. YTDLP_PATH env var
 * 2. Local ./bin/yt-dlp(.exe)
 * 3. System PATH
 * 4. Auto-download to ./bin/
 */
export async function ensureYtDlp({ autoDownload = true } = {}) {
  if (cachedBinaryPath && (cachedBinaryPath === 'yt-dlp' || fs.existsSync(cachedBinaryPath))) {
    return cachedBinaryPath;
  }

  if (config.ytdlpPath && fs.existsSync(config.ytdlpPath)) {
    cachedBinaryPath = config.ytdlpPath;
    return cachedBinaryPath;
  }

  const localPath = getLocalYtDlpPath();
  if (fs.existsSync(localPath) && fs.statSync(localPath).size > 1_000_000) {
    cachedBinaryPath = localPath;
    return cachedBinaryPath;
  }

  if (await commandExists('yt-dlp')) {
    cachedBinaryPath = 'yt-dlp';
    return cachedBinaryPath;
  }

  if (!autoDownload) {
    throw new Error('yt-dlp не найден. Запустите "npm run setup:ytdlp" или укажите YTDLP_PATH в .env.');
  }

  cachedBinaryPath = await downloadYtDlp();
  return cachedBinaryPath;
}

export function buildCommonYtDlpArgs() {
  const args = [
    '--no-warnings',
    '--ignore-errors',
    '--no-check-certificates',
    '--socket-timeout',
    '15',
    // yt-dlp >= 2025.11 requires a JS runtime + EJS solver components for YouTube extraction
    '--js-runtimes',
    `node:${process.execPath}`,
    '--remote-components',
    'ejs:github',
  ];

  if (config.ytdlpCookiesFile && fs.existsSync(config.ytdlpCookiesFile)) {
    args.push('--cookies', config.ytdlpCookiesFile);
  }

  if (config.ytdlpProxy) {
    args.push('--proxy', config.ytdlpProxy);
  }

  return args;
}

export async function runYtDlpJson(extraArgs, { timeoutMs = 45000 } = {}) {
  const bin = await ensureYtDlp();
  const args = [...buildCommonYtDlpArgs(), ...extraArgs];

  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 50 * 1024 * 1024, // 50 MB for large playlists
      windowsHide: true,
    });

    const trimmed = stdout.trim();
    if (!trimmed) {
      throw new Error('yt-dlp не вернул данных.');
    }

    // Handle single JSON object or NDJSON lines
    try {
      return JSON.parse(trimmed);
    } catch {
      const lines = trimmed
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const parsed = [];
      for (const line of lines) {
        try {
          parsed.push(JSON.parse(line));
        } catch {
          // ignore non-JSON diagnostic lines
        }
      }
      if (parsed.length === 1) return parsed[0];
      if (parsed.length > 1) return { _type: 'playlist', entries: parsed };
      throw new Error('Не удалось разобрать JSON-ответ от yt-dlp.');
    }
  } catch (err) {
    const stderr = (err.stderr || '').toString().trim();
    const detail = stderr ? stderr.split(/\r?\n/).slice(-3).join(' | ') : err.message;
    throw new Error(`Ошибка yt-dlp: ${detail}`);
  }
}

export async function extractPlayableStreamInfo(targetUrl, { timeoutMs = 30000 } = {}) {
  const info = await runYtDlpJson(
    [
      '--no-playlist',
      '--dump-single-json',
      '-f',
      'bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best',
      targetUrl,
    ],
    { timeoutMs }
  );

  // When yt-dlp runs a search like ytsearch1:... it wraps the result in entries[]
  const entry = Array.isArray(info.entries) ? info.entries.find(Boolean) : info;
  if (!entry) {
    throw new Error('Не удалось найти аудиопоток для этого трека.');
  }

  const streamUrl = entry.url || entry.manifest_url || null;
  const protocol = String(entry.protocol || '').toLowerCase();
  const headers = entry.http_headers || {};
  const isDirectHttp = Boolean(
    streamUrl &&
      /^https?:\/\//i.test(streamUrl) &&
      !protocol.includes('m3u8') &&
      !protocol.includes('dash')
  );

  return {
    streamUrl,
    headers,
    isDirectHttp,
    protocol,
    title: entry.title || null,
    author: entry.uploader || entry.artist || entry.channel || null,
    duration: Number.isFinite(entry.duration) ? entry.duration : null,
    thumbnail: entry.thumbnail || null,
    isLive: Boolean(entry.is_live),
    webpageUrl: entry.webpage_url || targetUrl,
  };
}

export async function spawnYtDlpAudioPipe(targetUrl) {
  const bin = await ensureYtDlp();
  const args = [
    ...buildCommonYtDlpArgs(),
    '--no-playlist',
    '--quiet',
    '--no-part',
    '--retries',
    '5',
    '--fragment-retries',
    '5',
    '--buffer-size',
    '16K',
    '-f',
    'bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best',
    '-o',
    '-',
    targetUrl,
  ];

  const child = spawn(bin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  return child;
}
