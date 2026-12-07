import { config } from '../config.js';
import { buildPlayerButtons } from '../audio/GuildPlayer.js';
import { normalizeSource, resolveQuery, searchByPlatform } from '../resolvers/index.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createNowPlayingEmbed,
  createQueueEmbed,
  formatDuration,
  formatTrackLine,
  parseTimeToSeconds,
} from '../utils/format.js';
import {
  buildQueueButtons,
  buildSearchReply,
  createHelpEmbed,
  enqueueResolvedResult,
  validateVoiceAccess,
} from './interactionHandler.js';

export function createMessageHandler(playerManager) {
  return async function handleMessage(message) {
    if (!config.enablePrefixCommands) return;
    if (!message.guild || message.author.bot) return;

    const prefix = config.botPrefix;
    if (!message.content.startsWith(prefix)) return;

    const rawBody = message.content.slice(prefix.length).trim();
    if (!rawBody) return;

    const [rawCmd, ...restTokens] = rawBody.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const argText = restTokens.join(' ').trim();

    try {
      if (cmd === 'help' || cmd === 'h' || cmd === 'помощь') {
        await message.reply({ embeds: [createHelpEmbed()] });
        return;
      }

      // Direct platform shortcut commands: !play / !играть, !p, !sp, !yt, !sc
      const playShortcuts = {
        play: 'youtube',
        p: 'youtube',
        играть: 'youtube',
        включи: 'youtube',
        yt: 'youtube',
        youtube: 'youtube',
        sp: 'spotify',
        spotify: 'spotify',
        sc: 'soundcloud',
        soundcloud: 'soundcloud',
      };

      if (cmd in playShortcuts) {
        const attachment = message.attachments.first() || null;
        if (!argText && !attachment) {
          await message.reply({
            embeds: [createErrorEmbed(`Использование: \`${prefix}${cmd} <ссылка или название>\` (или прикрепите файл).`)],
          });
          return;
        }

        const existing = playerManager.get(message.guild.id);
        const { error } = validateVoiceAccess(message.member, message.guild.members.me, existing);
        if (error) {
          await message.reply({ embeds: [createErrorEmbed(error)] });
          return;
        }

        const loadingMsg = await message.reply({
          embeds: [createInfoEmbed('🔎 Загрузка...', 'Обрабатываю запрос...')],
        });

        try {
          const result = await resolveQuery(argText, {
            source: playShortcuts[cmd],
            attachment,
          });
          const { embed } = await enqueueResolvedResult({
            playerManager,
            member: message.member,
            botMember: message.guild.members.me,
            textChannel: message.channel,
            result,
          });
          await loadingMsg.edit({ embeds: [embed] });
        } catch (err) {
          await loadingMsg.edit({ embeds: [createErrorEmbed(err.message)] });
        }
        return;
      }

      if (cmd === 'search' || cmd === 'поиск') {
        const [sourceToken, ...queryParts] = restTokens;
        const query = queryParts.join(' ').trim();
        if (!sourceToken || !query) {
          await message.reply({
            embeds: [
              createErrorEmbed(
                `Использование: \`${prefix}поиск <sp|yt|sc> <название трека>\``
              ),
            ],
          });
          return;
        }

        const existing = playerManager.get(message.guild.id);
        const { error } = validateVoiceAccess(message.member, message.guild.members.me, existing);
        if (error) {
          await message.reply({ embeds: [createErrorEmbed(error)] });
          return;
        }

        const source = normalizeSource(sourceToken);
        const { platform, tracks, note } = await searchByPlatform(query, source, 5);
        if (!tracks.length) {
          await message.reply({ embeds: [createErrorEmbed(`Ничего не найдено по запросу «${query}».`)] });
          return;
        }

        const payload = buildSearchReply({
          platform,
          query,
          tracks,
          note,
          userId: message.author.id,
          guildId: message.guild.id,
        });
        await message.reply(payload);
        return;
      }

      const player = playerManager.get(message.guild.id);
      const ruControlAliases = {
        пауза: 'pause',
        продолжить: 'resume',
        пропустить: 'skip',
        скип: 'skip',
        стоп: 'stop',
        очередь: 'queue',
        сейчас: 'np',
        громкость: 'volume',
        повтор: 'loop',
        перемешать: 'shuffle',
        перемотка: 'seek',
        удалить: 'remove',
        очистить: 'clear',
      };
      const normalizedCmd = ruControlAliases[cmd] || cmd;

      if (!player) {
        if (['pause', 'resume', 'skip', 's', 'stop', 'queue', 'q', 'np', 'nowplaying', 'volume', 'vol', 'loop', 'shuffle', 'seek', 'remove', 'clear'].includes(normalizedCmd)) {
          await message.reply({ embeds: [createErrorEmbed('Сейчас бот ничего не воспроизводит.')] });
        }
        return;
      }

      if (normalizedCmd === 'queue' || normalizedCmd === 'q') {
        const page = Number.parseInt(argText, 10) || 1;
        const { embed, page: safePage, totalPages } = createQueueEmbed(
          player.currentTrack,
          player.queue,
          player.getState(),
          page
        );
        await message.reply({
          embeds: [embed],
          components: totalPages > 1 ? [buildQueueButtons(safePage, totalPages)] : [],
        });
        return;
      }

      if (normalizedCmd === 'np' || normalizedCmd === 'nowplaying') {
        if (!player.currentTrack) {
          await message.reply({ embeds: [createErrorEmbed('Сейчас ничего не играет.')] });
          return;
        }
        const state = player.getState();
        await message.reply({
          embeds: [createNowPlayingEmbed(player.currentTrack, state)],
          components: [buildPlayerButtons(state)],
        });
        return;
      }

      const controlCommands = new Set([
        'pause',
        'resume',
        'skip',
        's',
        'stop',
        'volume',
        'vol',
        'loop',
        'shuffle',
        'seek',
        'remove',
        'clear',
      ]);
      if (!controlCommands.has(normalizedCmd)) return;

      const { error: voiceErr } = validateVoiceAccess(message.member, message.guild.members.me, player);
      if (voiceErr) {
        await message.reply({ embeds: [createErrorEmbed(voiceErr)] });
        return;
      }

      if (normalizedCmd === 'pause' || normalizedCmd === 'resume') {
        const isPaused = player.togglePause();
        if (isPaused === null) {
          await message.reply({ embeds: [createErrorEmbed('Сейчас ничего не играет.')] });
          return;
        }
        await message.reply({
          embeds: [
            createInfoEmbed(
              isPaused ? '⏸️ Пауза' : '▶️ Продолжено',
              isPaused ? 'Воспроизведение приостановлено.' : 'Воспроизведение возобновлено.'
            ),
          ],
        });
        return;
      }

      if (normalizedCmd === 'skip' || normalizedCmd === 's') {
        const count = Number.parseInt(argText, 10) || 1;
        const skipped = await player.skip(count);
        if (!skipped) {
          await message.reply({ embeds: [createErrorEmbed('Нечего пропускать.')] });
          return;
        }
        await message.reply({
          embeds: [
            createInfoEmbed(
              '⏭️ Пропущено',
              count > 1 ? `Пропущено треков: **${count}**.` : `Пропущен трек: **${formatTrackLine(skipped)}**.`
            ),
          ],
        });
        return;
      }

      if (normalizedCmd === 'stop') {
        playerManager.destroy(message.guild.id);
        await message.reply({
          embeds: [createInfoEmbed('⏹️ Остановлено', 'Воспроизведение остановлено, очередь очищена.')],
        });
        return;
      }

      if (normalizedCmd === 'volume' || normalizedCmd === 'vol') {
        const val = Number.parseInt(argText, 10);
        if (!Number.isFinite(val)) {
          await message.reply({
            embeds: [createInfoEmbed('🔊 Текущая громкость', `Сейчас установлено **${player.volume}%**.`)],
          });
          return;
        }
        const actual = player.setVolume(val);
        await message.reply({ embeds: [createInfoEmbed('🔊 Громкость', `Установлена громкость **${actual}%**.`)] });
        return;
      }

      if (normalizedCmd === 'loop') {
        const modeMap = { off: 'off', track: 'track', queue: 'queue', выкл: 'off', трек: 'track', очередь: 'queue' };
        const actual = player.setLoopMode(modeMap[argText.toLowerCase()]);
        const labels = { off: 'Выключен', track: 'Повтор трека 🔂', queue: 'Повтор очереди 🔁' };
        await message.reply({ embeds: [createInfoEmbed('🔁 Режим повтора', labels[actual])] });
        return;
      }

      if (normalizedCmd === 'shuffle') {
        if (player.queue.length < 2) {
          await message.reply({ embeds: [createErrorEmbed('В очереди меньше 2 треков.')] });
          return;
        }
        const count = player.shuffle();
        await message.reply({ embeds: [createInfoEmbed('🔀 Перемешано', `Перемешано треков: **${count}**.`)] });
        return;
      }

      if (normalizedCmd === 'seek') {
        const seconds = parseTimeToSeconds(argText);
        if (seconds === null) {
          await message.reply({ embeds: [createErrorEmbed(`Использование: \`${prefix}перемотка 1:30\``)] });
          return;
        }
        await player.seek(seconds);
        await message.reply({
          embeds: [createInfoEmbed('⏩ Перемотка', `Перемотано на \`${formatDuration(seconds)}\`.`)],
        });
        return;
      }

      if (normalizedCmd === 'remove') {
        const pos = Number.parseInt(argText, 10);
        const removed = Number.isFinite(pos) ? player.removeAt(pos) : null;
        if (!removed) {
          await message.reply({ embeds: [createErrorEmbed(`В очереди нет трека с номером #${argText || '?'}.`)] });
          return;
        }
        await message.reply({
          embeds: [createInfoEmbed('🗑️ Удалено', `Удалён трек: **${formatTrackLine(removed)}**.`)],
        });
        return;
      }

      if (normalizedCmd === 'clear') {
        const count = player.clearQueue();
        await message.reply({
          embeds: [createInfoEmbed('🧹 Очередь очищена', `Удалено треков: **${count}**.`)],
        });
      }
    } catch (err) {
      console.error('[PrefixCommand] Ошибка:', err);
      await message.reply({ embeds: [createErrorEmbed(err.message || 'Произошла ошибка.')] }).catch(() => {});
    }
  };
}
