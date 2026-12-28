import copy from '../../../content/questions.json'

// IDs are permanent across edits and reordering. Ages are completed months, upper bound exclusive.
export type Season = 'winter' | 'spring' | 'summer' | 'autumn'
type Topic = 'family' | 'detail' | 'play' | 'firsts' | 'ritual' | 'favorites'
export type Prompt = {
  id: string; topic: Topic; text: string; hint: string; min: number; until: number | null; season: Season | null
}

function prompt(id: keyof typeof copy, topic: Topic, min = 0, until: number | null = null, season: Season | null = null): Prompt {
  const { question: text, hint } = copy[id]
  return { id, topic, text, hint, min, until, season }
}

// The previous version stored the position of the next question in this exact order.
export const legacyIds = ['nickname', 'first', 'laugh', 'lullaby', 'walk', 'watch', 'morning', 'week', 'smile', 'toy', 'night', 'parents']

export const prompts: readonly Prompt[] = [
  prompt('nickname', 'family', 0, 48),
  prompt('first', 'firsts'),
  prompt('laugh', 'play'),
  prompt('lullaby', 'ritual', 0, 72),
  prompt('walk', 'family'),
  prompt('watch', 'detail', 0, 24),
  prompt('morning', 'ritual'),
  prompt('week', 'family'),
  prompt('smile', 'detail'),
  prompt('toy', 'favorites', 4, 96),
  prompt('night', 'ritual', 0, 120),
  prompt('parents', 'firsts'),

  prompt('resemblance', 'detail', 0, 24),
  prompt('babble', 'firsts', 2, 18),
  prompt('tiny', 'detail', 0, 24),
  prompt('word', 'play', 12, 60),
  prompt('myself', 'firsts', 12, 72),
  prompt('take', 'ritual', 12, 60),
  prompt('story', 'favorites', 18, 96),
  prompt('game', 'play', 4, 144),
  prompt('quote', 'detail', 18, 216),
  prompt('craft', 'firsts', 24, 144),
  prompt('music', 'favorites', 60, 216),
  prompt('hobby', 'detail', 72, 216),
  prompt('cook', 'family', 36, 216),
  prompt('dream', 'favorites', 48, 216),

  prompt('winter-photo', 'family', 0, null, 'winter'),
  prompt('spring-walk', 'family', 0, null, 'spring'),
  prompt('summer-day', 'family', 0, null, 'summer'),
  prompt('autumn-find', 'detail', 0, null, 'autumn'),
]
