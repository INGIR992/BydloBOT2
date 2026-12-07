import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import ffmpegStatic from 'ffmpeg-static';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { config } from '../config.js';
import { httpFetch } from '../utils/http.js';
import { extractPlayableStreamInfo, spawnYtDlpAudioPipe } from '../utils/ytdlp.js';
import { getSoundCloudStreamUrl, searchSoundCloud } from '../resolvers/soundcloudResolver.js';
import { getYouTubeDirectStream, searchYouTube } from '../resolvers/youtubeResolver.js';
import { getTikTokStreamInfo } from '../resolvers/tiktokResolver.js';

export function getFfmpegBinary() {
  return config.ffmpegPath || ffmpegStatic || 'ffmpeg';
}

export function formatFfmpegHeaders(headers = {}) {
  const lines = [];
  for (const [key, value] of Object.entries(headers || {})) {
    if (!key || value === undefined || value === null) continue;
    const cleanKey = String(key).replace(/[\r\n:]+/g, '').trim();
    const cleanVal = String(value).replace(/[\r\n]+/g, '').trim();
    if (cleanKey && cleanVal) {
      lines.push(`${cleanKey}: ${cleanVal}`);
    }
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}

function safeKill(child) {
  if (!child || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGKILL');
      }
    } catch {
      // ignore
    }
  }, 1500).unref();
}

/**
 * Pull-based Readable stream that fetches an audio URL in bounded HTTP Range chunks.
 * Used as fallback for YouTube InnerTube URLs when yt-dlp cannot reach www.youtube.com.
 */
function createChunkedHttpReadable(streamUrl, { headers = {}, contentLength = null, chunkSize = 512 * 1024 } = {}) {
  let offset = 0;
  let totalLength = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;
  let aborted = false;
  let fetching = false;
  let activeController = null;

  const stream = new Readable({
    highWaterMark: chunkSize * 2,
    async read() {
      if (fetching || aborted) return;
      if (totalLength !== null && offset >= totalLength) {
        this.push(null);
        return;
      }

      fetching = true;
      try {
        const end = totalLength !== null ? Math.min(offset + chunkSize - 1, totalLength - 1) : offset + chunkSize - 1;
        let lastErr = null;
        let chunkBuf = null;

        for (let attempt = 0; attempt < 2 && !aborted; attempt += 1) {
          activeController = new AbortController();
          const timeoutId = setTimeout(() => activeController?.abort(), 15000);
          try {
            const resp = await httpFetch(streamUrl, {
              headers: {
                ...headers,
                Range: `bytes=${offset}-${end}`,
              },
              signal: activeController.signal,
            });
            clearTimeout(timeoutId);

            if (resp.status === 416) {
              await resp.body?.cancel().catch(() => {});
              this.push(null);
              return;
            }

            if (!resp.ok && resp.status !== 206) {
              await resp.body?.cancel().catch(() => {});
              throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
            }

            const cr = resp.headers.get('content-range');
            if (cr) {
              const totalMatch = cr.match(/\/(\d+)$/);
              if (totalMatch) {
                totalLength = Number.parseInt(totalMatch[1], 10);
              }
            } else if (resp.status === 200) {
              const cl = Number.parseInt(resp.headers.get('content-length') || '', 10);
              if (Number.isFinite(cl) && cl > 0) totalLength = cl;
            }

            const arrayBuf = await resp.arrayBuffer();
            chunkBuf = Buffer.from(arrayBuf);
            break;
          } catch (err) {
            clearTimeout(timeoutId);
            lastErr = err;
            if (aborted) return;
          }
        }

        if (aborted) return;
        if (!chunkBuf) {
          throw lastErr || new Error('Не удалось загрузить аудиофрагмент.');
        }

        if (chunkBuf.length === 0) {
          this.push(null);
          return;
        }

        offset += chunkBuf.length;
        const done = totalLength !== null && offset >= totalLength;
        this.push(chunkBuf);
        if (done) {
          this.push(null);
        }
      } catch (err) {
        if (!aborted) {
          this.destroy(err);
        }
      } finally {
        activeController = null;
        fetching = false;
      }
    },
    destroy(err, cb) {
      aborted = true;
      try {
        activeController?.abort();
      } catch {
        // ignore
      }
      cb(err);
    },
  });

  return stream;
}

function createChunkedHttpResource(streamUrl, { headers = {}, contentLength = null, seekSeconds = 0, volume = 80 } = {}) {
  const ffmpegBin = getFfmpegBinary();
  const httpStream = createChunkedHttpReadable(streamUrl, { headers, contentLength });

  const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'];
  if (seekSeconds > 0) {
    args.push('-ss', String(Math.floor(seekSeconds)));
  }
  args.push('-vn', '-ac', '2', '-ar', '48000', '-f', 's16le', 'pipe:1');

  const ffmpegProc = spawn(ffmpegBin, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderrText = '';
  let pcmBytes = 0;

  ffmpegProc.stdout?.on('data', (chunk) => {
    pcmBytes += chunk.length;
  });

  ffmpegProc.stderr?.on('data', (chunk) => {
    stderrText = (stderrText + chunk.toString()).slice(-1000);
  });

  httpStream.on('error', (err) => {
    console.error('[ChunkedStream] Ошибка загрузки аудиопотока:', err.message);
    if (!ffmpegProc.stdin?.destroyed) {
      ffmpegProc.stdin.end();
    }
    if (pcmBytes === 0) {
      ffmpegProc.stdout?.destroy(err);
    }
  });

  ffmpegProc.stdin?.on('error', () => {});
  ffmpegProc.on('error', (err) => console.error('[FFmpeg] Ошибка запуска:', err.message));
  ffmpegProc.on('close', (code) => {
    if (code && code !== 0 && stderrText.trim()) {
      console.error(`[FFmpeg] Завершился с кодом ${code}: ${stderrText.trim()}`);
    }
  });

  httpStream.pipe(ffmpegProc.stdin);

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });
  resource.volume?.setVolume(Math.max(0, volume) / 100);

  const cleanup = () => {
    httpStream.unpipe(ffmpegProc.stdin);
    httpStream.destroy();
    ffmpegProc.stdin?.destroy();
    ffmpegProc.stdout?.destroy();
    safeKill(ffmpegProc);
  };

  return {
    resource,
    cleanup,
    seekOffsetSeconds: Math.max(0, Math.floor(seekSeconds)),
    getStderr: () => stderrText,
    getBytesProduced: () => pcmBytes,
  };
}

function createFfmpegUrlResource(streamUrl, { headers = {}, seekSeconds = 0, volume = 80, isHls = false } = {}) {
  const ffmpegBin = getFfmpegBinary();
  const detectedHls = isHls || /\.m3u8(\?|$)/i.test(streamUrl);
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
  ];

  if (detectedHls) {
    // Prevent stale keep-alive drops between 10-second HLS segments on CloudFront/CDNs
    args.push('-http_persistent', '0');
  }

  // Pass User-Agent via -user_agent so FFmpeg does not send Lavf/* instead
  const otherHeaders = {};
  let userAgent = '';
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === 'user-agent' && v) {
      userAgent = String(v).replace(/[\r\n]+/g, '').trim();
    } else {
      otherHeaders[k] = v;
    }
  }
  if (userAgent) {
    args.push('-user_agent', userAgent);
  }

  const headerBlock = formatFfmpegHeaders(otherHeaders);
  if (headerBlock) {
    args.push('-headers', headerBlock);
  }

  if (seekSeconds > 0) {
    args.push('-ss', String(Math.floor(seekSeconds)));
  }

  args.push(
    '-i',
    streamUrl,
    '-vn',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-f',
    's16le',
    'pipe:1'
  );

  const ffmpegEnv = { ...process.env };
  if (config.proxyUrl) {
    ffmpegEnv.http_proxy = config.proxyUrl;
    ffmpegEnv.https_proxy = config.proxyUrl;
    ffmpegEnv.HTTP_PROXY = config.proxyUrl;
    ffmpegEnv.HTTPS_PROXY = config.proxyUrl;
  }

  const ffmpegProc = spawn(ffmpegBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: ffmpegEnv,
    windowsHide: true,
  });

  let stderrText = '';
  let pcmBytes = 0;

  ffmpegProc.stdout?.on('data', (chunk) => {
    pcmBytes += chunk.length;
  });

  ffmpegProc.stderr?.on('data', (chunk) => {
    stderrText = (stderrText + chunk.toString()).slice(-1000);
  });

  ffmpegProc.on('close', (code) => {
    if (code && code !== 0 && stderrText.trim()) {
      console.error(`[FFmpeg] Завершился с кодом ${code}: ${stderrText.trim()}`);
    }
  });

  ffmpegProc.on('error', (err) => {
    console.error('[FFmpeg] Ошибка запуска процесса:', err.message);
  });

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });
  resource.volume?.setVolume(Math.max(0, volume) / 100);

  const cleanup = () => {
    ffmpegProc.stdout?.destroy();
    safeKill(ffmpegProc);
  };

  return {
    resource,
    cleanup,
    seekOffsetSeconds: Math.max(0, Math.floor(seekSeconds)),
    getStderr: () => stderrText,
    getBytesProduced: () => pcmBytes,
  };
}

/**
 * Spawns yt-dlp -> FFmpeg pipe and waits for the first real audio chunk from yt-dlp
 * before returning. This guarantees full-track streaming (handles YouTube JS challenges,
 * retries, and cookies natively) while allowing clean fallback if yt-dlp fails early.
 */
async function createVerifiedYtDlpPipeResource(targetUrl, { seekSeconds = 0, volume = 80, startupTimeoutMs = 20000 } = {}) {
  const ffmpegBin = getFfmpegBinary();
  const ytdlpProc = await spawnYtDlpAudioPipe(targetUrl);

  let ytStderr = '';
  ytdlpProc.stderr?.on('data', (chunk) => {
    ytStderr = (ytStderr + chunk.toString()).slice(-1000);
  });

  // Wait for first audio byte or early failure before starting FFmpeg
  const firstChunk = await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ytdlpProc.stdout?.off('data', onData);
      ytdlpProc.off('error', onErr);
      ytdlpProc.off('close', onClose);
      fn(val);
    };

    const timer = setTimeout(() => {
      safeKill(ytdlpProc);
      finish(reject, new Error('yt-dlp не начал отдавать аудио за 20 сек.'));
    }, startupTimeoutMs);

    const onData = (chunk) => {
      ytdlpProc.stdout?.pause();
      finish(resolve, chunk);
    };

    const onErr = (err) => {
      finish(reject, err);
    };

    const onClose = (code) => {
      const detail = ytStderr.trim().split(/\r?\n/).slice(-3).join(' | ');
      finish(reject, new Error(detail || `yt-dlp завершился без данных (код ${code})`));
    };

    ytdlpProc.stdout?.on('data', onData);
    ytdlpProc.on('error', onErr);
    ytdlpProc.on('close', onClose);
  });

  const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'];
  if (seekSeconds > 0) {
    args.push('-ss', String(Math.floor(seekSeconds)));
  }
  args.push('-vn', '-ac', '2', '-ar', '48000', '-f', 's16le', 'pipe:1');

  const ffmpegProc = spawn(ffmpegBin, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  ytdlpProc.stdout?.on('error', () => {});
  ffmpegProc.stdin?.on('error', () => {});
  ytdlpProc.on('error', (err) => console.error('[yt-dlp] Ошибка pipe:', err.message));
  ytdlpProc.on('close', (code) => {
    if (code && code !== 0 && ytStderr.trim()) {
      console.error(`[yt-dlp] Завершился с кодом ${code}: ${ytStderr.trim()}`);
    }
  });
  ffmpegProc.on('error', (err) => console.error('[FFmpeg] Ошибка pipe:', err.message));

  let stderrText = '';
  let pcmBytes = 0;

  ffmpegProc.stdout?.on('data', (chunk) => {
    pcmBytes += chunk.length;
  });

  ffmpegProc.stderr?.on('data', (chunk) => {
    stderrText = (stderrText + chunk.toString()).slice(-1000);
  });

  ffmpegProc.on('close', (code) => {
    if (code && code !== 0 && stderrText.trim()) {
      console.error(`[FFmpeg] Pipe завершился с кодом ${code}: ${stderrText.trim()}`);
    }
  });

  // Deliver the buffered first chunk, then resume piping the rest of the song
  if (!ffmpegProc.stdin.destroyed) {
    ffmpegProc.stdin.write(firstChunk);
  }
  if (ytdlpProc.stdout.readableEnded) {
    ffmpegProc.stdin.end();
  } else {
    ytdlpProc.stdout.pipe(ffmpegProc.stdin);
    ytdlpProc.stdout.resume();
  }

  const resource = createAudioResource(ffmpegProc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });
  resource.volume?.setVolume(Math.max(0, volume) / 100);

  const cleanup = () => {
    ytdlpProc.stdout?.unpipe(ffmpegProc.stdin);
    ytdlpProc.stdout?.destroy();
    ffmpegProc.stdin?.destroy();
    ffmpegProc.stdout?.destroy();
    safeKill(ytdlpProc);
    safeKill(ffmpegProc);
  };

  return {
    resource,
    cleanup,
    seekOffsetSeconds: Math.max(0, Math.floor(seekSeconds)),
    getStderr: () => stderrText || ytStderr,
    getBytesProduced: () => pcmBytes,
  };
}

async function createYouTubeStreamResource(track, { seekSeconds = 0, volume = 80 } = {}) {
  const targetUrl = track.url || (track.youtubeVideoId ? `https://www.youtube.com/watch?v=${track.youtubeVideoId}` : null);

  // 1. Primary: yt-dlp verified pipe (full track playback with JS challenge solver & retries — no 15s 403 cutoff)
  if (targetUrl) {
    try {
      const piped = await createVerifiedYtDlpPipeResource(targetUrl, {
        seekSeconds: track.isLive ? 0 : seekSeconds,
        volume,
      });
      console.log(`[Stream] YouTube запущен через yt-dlp pipe: ${track.title}`);
      return piped;
    } catch (ytdlpErr) {
      console.warn(`[Stream] yt-dlp pipe не сработал (${ytdlpErr.message}), пробую InnerTube fallback...`);
    }
  }

  // 2. Fallback: native YouTube InnerTube API (works even when www.youtube.com DNS is blocked)
  if (track.youtubeVideoId) {
    const direct = await getYouTubeDirectStream(track.youtubeVideoId);
    if (direct?.streamUrl) {
      if (!track.duration && direct.duration) track.duration = direct.duration;
      if (!track.thumbnail && direct.thumbnail) track.thumbnail = direct.thumbnail;
      if (direct.isLive) track.isLive = true;

      console.log(`[Stream] YouTube запущен через InnerTube fallback: ${track.title}`);
      if (direct.isHls) {
        return createFfmpegUrlResource(direct.streamUrl, {
          headers: direct.headers,
          seekSeconds: 0,
          volume,
          isHls: true,
        });
      }

      return createChunkedHttpResource(direct.streamUrl, {
        headers: direct.headers,
        contentLength: direct.contentLength,
        seekSeconds,
        volume,
      });
    }
  }

  throw new Error(`Не удалось получить аудиопоток YouTube для «${track.title}».`);
}

async function createMirrorStreamResource(track, { seekSeconds = 0, volume = 80 } = {}) {
  const query = (track.searchQuery || `${track.author || ''} - ${track.title || ''}`).trim();
  if (!query) {
    throw new Error('Недостаточно данных для поиска аудиопотока трека.');
  }

  // 1. Find matching YouTube video via fast InnerTube search, then play full track via yt-dlp pipe
  try {
    const ytHits = await searchYouTube(query, 2);
    if (ytHits.length > 0) {
      return await createYouTubeStreamResource(ytHits[0], { seekSeconds, volume });
    }
  } catch (ytErr) {
    console.warn(`[Stream] Зеркало YouTube не сработало для "${query}": ${ytErr.message}`);
  }

  // 2. Fallback mirror: Native SoundCloud v2 API
  try {
    const scTracks = await searchSoundCloud(query, 1);
    if (scTracks.length > 0 && scTracks[0].resolverType === 'soundcloud') {
      const scStream = await getSoundCloudStreamUrl(scTracks[0]);
      console.log(`[Stream] Spotify-трек запущен через зеркало SoundCloud: ${query}`);
      return createFfmpegUrlResource(scStream.streamUrl, {
        headers: scStream.headers,
        seekSeconds,
        volume,
        isHls: scStream.protocol === 'hls',
      });
    }
  } catch {
    // fall through
  }

  // 3. Final fallback: yt-dlp scsearch1 pipe
  return createVerifiedYtDlpPipeResource(`scsearch1:${query}`, { seekSeconds, volume });
}

/**
 * Resolves a Track into a live Discord AudioResource backed by FFmpeg.
 */
export async function createTrackAudioResource(track, { seekSeconds = 0, volume = 80 } = {}) {
  const effectiveSeek = seekSeconds > 0 ? seekSeconds : track.startTime || 0;

  // 1. Direct HTTP/HTTPS media files & Discord attachments
  if (track.resolverType === 'direct') {
    return createFfmpegUrlResource(track.streamUrl || track.url, {
      headers: track.headers || {},
      seekSeconds: track.isLive ? 0 : effectiveSeek,
      volume,
    });
  }

  // 2. YouTube (yt-dlp full-track pipe primary, InnerTube fallback)
  if (track.resolverType === 'youtube') {
    return createYouTubeStreamResource(track, { seekSeconds: effectiveSeek, volume });
  }

  // 3. SoundCloud (native v2 API primary with HLS reconnect, yt-dlp pipe fallback)
  if (track.resolverType === 'soundcloud') {
    try {
      const scStream = await getSoundCloudStreamUrl(track);
      console.log(`[Stream] SoundCloud запущен через API v2 (${scStream.protocol}): ${track.title}`);
      return createFfmpegUrlResource(scStream.streamUrl, {
        headers: scStream.headers,
        seekSeconds: effectiveSeek,
        volume,
        isHls: scStream.protocol === 'hls',
      });
    } catch (scErr) {
      console.warn(`[Stream] SoundCloud API v2 не сработал (${scErr.message}), пробую yt-dlp pipe...`);
      return createVerifiedYtDlpPipeResource(track.url, { seekSeconds: effectiveSeek, volume });
    }
  }

  // 4. TikTok (fxTikTok direct stream primary, yt-dlp pipe fallback)
  if (track.resolverType === 'tiktok') {
    try {
      const tt = await getTikTokStreamInfo(track);
      if (tt?.streamUrl) {
        console.log(`[Stream] TikTok запущен через fxTikTok: ${track.title}`);
        return createFfmpegUrlResource(tt.streamUrl, {
          headers: tt.headers,
          seekSeconds: effectiveSeek,
          volume,
        });
      }
    } catch {
      // fall through to yt-dlp pipe (preserves TikTok session cookies natively)
    }
    return createVerifiedYtDlpPipeResource(track.url, { seekSeconds: effectiveSeek, volume });
  }

  // 5. Spotify & other metadata-only sources (lazy mirror via YouTube / SoundCloud)
  if (track.resolverType === 'mirror') {
    return createMirrorStreamResource(track, { seekSeconds: effectiveSeek, volume });
  }

  // 6. Generic yt-dlp sites
  try {
    return await createVerifiedYtDlpPipeResource(track.url, {
      seekSeconds: track.isLive ? 0 : effectiveSeek,
      volume,
    });
  } catch {
    const info = await extractPlayableStreamInfo(track.url, { timeoutMs: 30000 });
    if (!track.duration && info.duration) track.duration = Math.round(info.duration);
    if (!track.thumbnail && info.thumbnail) track.thumbnail = info.thumbnail;
    if (info.isLive) track.isLive = true;

    if (info.isDirectHttp && info.streamUrl) {
      return createFfmpegUrlResource(info.streamUrl, {
        headers: info.headers,
        seekSeconds: track.isLive ? 0 : effectiveSeek,
        volume,
      });
    }
    throw new Error(`Не удалось получить аудиопоток для «${track.title}».`);
  }
}
