// IDs are permanent across edits and reordering. Ages are completed months, upper bound exclusive.
export type Season = 'winter' | 'spring' | 'summer' | 'autumn'
type Topic = 'family' | 'detail' | 'play' | 'firsts' | 'ritual' | 'favorites'
export type Prompt = {
  id: string; topic: Topic; text: string; min: number; until: number | null; season: Season | null
}

function prompt(id: string, topic: Topic, text: string, min = 0, until: number | null = null, season: Season | null = null): Prompt {
  return { id, topic, text, min, until, season }
}

// The previous version stored the position of the next question in this exact order.
export const legacyIds = ['nickname', 'first', 'laugh', 'lullaby', 'walk', 'watch', 'morning', 'week', 'smile', 'toy', 'night', 'parents']

export const prompts: readonly Prompt[] = [
  prompt('nickname', 'family', 'Как вы ласково называете малыша дома?', 0, 48),
  prompt('first', 'firsts', 'Что сегодня получилось впервые?'),
  prompt('laugh', 'play', 'От чего вы сегодня вместе смеялись?'),
  prompt('lullaby', 'ritual', 'Какая песенка помогает заснуть?', 0, 72),
  prompt('walk', 'family', 'Чем запомнилась последняя прогулка?'),
  prompt('watch', 'detail', 'Что сейчас больше всего хочется рассматривать?', 0, 24),
  prompt('morning', 'ritual', 'Как проходит ваше утро?'),
  prompt('week', 'family', 'Какой маленький момент этой недели хочется запомнить?'),
  prompt('smile', 'detail', 'Что сегодня вызвало улыбку?'),
  prompt('toy', 'favorites', 'Какая игрушка сейчас самая любимая?', 4, 96),
  prompt('night', 'ritual', 'Как вы прощаетесь перед сном?', 0, 120),
  prompt('parents', 'firsts', 'Чему вы сами научились за этот месяц?'),

  prompt('resemblance', 'detail', 'На кого сейчас похож малыш?', 0, 24),
  prompt('babble', 'firsts', 'Какие звуки малыш любит повторять?', 2, 18),
  prompt('tiny', 'detail', 'Из какой вещички малыш уже вырос?', 0, 24),
  prompt('word', 'play', 'Какое слово малыш произносит по-своему?', 12, 60),
  prompt('myself', 'firsts', 'Что ребёнок теперь хочет делать сам?', 12, 72),
  prompt('take', 'ritual', 'Что малыш обязательно берёт с собой на прогулку?', 12, 60),
  prompt('story', 'favorites', 'Какую сказку ребёнок просит читать снова и снова?', 18, 96),
  prompt('game', 'play', 'Во что вы сегодня играли вместе?', 4, 144),
  prompt('quote', 'detail', 'Что смешного ребёнок недавно сказал?', 18, 216),
  prompt('craft', 'firsts', 'Что ребёнок недавно нарисовал или смастерил?', 24, 144),
  prompt('music', 'favorites', 'Какую песню ребёнок сейчас слушает на повторе?', 60, 216),
  prompt('hobby', 'detail', 'Чем ребёнок сейчас увлечён больше всего?', 72, 216),
  prompt('cook', 'family', 'Что вкусного вы недавно приготовили вместе?', 36, 216),
  prompt('dream', 'favorites', 'О чём сейчас мечтает ребёнок?', 48, 216),

  prompt('winter-photo', 'family', 'Какое зимнее фото с ребёнком у вас самое любимое?', 0, null, 'winter'),
  prompt('spring-walk', 'family', 'Где вы гуляли в первый тёплый день весны?', 0, null, 'spring'),
  prompt('summer-day', 'family', 'Где вы всей семьёй отдыхали этим летом?', 0, null, 'summer'),
  prompt('autumn-find', 'detail', 'Что вы принесли домой с осенней прогулки?', 0, null, 'autumn'),
]
