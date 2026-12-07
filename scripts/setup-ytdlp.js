import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const binDir = path.join(projectRoot, 'bin');

export function getYtDlpBinaryInfo() {
  if (process.platform === 'win32') {
    return {
      assetName: 'yt-dlp.exe',
      localFileName: 'yt-dlp.exe',
    };
  }
  if (process.platform === 'darwin') {
    return {
      assetName: 'yt-dlp_macos',
      localFileName: 'yt-dlp',
    };
  }
  return {
    assetName: 'yt-dlp',
    localFileName: 'yt-dlp',
  };
}

export function getLocalYtDlpPath() {
  const { localFileName } = getYtDlpBinaryInfo();
  return path.join(binDir, localFileName);
}

export async function downloadYtDlp({ force = false } = {}) {
  const { assetName, localFileName } = getYtDlpBinaryInfo();
  const targetPath = path.join(binDir, localFileName);

  if (!force && fs.existsSync(targetPath)) {
    const stat = fs.statSync(targetPath);
    if (stat.size > 1_000_000) {
      return targetPath;
    }
  }

  fs.mkdirSync(binDir, { recursive: true });
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${assetName}`;
  console.log(`[yt-dlp] Скачивание ${url} -> ${targetPath} ...`);

  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'discord-music-bot/1.0',
    },
  });

  if (!response.ok || !response.body) {
    throw new Error(`Не удалось скачать yt-dlp: HTTP ${response.status} ${response.statusText}`);
  }

  const tmpPath = `${targetPath}.tmp`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tmpPath));
  fs.renameSync(tmpPath, targetPath);

  if (process.platform !== 'win32') {
    fs.chmodSync(targetPath, 0o755);
  }

  const sizeMb = (fs.statSync(targetPath).size / (1024 * 1024)).toFixed(1);
  console.log(`[yt-dlp] Успешно установлен (${sizeMb} MB): ${targetPath}`);
  return targetPath;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const force = process.argv.includes('--force');
  downloadYtDlp({ force }).catch((err) => {
    console.error('[yt-dlp] Ошибка загрузки:', err.message);
    process.exitCode = 1;
  });
}
