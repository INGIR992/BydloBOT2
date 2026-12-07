import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createAudioResource, generateDependencyReport, StreamType } from '@discordjs/voice';
import { getFfmpegBinary } from '../src/audio/streamFactory.js';
import { buildCommonYtDlpArgs, ensureYtDlp } from '../src/utils/ytdlp.js';

const execFileAsync = promisify(execFile);

test('Discord voice dependency stack includes DAVE E2EE (@snazzah/davey), Opus, and encryption', () => {
  const report = generateDependencyReport();
  assert.match(report, /@discordjs\/voice:/);
  assert.match(report, /@snazzah\/davey:\s*\d+\./);
  assert.match(report, /opusscript:\s*\d+\./);
  assert.match(report, /native crypto support for aes-256-gcm:\s*yes/);
  assert.match(report, /@noble\/ciphers:\s*\d+\./);
});

test('Bundled FFmpeg binary executes and transcodes audio into Discord raw PCM AudioResource', async () => {
  const ffmpegBin = getFfmpegBinary();
  const { stdout } = await execFileAsync(ffmpegBin, ['-version'], { windowsHide: true });
  assert.match(stdout, /ffmpeg version/i);

  // Generate 0.25s of 440Hz sine wave directly via FFmpeg and wrap as Discord AudioResource
  const proc = spawn(
    ffmpegBin,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=0.25',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );

  const resource = createAudioResource(proc.stdout, {
    inputType: StreamType.Raw,
    inlineVolume: true,
  });
  assert.ok(resource.volume, 'Expected inlineVolume transform to be attached');

  let totalBytes = 0;
  await new Promise((resolve, reject) => {
    resource.playStream.on('data', (chunk) => {
      totalBytes += chunk.length;
    });
    resource.playStream.on('end', resolve);
    resource.playStream.on('error', reject);
    proc.on('error', reject);
  });

  // 0.25s * 48000 Hz * 2 channels * 2 bytes/sample = ~48000 bytes PCM (or Opus encoded chunks)
  assert.ok(totalBytes > 1000, `Expected audio stream bytes > 1000, got ${totalBytes}`);
});

test('Local yt-dlp binary executes cleanly with configured Node JS runtime flag', async () => {
  const bin = await ensureYtDlp({ autoDownload: false });
  const args = [...buildCommonYtDlpArgs(), '--version'];
  const { stdout } = await execFileAsync(bin, args, { windowsHide: true });
  assert.match(stdout.trim(), /^\d{4}\.\d{2}\.\d{2}/);
});
