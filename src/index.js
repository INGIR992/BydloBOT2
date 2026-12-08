import { ActivityType, Client, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import { generateDependencyReport } from '@discordjs/voice';
import { config, validateStartupConfig } from './config.js';
import { ensureYtDlp } from './utils/ytdlp.js';
import { PlayerManager } from './audio/PlayerManager.js';
import { getSlashCommandsJson } from './bot/commands.js';
import { createInteractionHandler } from './bot/interactionHandler.js';
import { createMessageHandler } from './bot/messageHandler.js';

async function registerSlashCommands(client) {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = getSlashCommandsJson();

  if (config.discordGuildId) {
    // Clear global commands and register cleanly on the target guild
    await rest.put(Routes.applicationCommands(client.user.id), { body: [] });
    await rest.put(Routes.applicationGuildCommands(client.user.id, config.discordGuildId), { body });
    console.log(`[Commands] Очищены старые команды; зарегистрировано ${body.length} slash-команд для сервера ${config.discordGuildId}.`);
  } else {
    // Clear any stale guild-specific slash commands left over from previous bots on every server
    for (const guild of client.guilds.cache.values()) {
      try {
        await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: [] });
        console.log(`[Commands] Очищены старые локальные команды на сервере "${guild.name}" (${guild.id}).`);
      } catch (err) {
        console.warn(`[Commands] Не удалось очистить локальные команды на сервере ${guild.id}: ${err.message}`);
      }
    }
    await rest.put(Routes.applicationCommands(client.user.id), { body });
    console.log(`[Commands] Зарегистрировано ${body.length} глобальных slash-команд.`);
  }
}

function createBotClient(playerManager, { withMessageContent }) {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (withMessageContent) {
    intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  }

  const client = new Client({ intents });

  client.once(Events.ClientReady, async (readyClient) => {
    const modeLabel = withMessageContent ? 'slash + префикс (!)' : 'только slash (/)';
    console.log(
      `[Bot] Авторизован как ${readyClient.user.tag} (ID: ${readyClient.user.id}, серверов: ${readyClient.guilds.cache.size}, режим: ${modeLabel})`
    );
    const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${readyClient.user.id}&permissions=3165184&scope=bot%20applications.commands`;
    console.log(`[Bot] Ссылка для приглашения на сервер: ${inviteUrl}`);
    readyClient.user.setActivity({
      name: '🎵 /play — включить музыку',
      type: ActivityType.Custom,
    });

    try {
      await registerSlashCommands(readyClient);
    } catch (err) {
      console.error('[Commands] Ошибка регистрации slash-команд:', err.message);
    }
  });

  client.on(Events.InteractionCreate, createInteractionHandler(playerManager));
  if (withMessageContent) {
    client.on(Events.MessageCreate, createMessageHandler(playerManager));
  }

  client.on(Events.GuildCreate, async (guild) => {
    if (!config.discordGuildId && client.user) {
      try {
        const rest = new REST({ version: '10' }).setToken(config.discordToken);
        await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: [] });
        console.log(`[Commands] Очищены старые локальные команды на новом сервере "${guild.name}" (${guild.id}).`);
      } catch {
        // ignore
      }
    }
  });

  // Auto-disconnect after 10 min if everyone leaves the voice channel (even if music is playing)
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const guildId = oldState.guild.id;
    const player = playerManager.get(guildId);
    if (!player || !player.voiceChannelId) return;

    if (oldState.id === client.user?.id) {
      if (!newState.channelId) {
        playerManager.destroy(guildId);
        return;
      }
      if (newState.channelId !== player.voiceChannelId) {
        player.voiceChannelId = newState.channelId;
      }
    }

    const channel = oldState.guild.channels.cache.get(player.voiceChannelId);
    if (!channel || !('members' in channel)) return;

    const humanMembers = channel.members.filter((m) => !m.user.bot);
    if (humanMembers.size === 0) {
      player.scheduleAloneDisconnect();
    } else {
      player.clearAloneTimer();
    }
  });

  return client;
}

async function main() {
  validateStartupConfig();

  console.log('[Startup] Проверка голосовых зависимостей (@discordjs/voice + DAVE E2EE):');
  console.log(generateDependencyReport());

  try {
    const ytdlpBin = await ensureYtDlp({ autoDownload: true });
    console.log(`[Startup] yt-dlp готов: ${ytdlpBin}`);
  } catch (err) {
    console.warn(`[Startup] Внимание: не удалось подготовить yt-dlp (${err.message}). Выполните "npm run setup:ytdlp".`);
  }

  console.log(
    `[Startup] Интеграции: Spotify API=${config.spotifyClientId && config.spotifyClientSecret ? 'ON' : 'Embed/Fallback'}`
  );

  const playerManager = new PlayerManager();
  let client = createBotClient(playerManager, { withMessageContent: config.enablePrefixCommands });

  const shutdown = (signal) => {
    console.log(`\n[Shutdown] Получен сигнал ${signal}, завершаю работу...`);
    playerManager.destroyAll();
    client.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await client.login(config.discordToken);
  } catch (err) {
    if (config.enablePrefixCommands && String(err.message).includes('Used disallowed intents')) {
      console.warn(
        '[Startup] Внимание: у бота в Discord Portal выключен "Message Content Intent". ' +
          'Переключаюсь в режим только slash-команд (/play, /search и т.д.). ' +
          'Чтобы заработали и текстовые команды (!play, !yt, !sp, !sc), включите "Message Content Intent" в Discord Developer Portal.'
      );
      client.destroy();
      client = createBotClient(playerManager, { withMessageContent: false });
      await client.login(config.discordToken);
      return;
    }
    throw err;
  }
}

main().catch((err) => {
  console.error('[Fatal]', err.message || err);
  process.exit(1);
});
