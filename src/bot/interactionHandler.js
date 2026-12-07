import crypto from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { buildPlayerButtons } from '../audio/GuildPlayer.js';
import { resolveQuery, searchByPlatform } from '../resolvers/index.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createNowPlayingEmbed,
  createQueueEmbed,
  formatDuration,
  formatTrackLine,
  getPlatformMeta,
  isValidHttpUrl,
  parseTimeToSeconds,
  truncate,
} from '../utils/format.js';

const searchSessions = new Map();
const autocompleteQueryCache = new Map();
const autocompleteTrackCache = new Map();

function saveSearchSession(data) {
  const id = crypto.randomBytes(6).toString('hex');
  searchSessions.set(id, data);
  setTimeout(() => searchSessions.delete(id), 2 * 60 * 1000).unref();
  return id;
}

function cacheAutocompleteTrack(source, value, track) {
  const key = `${source}:${value}`;
  autocompleteTrackCache.set(key, track);
  autocompleteTrackCache.set(`any:${value}`, track);
  setTimeout(() => {
    if (autocompleteTrackCache.get(key) === track) autocompleteTrackCache.delete(key);
    if (autocompleteTrackCache.get(`any:${value}`) === track) autocompleteTrackCache.delete(`any:${value}`);
  }, 5 * 60 * 1000).unref();
}

function getCachedAutocompleteTrack(source, query) {
  if (!query) return null;
  const cached = autocompleteTrackCache.get(`${source}:${query}`) || autocompleteTrackCache.get(`any:${query}`);
  if (!cached) return null;
  return { ...cached, id: crypto.randomUUID() };
}

export function formatAutocompleteChoices(tracks, source = 'youtube') {
  const seenValues = new Set();
  const choices = [];

  for (const track of (tracks || []).slice(0, 10)) {
    const meta = getPlatformMeta(track.platform || source);
    const dur = formatDuration(track.duration, track.isLive);
    const suffix = dur && dur !== '—' ? ` [${dur}]` : '';
    const prefix = `${meta.emoji} `;
    const maxMain = Math.max(10, 100 - prefix.length - suffix.length);
    const name = `${prefix}${truncate(formatTrackLine(track), maxMain)}${suffix}`.slice(0, 100);

    const canUseUrlDirectly =
      track.url &&
      isValidHttpUrl(track.url) &&
      track.url.length <= 100 &&
      !track.url.includes('music.apple.com');

    const value = canUseUrlDirectly
      ? track.url
      : truncate(formatTrackLine(track), 100);

    if (!value || seenValues.has(value)) continue;
    seenValues.add(value);
    cacheAutocompleteTrack(source, value, track);
    choices.push({ name, value });
    if (choices.length >= 8) break;
  }

  return choices;
}

export function buildQueueButtons(page, totalPages) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`queue:page:${Math.max(1, page - 1)}`)
      .setEmoji('⬅️')
      .setLabel('Назад')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`queue:page:${Math.min(totalPages, page + 1)}`)
      .setEmoji('➡️')
      .setLabel('Вперёд')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages)
  );
}

export function createHelpEmbed() {
  const p = config.botPrefix;
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🎵 Справка по музыкальному боту')
    .setDescription(
      'Поддерживает любые прямые медиа-ссылки (`.mp3`, `.mp4`, `.ogg`, `.wav`, `.flac`, `.webm`, `.m3u8`, радио, вложения Discord), ссылки из **TikTok** (видео, короткие ссылки `vm.tiktok.com` и фото-слайдшоу), а также треки, альбомы, плейлисты и поиск по **YouTube**, **Spotify** и **SoundCloud**.'
    )
    .addFields(
      {
        name: '▶️ Воспроизведение и поиск',
        value: [
          '`/играть <запрос> [площадка] [файл]` — включить трек, плейлист или файл (при вводе названия сразу появляются подсказки)',
          '`/поиск <площадка> <запрос>` — поиск по названию с выбором из результатов',
          `Текстовые шорткаты (если включены): \`${p}играть\`, \`${p}yt\`, \`${p}sp\`, \`${p}sc\``,
        ].join('\n'),
      },
      {
        name: '🎛️ Управление плеером',
        value: [
          '`/пауза` — пауза / продолжить',
          '`/пропустить [количество]` — пропустить трек(и)',
          '`/стоп` — остановить и выйти из голосового канала',
          '`/громкость <0-200>` — изменить громкость',
          '`/перемотка <время>` — перемотать трек (`1:30` или `90`)',
          '`/повтор <Выкл|Текущий трек|Вся очередь>` — режим повтора',
        ].join('\n'),
      },
      {
        name: '📜 Очередь',
        value: [
          '`/очередь [страница]` — список треков в очереди',
          '`/сейчас` — текущий трек и прогресс',
          '`/перемешать` — перемешать очередь',
          '`/удалить <номер>` — удалить трек из очереди',
          '`/очистить` — очистить очередь',
        ].join('\n'),
      }
    );
}

export function validateVoiceAccess(member, botMember, existingPlayer) {
  const voiceChannel = member?.voice?.channel;
  if (!voiceChannel) {
    return { error: 'Сначала зайдите в голосовой канал!' };
  }

  if (existingPlayer?.voiceChannelId && existingPlayer.voiceChannelId !== voiceChannel.id) {
    return { error: 'Бот уже используется в другом голосовом канале на этом сервере.' };
  }

  const perms = voiceChannel.permissionsFor(botMember);
  if (perms && (!perms.has(PermissionFlagsBits.Connect) || !perms.has(PermissionFlagsBits.Speak))) {
    return { error: 'У бота нет прав `Подключаться` и/или `Говорить` в вашем голосовом канале.' };
  }

  return { voiceChannel };
}

export function buildEnqueuedEmbed(result, { startedImmediately, queuePosition }) {
  const meta = getPlatformMeta(result.platform);

  if (result.type === 'playlist') {
    const first = result.tracks[0];
    const totalSec = result.tracks.reduce((sum, t) => sum + (Number.isFinite(t.duration) ? t.duration : 0), 0);
    const lines = [
      `**Добавлено треков:** ${result.tracks.length}${
        result.truncated && result.totalAvailable ? ` (из ${result.totalAvailable} — лимит ${config.maxPlaylistTracks})` : ''
      }`,
      totalSec > 0 ? `**Общая длительность:** ${formatDuration(totalSec)}` : null,
      first ? `**Первый трек:** ${formatTrackLine(first)}` : null,
      result.note ? `\n_${result.note}_` : null,
    ].filter(Boolean);

    const embed = new EmbedBuilder()
      .setColor(meta.color)
      .setAuthor({ name: `${meta.emoji} Плейлист добавлен • ${meta.name}` })
      .setTitle(truncate(result.playlistTitle || 'Плейлист', 250))
      .setDescription(lines.join('\n'));

    if (result.playlistUrl && isValidHttpUrl(result.playlistUrl)) {
      embed.setURL(result.playlistUrl);
    }
    if (result.playlistThumbnail && isValidHttpUrl(result.playlistThumbnail)) {
      embed.setThumbnail(result.playlistThumbnail);
    }
    return embed;
  }

  const track = result.tracks[0];
  const lines = [
    track.author ? `**Исполнитель:** ${truncate(track.author, 100)}` : null,
    `**Длительность:** ${formatDuration(track.duration, track.isLive)}`,
    startedImmediately ? '**Статус:** Запускается воспроизведение…' : `**Позиция в очереди:** #${queuePosition}`,
    result.note ? `\n_${result.note}_` : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setAuthor({ name: `${meta.emoji} ${startedImmediately ? 'Запуск трека' : 'Добавлено в очередь'} • ${meta.name}` })
    .setTitle(truncate(track.title, 250))
    .setDescription(lines.join('\n'));

  if (track.url && isValidHttpUrl(track.url)) {
    embed.setURL(track.url);
  }
  if (track.thumbnail && isValidHttpUrl(track.thumbnail)) {
    embed.setThumbnail(track.thumbnail);
  }
  return embed;
}

export async function enqueueResolvedResult({ playerManager, member, botMember, textChannel, result }) {
  const existing = playerManager.get(member.guild.id);
  const { voiceChannel, error } = validateVoiceAccess(member, botMember, existing);
  if (error) {
    throw new Error(error);
  }

  const requesterName = member.displayName || member.user.username;
  for (const track of result.tracks) {
    track.requestedBy = requesterName;
  }

  const player = playerManager.getOrCreate(member.guild.id);
  await player.connect(voiceChannel, textChannel);
  const enqueueInfo = player.enqueue(result.tracks);
  return { embed: buildEnqueuedEmbed(result, enqueueInfo), player };
}

export function buildSearchReply({ platform, query, tracks, note, userId, guildId }) {
  const meta = getPlatformMeta(platform);
  const sessionId = saveSearchSession({ userId, guildId, platform, tracks });

  const lines = tracks.map(
    (t, idx) =>
      `\`${idx + 1}.\` **${formatTrackLine(t)}** \`[${formatDuration(t.duration, t.isLive)}]\``
  );
  if (note) {
    lines.push(`\n_${note}_`);
  }

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${meta.emoji} Результаты поиска • ${meta.name}`)
    .setDescription(`Запрос: **${truncate(query, 100)}**\n\n${lines.join('\n')}`)
    .setFooter({ text: 'Выберите нужный трек в меню ниже (активно 2 минуты).' });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`search:pick:${sessionId}`)
    .setPlaceholder('Выберите трек для воспроизведения...')
    .addOptions(
      tracks.slice(0, 10).map((t, idx) => ({
        label: truncate(`${idx + 1}. ${t.title}`, 100),
        description: truncate(`${t.author || meta.name} • ${formatDuration(t.duration, t.isLive)}`, 100),
        value: String(idx),
      }))
    );

  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu)],
  };
}

export function createInteractionHandler(playerManager) {
  return async function handleInteraction(interaction) {
    try {
      if (interaction.isAutocomplete()) {
        await handleAutocomplete(interaction);
        return;
      }

      if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction, playerManager);
        return;
      }

      if (interaction.isButton()) {
        await handleButton(interaction, playerManager);
        return;
      }

      if (interaction.isStringSelectMenu()) {
        await handleSelectMenu(interaction, playerManager);
      }
    } catch (err) {
      if (interaction.isAutocomplete()) {
        // Silently ignore expired/duplicate autocomplete interactions (10062 / 40060)
        return;
      }
      console.error('[Interaction] Необработанная ошибка:', err);
      const payload = {
        embeds: [createErrorEmbed(err.message || 'Произошла внутренняя ошибка.')],
        flags: MessageFlags.Ephemeral,
      };
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
    }
  };
}

async function handleAutocomplete(interaction) {
  if (interaction.commandName !== 'play' && interaction.commandName !== 'search') {
    await interaction.respond([]).catch(() => {});
    return;
  }

  const focused = interaction.options.getFocused(true);
  if (focused.name !== 'query') {
    await interaction.respond([]).catch(() => {});
    return;
  }

  const raw = String(focused.value || '').trim();
  // Don't offer search suggestions for very short input or pasted URLs (avoids truncating long links >100 chars)
  if (raw.length < 2 || /^(https?:\/\/|spotify:)/i.test(raw)) {
    await interaction.respond([]).catch(() => {});
    return;
  }

  const source = interaction.options.getString('source') || 'youtube';
  const cacheKey = `${source}:${raw.toLowerCase()}`;
  const cached = autocompleteQueryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    await interaction.respond(cached.choices).catch(() => {});
    return;
  }

  try {
    const { tracks } = await searchByPlatform(raw, source, 8, { fastOnly: true });
    const choices = formatAutocompleteChoices(tracks, source);
    autocompleteQueryCache.set(cacheKey, {
      choices,
      expiresAt: Date.now() + 60_000,
    });
    if (autocompleteQueryCache.size > 300) {
      const oldestKey = autocompleteQueryCache.keys().next().value;
      if (oldestKey) autocompleteQueryCache.delete(oldestKey);
    }
    await interaction.respond(choices).catch(() => {});
  } catch {
    await interaction.respond([]).catch(() => {});
  }
}

async function handleSlashCommand(interaction, playerManager) {
  const { commandName } = interaction;

  if (commandName === 'help') {
    await interaction.reply({ embeds: [createHelpEmbed()] });
    return;
  }

  if (!interaction.inGuild()) {
    await interaction.reply({
      embeds: [createErrorEmbed('Музыкальные команды работают только на серверах.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId;
  const member = interaction.member;
  const botMember = interaction.guild.members.me;

  if (commandName === 'play') {
    const query = interaction.options.getString('query');
    const source = interaction.options.getString('source') || 'youtube';
    const file = interaction.options.getAttachment('file');

    if (!query && !file) {
      await interaction.reply({
        embeds: [createErrorEmbed('Укажите ссылку/название в поле `запрос` или прикрепите медиафайл в поле `файл`.')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const existing = playerManager.get(guildId);
    const { error } = validateVoiceAccess(member, botMember, existing);
    if (error) {
      await interaction.reply({ embeds: [createErrorEmbed(error)], flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();
    const cachedTrack = !file ? getCachedAutocompleteTrack(source, query) : null;
    const result = cachedTrack
      ? { type: 'track', platform: cachedTrack.platform, tracks: [cachedTrack] }
      : await resolveQuery(query, { source, attachment: file });
    const { embed } = await enqueueResolvedResult({
      playerManager,
      member,
      botMember,
      textChannel: interaction.channel,
      result,
    });
    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (commandName === 'search') {
    const source = interaction.options.getString('source', true);
    const query = interaction.options.getString('query', true);

    const existing = playerManager.get(guildId);
    const { error } = validateVoiceAccess(member, botMember, existing);
    if (error) {
      await interaction.reply({ embeds: [createErrorEmbed(error)], flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();

    // If user already picked a track from live autocomplete dropdown, play it immediately
    const cachedTrack = getCachedAutocompleteTrack(source, query);
    if (cachedTrack || isValidHttpUrl(query)) {
      const result = cachedTrack
        ? { type: 'track', platform: cachedTrack.platform, tracks: [cachedTrack] }
        : await resolveQuery(query, { source });
      const { embed } = await enqueueResolvedResult({
        playerManager,
        member,
        botMember,
        textChannel: interaction.channel,
        result,
      });
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const { platform, tracks, note } = await searchByPlatform(query, source, 5);
    if (!tracks.length) {
      await interaction.editReply({
        embeds: [createErrorEmbed(`Ничего не найдено по запросу «${query}».`)],
      });
      return;
    }

    const payload = buildSearchReply({
      platform,
      query,
      tracks,
      note,
      userId: interaction.user.id,
      guildId,
    });
    await interaction.editReply(payload);
    return;
  }

  const player = playerManager.get(guildId);
  if (!player) {
    await interaction.reply({
      embeds: [createErrorEmbed('Сейчас бот ничего не воспроизводит.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (commandName === 'queue') {
    const page = interaction.options.getInteger('page') || 1;
    const { embed, page: safePage, totalPages } = createQueueEmbed(
      player.currentTrack,
      player.queue,
      player.getState(),
      page
    );
    const components = totalPages > 1 ? [buildQueueButtons(safePage, totalPages)] : [];
    await interaction.reply({ embeds: [embed], components });
    return;
  }

  if (commandName === 'nowplaying') {
    if (!player.currentTrack) {
      await interaction.reply({
        embeds: [createErrorEmbed('Сейчас ничего не играет.')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const state = player.getState();
    await interaction.reply({
      embeds: [createNowPlayingEmbed(player.currentTrack, state)],
      components: [buildPlayerButtons(state)],
    });
    return;
  }

  // Control commands require user to be in the same voice channel as the bot
  const { error: voiceErr } = validateVoiceAccess(member, botMember, player);
  if (voiceErr) {
    await interaction.reply({ embeds: [createErrorEmbed(voiceErr)], flags: MessageFlags.Ephemeral });
    return;
  }

  if (commandName === 'pause') {
    const isPaused = player.togglePause();
    if (isPaused === null) {
      await interaction.reply({ embeds: [createErrorEmbed('Сейчас ничего не играет.')], flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.reply({
      embeds: [createInfoEmbed(isPaused ? '⏸️ Пауза' : '▶️ Продолжено', isPaused ? 'Воспроизведение приостановлено.' : 'Воспроизведение возобновлено.')],
    });
    return;
  }

  if (commandName === 'skip') {
    const count = interaction.options.getInteger('count') || 1;
    await interaction.deferReply();
    const skipped = await player.skip(count);
    if (!skipped) {
      await interaction.editReply({ embeds: [createErrorEmbed('Нечего пропускать.')] });
      return;
    }
    await interaction.editReply({
      embeds: [
        createInfoEmbed(
          '⏭️ Пропущено',
          count > 1
            ? `Пропущено треков: **${count}**.`
            : `Пропущен трек: **${formatTrackLine(skipped)}**.`
        ),
      ],
    });
    return;
  }

  if (commandName === 'stop') {
    playerManager.destroy(guildId);
    await interaction.reply({
      embeds: [createInfoEmbed('⏹️ Остановлено', 'Воспроизведение остановлено, очередь очищена, бот вышел из канала.')],
    });
    return;
  }

  if (commandName === 'volume') {
    const level = interaction.options.getInteger('level', true);
    const actual = player.setVolume(level);
    await interaction.reply({
      embeds: [createInfoEmbed('🔊 Громкость', `Установлена громкость **${actual}%**.`)],
    });
    return;
  }

  if (commandName === 'loop') {
    const mode = interaction.options.getString('mode', true);
    const actual = player.setLoopMode(mode);
    const labels = { off: 'Выключен', track: 'Повтор текущего трека 🔂', queue: 'Повтор всей очереди 🔁' };
    await interaction.reply({
      embeds: [createInfoEmbed('🔁 Режим повтора', labels[actual])],
    });
    return;
  }

  if (commandName === 'shuffle') {
    if (player.queue.length < 2) {
      await interaction.reply({
        embeds: [createErrorEmbed('В очереди меньше 2 треков — перемешивать нечего.')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const count = player.shuffle();
    await interaction.reply({
      embeds: [createInfoEmbed('🔀 Перемешано', `Перемешано треков в очереди: **${count}**.`)],
    });
    return;
  }

  if (commandName === 'seek') {
    const rawTime = interaction.options.getString('time', true);
    const seconds = parseTimeToSeconds(rawTime);
    if (seconds === null) {
      await interaction.reply({
        embeds: [createErrorEmbed('Неверный формат времени. Используйте `1:30`, `01:02:03` или секунды (`90`).')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply();
    await player.seek(seconds);
    await interaction.editReply({
      embeds: [createInfoEmbed('⏩ Перемотка', `Перемотано на \`${formatDuration(seconds)}\`.`)],
    });
    return;
  }

  if (commandName === 'remove') {
    const pos = interaction.options.getInteger('position', true);
    const removed = player.removeAt(pos);
    if (!removed) {
      await interaction.reply({
        embeds: [createErrorEmbed(`В очереди нет трека с номером #${pos}.`)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.reply({
      embeds: [createInfoEmbed('🗑️ Удалено из очереди', `Удалён трек: **${formatTrackLine(removed)}**.`)],
    });
    return;
  }

  if (commandName === 'clear') {
    const count = player.clearQueue();
    await interaction.reply({
      embeds: [createInfoEmbed('🧹 Очередь очищена', `Удалено треков из очереди: **${count}**.`)],
    });
  }
}

async function handleButton(interaction, playerManager) {
  const customId = interaction.customId;
  const player = playerManager.get(interaction.guildId);

  if (customId.startsWith('queue:page:')) {
    if (!player) {
      await interaction.update({
        embeds: [createInfoEmbed('📜 Очередь', 'Очередь пуста.')],
        components: [],
      });
      return;
    }
    const page = Number.parseInt(customId.split(':')[2], 10) || 1;
    const { embed, page: safePage, totalPages } = createQueueEmbed(
      player.currentTrack,
      player.queue,
      player.getState(),
      page
    );
    await interaction.update({
      embeds: [embed],
      components: totalPages > 1 ? [buildQueueButtons(safePage, totalPages)] : [],
    });
    return;
  }

  if (!customId.startsWith('player:')) return;

  if (!player) {
    await interaction.update({ components: [] }).catch(() => {});
    return;
  }

  const { error } = validateVoiceAccess(interaction.member, interaction.guild.members.me, player);
  if (error) {
    await interaction.reply({ embeds: [createErrorEmbed(error)], flags: MessageFlags.Ephemeral });
    return;
  }

  const action = customId.split(':')[1];

  if (action === 'toggle_pause') {
    player.togglePause();
    const state = player.getState();
    await interaction.update({
      embeds: player.currentTrack ? [createNowPlayingEmbed(player.currentTrack, state)] : undefined,
      components: [buildPlayerButtons(state)],
    });
    return;
  }

  if (action === 'skip') {
    await interaction.deferUpdate();
    await player.skip(1);
    return;
  }

  if (action === 'shuffle') {
    player.shuffle();
    const state = player.getState();
    await interaction.update({
      embeds: player.currentTrack ? [createNowPlayingEmbed(player.currentTrack, state)] : undefined,
      components: [buildPlayerButtons(state)],
    });
    await interaction.followUp({
      embeds: [createInfoEmbed('🔀 Перемешано', `Очередь (${player.queue.length} шт.) перемешана.`)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'loop') {
    player.setLoopMode();
    const state = player.getState();
    await interaction.update({
      embeds: player.currentTrack ? [createNowPlayingEmbed(player.currentTrack, state)] : undefined,
      components: [buildPlayerButtons(state)],
    });
    return;
  }

  if (action === 'stop') {
    await interaction.update({
      embeds: [createInfoEmbed('⏹️ Остановлено', 'Воспроизведение остановлено, очередь очищена.')],
      components: [],
    });
    playerManager.destroy(interaction.guildId);
  }
}

async function handleSelectMenu(interaction, playerManager) {
  if (!interaction.customId.startsWith('search:pick:')) return;

  const sessionId = interaction.customId.split(':')[2];
  const session = searchSessions.get(sessionId);
  if (!session) {
    await interaction.update({
      embeds: [createErrorEmbed('Время выбора трека истекло. Выполните поиск заново.')],
      components: [],
    });
    return;
  }

  if (interaction.user.id !== session.userId) {
    await interaction.reply({
      embeds: [createErrorEmbed('Выбрать трек может только пользователь, запустивший поиск.')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const idx = Number.parseInt(interaction.values[0], 10);
  const chosenTrack = session.tracks[idx];
  if (!chosenTrack) {
    await interaction.update({ embeds: [createErrorEmbed('Трек не найден.')], components: [] });
    return;
  }

  searchSessions.delete(sessionId);
  await interaction.deferUpdate();

  const { embed } = await enqueueResolvedResult({
    playerManager,
    member: interaction.member,
    botMember: interaction.guild.members.me,
    textChannel: interaction.channel,
    result: {
      type: 'track',
      platform: session.platform,
      tracks: [chosenTrack],
    },
  });

  await interaction.editReply({ embeds: [embed], components: [] });
}
