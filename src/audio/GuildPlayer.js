import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from 'discord.js';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  createAudioPlayer,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import { config } from '../config.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createNowPlayingEmbed,
  formatTrackLine,
} from '../utils/format.js';
import { createTrackAudioResource } from './streamFactory.js';

export function buildPlayerButtons(state) {
  const loopEmoji = state.loopMode === 'track' ? '🔂' : '🔁';
  const loopStyle = state.loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Primary;
  const loopText =
    state.loopMode === 'track'
      ? 'Повтор: Трек'
      : state.loopMode === 'queue'
        ? 'Повтор: Очередь'
        : 'Повтор: Выкл';

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('player:toggle_pause')
      .setEmoji(state.paused ? '▶️' : '⏸️')
      .setLabel(state.paused ? 'Продолжить' : 'Пауза')
      .setStyle(state.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('player:skip')
      .setEmoji('⏭️')
      .setLabel('Пропустить')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('player:shuffle')
      .setEmoji('🔀')
      .setLabel('Перемешать')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(state.queueLength < 2),
    new ButtonBuilder()
      .setCustomId('player:loop')
      .setEmoji(loopEmoji)
      .setLabel(loopText)
      .setStyle(loopStyle),
    new ButtonBuilder()
      .setCustomId('player:stop')
      .setEmoji('⏹️')
      .setLabel('Стоп')
      .setStyle(ButtonStyle.Danger)
  );
}

export class GuildPlayer {
  constructor(guildId, onDestroy) {
    this.guildId = guildId;
    this.onDestroy = onDestroy;

    this.connection = null;
    this.voiceChannelId = null;
    this.textChannel = null;

    this.audioPlayer = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
      },
    });

    this.queue = [];
    this.currentTrack = null;
    this.currentResource = null;
    this.activeCleanup = null;

    this.volume = config.defaultVolume;
    this.loopMode = 'off'; // 'off' | 'track' | 'queue'
    this.paused = false;

    this.playGeneration = 0;
    this.consecutiveErrors = 0;
    this.isTransitioning = false;
    this.isDestroyed = false;

    this.startedAt = 0;
    this.seekOffsetSeconds = 0;
    this.pausedAt = 0;
    this.pausedTotalMs = 0;

    this.idleTimer = null;
    this.aloneTimer = null;
    this.nowPlayingMessage = null;

    this.audioPlayer.on('stateChange', (oldState, newState) => {
      if (oldState.status !== newState.status) {
        console.log(`[AudioPlayer ${this.guildId}] ${oldState.status} -> ${newState.status}`);
      }
    });

    this.audioPlayer.on(AudioPlayerStatus.Idle, () => {
      if (this.isDestroyed || this.isTransitioning) return;
      this.handleTrackFinished();
    });

    this.audioPlayer.on('error', (error) => {
      if (this.isDestroyed) return;
      console.error(`[GuildPlayer ${this.guildId}] Ошибка AudioPlayer:`, error.message);
      this.handlePlaybackFailure(error);
    });
  }

  getState() {
    let currentSeconds = this.seekOffsetSeconds;
    if (this.startedAt > 0) {
      const now = this.paused && this.pausedAt > 0 ? this.pausedAt : Date.now();
      const elapsedMs = Math.max(0, now - this.startedAt - this.pausedTotalMs);
      currentSeconds = this.seekOffsetSeconds + Math.floor(elapsedMs / 1000);
    }

    return {
      volume: this.volume,
      loopMode: this.loopMode,
      paused: this.paused,
      queueLength: this.queue.length,
      currentSeconds,
    };
  }

  async connect(voiceChannel, textChannel) {
    if (textChannel) {
      this.textChannel = textChannel;
    }

    if (
      this.connection &&
      this.voiceChannelId === voiceChannel.id &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      return;
    }

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
    }

    this.voiceChannelId = voiceChannel.id;
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
      daveEncryption: true,
      debug: true,
    });

    this.connection = connection;

    connection.on('debug', (msg) => {
      if (/secret_key|"token"/i.test(msg)) return;
      if (/DAVE|MLS|Transition|Ready|error|fail|UDP|closed/i.test(msg)) {
        console.log(`[VoiceDebug ${this.guildId}] ${msg}`);
      }
    });

    connection.on('stateChange', (oldState, newState) => {
      if (oldState.status !== newState.status) {
        const netState = newState.networking?.state;
        const mode = netState?.connectionData?.encryptionMode || '-';
        const daveVer = netState?.dave?.protocolVersion ?? '-';
        console.log(
          `[Voice ${this.guildId}] ${oldState.status} -> ${newState.status} (mode=${mode}, dave=v${daveVer})`
        );
      }
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.destroy('Отключён от голосового канала.');
      }
    });

    connection.on('error', (err) => {
      console.error(`[Voice ${this.guildId}] Ошибка подключения:`, err.message);
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch (err) {
      this.destroy();
      throw new Error(
        `Не удалось подключиться к голосовому каналу (таймаут). Проверьте права бота на подключение и речь. (${err.message})`
      );
    }

    connection.subscribe(this.audioPlayer);

    const humanMembers = voiceChannel.members?.filter((m) => !m.user?.bot);
    if (humanMembers && humanMembers.size === 0) {
      this.scheduleAloneDisconnect();
    } else {
      this.clearAloneTimer();
    }
  }

  enqueue(tracks, { playNow = false } = {}) {
    this.clearIdleTimer();
    const list = Array.isArray(tracks) ? tracks : [tracks];

    if (playNow) {
      this.queue.unshift(...list);
    } else {
      this.queue.push(...list);
    }

    const shouldStart =
      !this.currentTrack &&
      this.audioPlayer.state.status === AudioPlayerStatus.Idle &&
      !this.isTransitioning;

    if (shouldStart) {
      void this.playNext();
    }

    return {
      startedImmediately: shouldStart,
      queuePosition: shouldStart ? 0 : this.queue.length - list.length + 1,
    };
  }

  cleanupActiveStream() {
    if (this.activeCleanup) {
      try {
        this.activeCleanup();
      } catch {
        // ignore
      }
      this.activeCleanup = null;
    }
    this.currentResource = null;
  }

  async playTrack(track, { seekSeconds = 0, announce = true } = {}) {
    if (this.isDestroyed) return;

    this.clearIdleTimer();
    this.playGeneration += 1;
    const gen = this.playGeneration;

    this.isTransitioning = true;
    this.cleanupActiveStream();
    this.audioPlayer.stop(true);

    this.currentTrack = track;
    this.paused = false;
    this.startedAt = 0;
    this.pausedAt = 0;
    this.pausedTotalMs = 0;
    this.seekOffsetSeconds = Math.max(0, Math.floor(seekSeconds));

    try {
      const created = await createTrackAudioResource(track, {
        seekSeconds,
        volume: this.volume,
      });

      if (this.isDestroyed || gen !== this.playGeneration) {
        created.cleanup();
        return;
      }

      this.activeCleanup = created.cleanup;
      this.currentResource = created.resource;
      this.seekOffsetSeconds = created.seekOffsetSeconds;
      this.startedAt = Date.now();
      this.consecutiveErrors = 0;

      this.audioPlayer.play(created.resource);
      this.isTransitioning = false;

      if (announce) {
        await this.sendNowPlayingMessage();
      }
    } catch (err) {
      if (this.isDestroyed || gen !== this.playGeneration) return;
      this.isTransitioning = false;
      console.error(`[GuildPlayer ${this.guildId}] Не удалось запустить трек "${track.title}":`, err.message);
      await this.handlePlaybackFailure(err);
    }
  }

  async playNext() {
    if (this.isDestroyed) return;

    const nextTrack = this.queue.shift();
    if (!nextTrack) {
      this.currentTrack = null;
      this.cleanupActiveStream();
      this.scheduleIdleDisconnect();
      return;
    }

    await this.playTrack(nextTrack, { seekSeconds: 0, announce: true });
  }

  handleTrackFinished() {
    const finished = this.currentTrack;
    this.cleanupActiveStream();

    if (finished) {
      if (this.loopMode === 'track') {
        void this.playTrack(finished, { seekSeconds: 0, announce: false });
        return;
      }
      if (this.loopMode === 'queue') {
        this.queue.push(finished);
      }
    }

    void this.playNext();
  }

  async handlePlaybackFailure(error) {
    const failedTrack = this.currentTrack;
    this.cleanupActiveStream();
    this.consecutiveErrors += 1;

    if (this.textChannel && failedTrack) {
      await this.textChannel
        .send({
          embeds: [
            createErrorEmbed(
              `Не удалось воспроизвести **${formatTrackLine(failedTrack)}**:\n\`${error.message}\``
            ),
          ],
        })
        .catch(() => {});
    }

    if (this.consecutiveErrors >= 5) {
      this.currentTrack = null;
      this.queue = [];
      if (this.textChannel) {
        await this.textChannel
          .send({
            embeds: [
              createErrorEmbed(
                'Слишком много ошибок подряд (5). Воспроизведение остановлено, очередь очищена.'
              ),
            ],
          })
          .catch(() => {});
      }
      this.scheduleIdleDisconnect();
      return;
    }

    // Move to the next track automatically so a single broken track doesn't stall a playlist
    await this.playNext();
  }

  togglePause() {
    if (!this.currentTrack) return null;

    if (this.paused) {
      const ok = this.audioPlayer.unpause();
      if (ok) {
        this.paused = false;
        this.clearIdleTimer();
        if (this.pausedAt > 0) {
          this.pausedTotalMs += Date.now() - this.pausedAt;
          this.pausedAt = 0;
        }
      }
      return false;
    }

    const ok = this.audioPlayer.pause(true);
    if (ok) {
      this.paused = true;
      this.pausedAt = Date.now();
      this.scheduleIdleDisconnect();
    }
    return true;
  }

  async skip(count = 1) {
    if (!this.currentTrack && this.queue.length === 0) return null;
    const skipped = this.currentTrack;
    const dropExtra = Math.max(0, Math.floor(count) - 1);
    if (dropExtra > 0) {
      this.queue.splice(0, dropExtra);
    }

    // If loopMode is 'track', explicit skip still advances to the next track
    if (this.loopMode === 'queue' && skipped) {
      this.queue.push(skipped);
    }

    await this.playNext();
    return skipped;
  }

  async seek(seconds) {
    if (!this.currentTrack) {
      throw new Error('Сейчас ничего не воспроизводится.');
    }
    if (this.currentTrack.isLive) {
      throw new Error('Нельзя перематывать прямой эфир.');
    }
    if (this.currentTrack.duration && seconds >= this.currentTrack.duration) {
      throw new Error('Указанное время превышает длительность трека.');
    }
    await this.playTrack(this.currentTrack, { seekSeconds: seconds, announce: false });
  }

  setVolume(value) {
    const clamped = Math.min(200, Math.max(0, Math.round(value)));
    this.volume = clamped;
    this.currentResource?.volume?.setVolume(clamped / 100);
    return clamped;
  }

  setLoopMode(mode) {
    const valid = ['off', 'track', 'queue'];
    if (mode && valid.includes(mode)) {
      this.loopMode = mode;
    } else {
      const nextIdx = (valid.indexOf(this.loopMode) + 1) % valid.length;
      this.loopMode = valid[nextIdx];
    }
    return this.loopMode;
  }

  shuffle() {
    for (let i = this.queue.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    }
    return this.queue.length;
  }

  removeAt(oneBasedIndex) {
    const idx = oneBasedIndex - 1;
    if (idx < 0 || idx >= this.queue.length) return null;
    const [removed] = this.queue.splice(idx, 1);
    return removed;
  }

  clearQueue() {
    const count = this.queue.length;
    this.queue = [];
    return count;
  }

  async sendNowPlayingMessage() {
    if (!this.textChannel || !this.currentTrack) return;

    // Disable buttons on previous Now Playing card so old controls stay clean
    if (this.nowPlayingMessage) {
      this.nowPlayingMessage.edit({ components: [] }).catch(() => {});
      this.nowPlayingMessage = null;
    }

    const state = this.getState();
    const embed = createNowPlayingEmbed(this.currentTrack, state);
    const row = buildPlayerButtons(state);

    try {
      this.nowPlayingMessage = await this.textChannel.send({
        embeds: [embed],
        components: [row],
      });
    } catch {
      // Missing permission to send messages in channel
    }
  }

  scheduleIdleDisconnect() {
    this.clearIdleTimer();
    if (config.idleTimeoutSeconds <= 0) return;

    const mins = Math.max(1, Math.round(config.idleTimeoutSeconds / 60));
    this.idleTimer = setTimeout(() => {
      if (this.isDestroyed) return;
      const isIdle = (!this.currentTrack && this.queue.length === 0) || this.paused;
      if (isIdle) {
        this.destroy(`Музыка не играет уже ${mins} мин — выхожу из голосового канала.`);
      }
    }, config.idleTimeoutSeconds * 1000);
    this.idleTimer.unref();
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleAloneDisconnect() {
    if (this.aloneTimer || config.aloneTimeoutSeconds <= 0) return;

    const mins = Math.max(1, Math.round(config.aloneTimeoutSeconds / 60));
    this.aloneTimer = setTimeout(() => {
      this.aloneTimer = null;
      if (this.isDestroyed) return;
      this.destroy(`В голосовом канале никого нет уже ${mins} мин — выхожу.`);
    }, config.aloneTimeoutSeconds * 1000);
    this.aloneTimer.unref();
  }

  clearAloneTimer() {
    if (this.aloneTimer) {
      clearTimeout(this.aloneTimer);
      this.aloneTimer = null;
    }
  }

  destroy(reasonMessage = null) {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.playGeneration += 1;

    this.clearIdleTimer();
    this.clearAloneTimer();
    this.cleanupActiveStream();
    this.queue = [];
    this.currentTrack = null;

    try {
      this.audioPlayer.stop(true);
    } catch {
      // ignore
    }

    if (this.nowPlayingMessage) {
      this.nowPlayingMessage.edit({ components: [] }).catch(() => {});
      this.nowPlayingMessage = null;
    }

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        this.connection.destroy();
      } catch {
        // ignore
      }
    }
    this.connection = null;

    if (reasonMessage && this.textChannel) {
      this.textChannel
        .send({ embeds: [createInfoEmbed('👋 Отключение', reasonMessage)] })
        .catch(() => {});
    }

    this.onDestroy?.(this.guildId);
  }
}
