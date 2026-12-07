import { SlashCommandBuilder } from 'discord.js';

const SOURCE_CHOICES = [
  { name: 'YouTube', value: 'youtube' },
  { name: 'Spotify', value: 'spotify' },
  { name: 'SoundCloud', value: 'soundcloud' },
];

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('play')
    .setNameLocalizations({ ru: 'играть' })
    .setDescription('Воспроизвести ссылку (медиафайл/трек/плейлист) или найти трек по названию')
    .addStringOption((opt) =>
      opt
        .setName('query')
        .setNameLocalizations({ ru: 'запрос' })
        .setDescription('Ссылка (YouTube, Spotify, SoundCloud, TikTok, прямой файл) или название')
        .setAutocomplete(true)
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('source')
        .setNameLocalizations({ ru: 'площадка' })
        .setDescription('Платформа для поиска по названию (по умолчанию YouTube)')
        .addChoices(...SOURCE_CHOICES)
        .setRequired(false)
    )
    .addAttachmentOption((opt) =>
      opt
        .setName('file')
        .setNameLocalizations({ ru: 'файл' })
        .setDescription('Прикрепите аудио- или видеофайл напрямую')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('search')
    .setNameLocalizations({ ru: 'поиск' })
    .setDescription('Поиск трека по названию с выбором из результатов')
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
        .setNameLocalizations({ ru: 'запрос' })
        .setDescription('Название трека или исполнитель')
        .setAutocomplete(true)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('pause')
    .setNameLocalizations({ ru: 'пауза' })
    .setDescription('Поставить воспроизведение на паузу или продолжить'),

  new SlashCommandBuilder()
    .setName('skip')
    .setNameLocalizations({ ru: 'пропустить' })
    .setDescription('Пропустить текущий трек (или несколько)')
    .addIntegerOption((opt) =>
      opt
        .setName('count')
        .setNameLocalizations({ ru: 'количество' })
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
    .setDescription('Показать текущую очередь воспроизведения')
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
    .setDescription('Показать информацию о текущем треке и прогресс'),

  new SlashCommandBuilder()
    .setName('volume')
    .setNameLocalizations({ ru: 'громкость' })
    .setDescription('Установить громкость (от 0 до 200%)')
    .addIntegerOption((opt) =>
      opt
        .setName('level')
        .setNameLocalizations({ ru: 'уровень' })
        .setDescription('Уровень громкости (%)')
        .setMinValue(0)
        .setMaxValue(200)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('loop')
    .setNameLocalizations({ ru: 'повтор' })
    .setDescription('Установить режим повтора')
    .addStringOption((opt) =>
      opt
        .setName('mode')
        .setNameLocalizations({ ru: 'режим' })
        .setDescription('Режим повтора')
        .addChoices(
          { name: 'Выкл', value: 'off' },
          { name: 'Текущий трек', value: 'track' },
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
    .setDescription('Перемотать текущий трек (например: 1:30 или 90)')
    .addStringOption((opt) =>
      opt
        .setName('time')
        .setNameLocalizations({ ru: 'время' })
        .setDescription('Время в формате мм:сс, чч:мм:сс или в секундах')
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
        .setDescription('Номер трека в очереди (из /очередь)')
        .setMinValue(1)
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('clear')
    .setNameLocalizations({ ru: 'очистить' })
    .setDescription('Очистить очередь (оставив текущий трек)'),

  new SlashCommandBuilder()
    .setName('help')
    .setNameLocalizations({ ru: 'помощь' })
    .setDescription('Список команд и поддерживаемых платформ'),
];

export function getSlashCommandsJson() {
  return slashCommands.map((cmd) => cmd.toJSON());
}
