import { SlashCommandBuilder } from 'discord.js';

const SOURCE_CHOICES = [
  { name: 'YouTube', value: 'youtube' },
  { name: 'Spotify', value: 'spotify' },
  { name: 'SoundCloud', value: 'soundcloud' },
];

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Включить трек, плейлист или файл по ссылке / названию')
    .addStringOption((opt) =>
      opt
        .setName('query')
        .setNameLocalizations({ ru: 'трек' })
        .setDescription('Название трека или ссылка (YouTube, Spotify, SoundCloud, TikTok, файл)')
        .setAutocomplete(true)
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('source')
        .setNameLocalizations({ ru: 'площадка' })
        .setDescription('Где искать по названию (по умолчанию YouTube)')
        .addChoices(...SOURCE_CHOICES)
        .setRequired(false)
    )
    .addAttachmentOption((opt) =>
      opt
        .setName('file')
        .setNameLocalizations({ ru: 'файл' })
        .setDescription('Прикрепить аудио- или видеофайл с устройства')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('search')
    .setNameLocalizations({ ru: 'поиск' })
    .setDescription('Найти трек по названию и выбрать из списка')
    .addStringOption((opt) =>
      opt
        .setName('source')
        .setNameLocalizations({ ru: 'площадка' })
        .setDescription('Где искать')
        .addChoices(...SOURCE_CHOICES)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('query')
        .setNameLocalizations({ ru: 'трек' })
        .setDescription('Название трека или исполнитель')
        .setAutocomplete(true)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('pause')
    .setNameLocalizations({ ru: 'пауза' })
    .setDescription('Поставить на паузу или продолжить'),

  new SlashCommandBuilder()
    .setName('skip')
    .setNameLocalizations({ ru: 'пропустить' })
    .setDescription('Пропустить текущий трек (или несколько)')
    .addIntegerOption((opt) =>
      opt
        .setName('count')
        .setNameLocalizations({ ru: 'сколько' })
        .setDescription('Сколько треков пропустить (по умолчанию 1)')
        .setMinValue(1)
        .setMaxValue(50)
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('stop')
    .setNameLocalizations({ ru: 'стоп' })
    .setDescription('Остановить музыку, очистить очередь и выйти из канала'),

  new SlashCommandBuilder()
    .setName('queue')
    .setNameLocalizations({ ru: 'очередь' })
    .setDescription('Показать очередь треков')
    .addIntegerOption((opt) =>
      opt
        .setName('page')
        .setNameLocalizations({ ru: 'страница' })
        .setDescription('Номер страницы')
        .setMinValue(1)
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('nowplaying')
    .setNameLocalizations({ ru: 'сейчас' })
    .setDescription('Показать, что сейчас играет'),

  new SlashCommandBuilder()
    .setName('volume')
    .setNameLocalizations({ ru: 'громкость' })
    .setDescription('Изменить громкость (от 0 до 200%)')
    .addIntegerOption((opt) =>
      opt
        .setName('level')
        .setNameLocalizations({ ru: 'уровень' })
        .setDescription('Громкость в процентах (0–200)')
        .setMinValue(0)
        .setMaxValue(200)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('loop')
    .setNameLocalizations({ ru: 'повтор' })
    .setDescription('Включить или выключить повтор')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setNameLocalizations({ ru: 'режим' })
        .setDescription('Что повторять')
        .addChoices(
          { name: 'Выключен', value: 'off' },
          { name: 'Один трек', value: 'track' },
          { name: 'Вся очередь', value: 'queue' }
        )
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('shuffle')
    .setNameLocalizations({ ru: 'перемешать' })
    .setDescription('Перемешать треки в очереди'),

  new SlashCommandBuilder()
    .setName('seek')
    .setNameLocalizations({ ru: 'перемотка' })
    .setDescription('Перемотать текущий трек (например 1:30 или 90)')
    .addStringOption((opt) =>
      opt
        .setName('time')
        .setNameLocalizations({ ru: 'время' })
        .setDescription('Куда перемотать (мм:сс, чч:мм:сс или секунды)')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('remove')
    .setNameLocalizations({ ru: 'удалить' })
    .setDescription('Удалить трек из очереди по номеру')
    .addIntegerOption((opt) =>
      opt
        .setName('position')
        .setNameLocalizations({ ru: 'номер' })
        .setDescription('Номер трека в очереди (смотри в /очередь)')
        .setMinValue(1)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('clear')
    .setNameLocalizations({ ru: 'очистить' })
    .setDescription('Очистить очередь (текущий трек останется играть)'),

  new SlashCommandBuilder()
    .setName('help')
    .setNameLocalizations({ ru: 'помощь' })
    .setDescription('Список всех команд бота'),
];

export function getSlashCommandsJson() {
  return slashCommands.map((cmd) => cmd.toJSON());
}
