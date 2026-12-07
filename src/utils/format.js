import { EmbedBuilder } from 'discord.js';

export const PLATFORMS = {
  youtube: { id: 'youtube', name: 'YouTube', emoji: '▶️', color: 0xff0000 },
  soundcloud: { id: 'soundcloud', name: 'SoundCloud', emoji: '☁️', color: 0xff5500 },
  spotify: { id: 'spotify', name: 'Spotify', emoji: '🟢', color: 0x1db954 },
  tiktok: { id: 'tiktok', name: 'TikTok', emoji: '🎵', color: 0xff0050 },
  direct: { id: 'direct', name: 'Медиафайл', emoji: '🔗', color: 0x5865f2 },
  generic: { id: 'generic', name: 'Веб-медиа', emoji: '🌐', color: 0x5865f2 },
};

export function getPlatformMeta(platform) {
  return PLATFORMS[platform] || PLATFORMS.generic;
}

export function isValidHttpUrl(input) {
  if (!input || typeof input !== 'string') return false;
  try {
    const parsed = new URL(input.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function truncate(str, maxLength = 80) {
  const text = String(str ?? '').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

/**
 * Formats seconds (or null/0) into mm:ss or hh:mm:ss.
 */
export function formatDuration(seconds, isLive = false) {
  if (isLive) return '🔴 ЭФИР';
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${minutes}:${pad(secs)}`;
}

/**
 * Parses strings like "90", "1:30", "01:02:05" into integer seconds.
 * Returns null if invalid.
 */
export function parseTimeToSeconds(input) {
  if (typeof input === 'number' && Number.isFinite(input) && input >= 0) {
    return Math.floor(input);
  }
  const raw = String(input ?? '').trim();
  if (!raw) return null;

  if (/^\d+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }

  const parts = raw.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p) => /^\d+$/.test(p))) return null;

  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

export function createProgressBar(currentSeconds, totalSeconds, length = 14) {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '▬'.repeat(length);
  }
  const ratio = Math.min(1, Math.max(0, currentSeconds / totalSeconds));
  const pos = Math.min(length - 1, Math.floor(ratio * length));
  return `${'▬'.repeat(pos)}🔘${'▬'.repeat(Math.max(0, length - pos - 1))}`;
}

export function formatTrackLine(track) {
  const title = track.author && !track.title.toLowerCase().includes(track.author.toLowerCase())
    ? `${track.author} — ${track.title}`
    : track.title;
  return truncate(title, 95);
}

export function createNowPlayingEmbed(track, state) {
  const meta = getPlatformMeta(track.platform);
  const currentSec = state.currentSeconds ?? 0;
  const totalSec = track.duration || 0;
  const loopLabels = { off: 'Выкл', track: 'Трек', queue: 'Очередь' };

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setAuthor({ name: `${meta.emoji} Сейчас играет • ${meta.name}` })
    .setTitle(truncate(track.title, 250))
    .setDescription(
      [
        track.author ? `**Исполнитель:** ${truncate(track.author, 100)}` : null,
        track.isLive
          ? '**Статус:** 🔴 Прямой эфир'
          : `\`${formatDuration(currentSec)}\` ${createProgressBar(currentSec, totalSec)} \`${formatDuration(totalSec)}\``,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .addFields(
      { name: 'Громкость', value: `${state.volume}%`, inline: true },
      { name: 'Повтор', value: loopLabels[state.loopMode] || 'Выкл', inline: true },
      { name: 'В очереди', value: `${state.queueLength} шт.`, inline: true }
    );

  if (track.url && isValidHttpUrl(track.url)) {
    embed.setURL(track.url);
  }
  if (track.thumbnail && isValidHttpUrl(track.thumbnail)) {
    embed.setThumbnail(track.thumbnail);
  }
  if (track.requestedBy) {
    embed.setFooter({ text: `Запросил: ${track.requestedBy}${state.paused ? ' • На паузе' : ''}` });
  } else if (state.paused) {
    embed.setFooter({ text: 'На паузе' });
  }

  return embed;
}

export function createQueueEmbed(currentTrack, queue, state, page = 1, pageSize = 10) {
  const totalPages = Math.max(1, Math.ceil(queue.length / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, page));
  const start = (safePage - 1) * pageSize;
  const slice = queue.slice(start, start + pageSize);

  const lines = [];
  if (currentTrack) {
    const meta = getPlatformMeta(currentTrack.platform);
    lines.push(
      `**Сейчас играет:**\n${meta.emoji} [${formatTrackLine(currentTrack)}](${currentTrack.url}) \`[${formatDuration(currentTrack.duration, currentTrack.isLive)}]\`\n`
    );
  }

  if (slice.length === 0) {
    lines.push('_Очередь пуста._');
  } else {
    lines.push('**Далее в очереди:**');
    for (let i = 0; i < slice.length; i += 1) {
      const t = slice[i];
      const meta = getPlatformMeta(t.platform);
      const index = start + i + 1;
      const titleText = formatTrackLine(t);
      const linked = t.url && isValidHttpUrl(t.url) ? `[${titleText}](${t.url})` : titleText;
      lines.push(`\`${index}.\` ${meta.emoji} ${linked} \`[${formatDuration(t.duration, t.isLive)}]\``);
    }
  }

  const totalSec = queue.reduce((sum, t) => sum + (Number.isFinite(t.duration) ? t.duration : 0), 0);
  const loopLabels = { off: 'Выкл', track: 'Трек', queue: 'Очередь' };

  return {
    page: safePage,
    totalPages,
    embed: new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`📜 Очередь воспроизведения (${queue.length})`)
      .setDescription(lines.join('\n'))
      .setFooter({
        text: `Страница ${safePage}/${totalPages} • Всего в очереди: ${formatDuration(totalSec)} • Повтор: ${loopLabels[state.loopMode] || 'Выкл'}`,
      }),
  };
}

export function createInfoEmbed(title, description, color = 0x5865f2) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description);
}

export function createErrorEmbed(message) {
  return new EmbedBuilder().setColor(0xed4245).setTitle('❌ Ошибка').setDescription(truncate(message, 4000));
}
