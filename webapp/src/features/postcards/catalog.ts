export interface PostcardData {
  templateId: string
  title: string
  occasion?: string
  date?: string
  age?: string
  message?: string
  photo?: string
  url?: string
  month?: number
  duration?: string
}

export const seriesNames: Record<string, string> = {
  birthday: 'День рождения', winter: 'Новый год', birth: 'Рождение ребёнка', christening: 'Крестины',
  custom: 'Свой повод', family: 'Семейный архив', memory: 'Первое воспоминание', year: 'Первый год',
  welcome: 'Знакомство', question: 'Маленькие вопросы',
}

type Layout = 'portrait' | 'spread' | 'banner' | 'cutout' | 'page' | 'ticket'
type Type = 'round' | 'heavy' | 'serif' | 'italic'
export interface Template {
  id: string
  series: string
  name: string
  paper: string
  ink: string
  accent: string
  layout: Layout
  type: Type
}

function design(id: string, name: string, layout: Layout, type: Type, paper: string, ink: string, accent: string): Template {
  return { id, series: id.split('-')[0], name, layout, type, paper, ink, accent }
}

export const templates = [
  design('birthday-1', 'Бумажный театр', 'portrait', 'round', '#fff4df', '#233e45', '#b13e2b'),
  design('birthday-2', 'Большая цифра', 'spread', 'heavy', '#ffdb68', '#351836', '#943322'),
  design('birthday-3', 'Литеры', 'cutout', 'heavy', '#a4352b', '#fff5db', '#ffe48c'),
  design('birthday-4', 'Акварельный сад', 'banner', 'italic', '#fff9ee', '#274b40', '#9d3548'),
  design('birthday-5', 'Экспедиция', 'page', 'heavy', '#192449', '#fff3da', '#9de3df'),
  design('birthday-6', 'Фотополоска', 'ticket', 'round', '#202925', '#fffdf1', '#ffca76'),
  design('birthday-7', 'Афиша', 'banner', 'serif', '#c4e0fa', '#182d69', '#932b2d'),
  design('birthday-8', 'Карта сокровищ', 'page', 'italic', '#f7e6be', '#303c36', '#953825'),
  design('winter-1', 'Зимнее окно', 'portrait', 'serif', '#e3efec', '#153c39', '#9a3828'),
  design('winter-2', 'Бумажная деревня', 'cutout', 'round', '#284971', '#fffbef', '#ffd38f'),
  design('winter-3', 'Новогодняя почта', 'ticket', 'heavy', '#fff3dd', '#842928', '#305947'),
  design('winter-4', 'Тёплый вечер', 'spread', 'italic', '#612b30', '#fff2de', '#fcd092'),
  design('birth-1', 'Первая страница', 'page', 'serif', '#fff6e8', '#393747', '#805245'),
  design('birth-2', 'Вышивка', 'portrait', 'round', '#e7edd8', '#304f44', '#7a4737'),
  design('birth-3', 'Созвездие', 'cutout', 'italic', '#333354', '#fff7de', '#f5cb92'),
  design('birth-4', 'Ладошка', 'spread', 'heavy', '#f8ddd4', '#552930', '#87422e'),
  design('christening-1', 'Оливковые ветви', 'banner', 'italic', '#f5f4dd', '#394737', '#75552f'),
  design('christening-2', 'Книжная графика', 'page', 'serif', '#f2eee4', '#293f59', '#795032'),
  design('custom-1', 'Галерея', 'page', 'round', '#f6f2e9', '#213835', '#7b502b'),
  design('custom-2', 'Подарок', 'portrait', 'serif', '#e7efdf', '#184337', '#9f402f'),
  design('custom-3', 'Коллаж', 'spread', 'heavy', '#e3d8fa', '#352961', '#79366c'),
  design('custom-4', 'Праздник от руки', 'banner', 'round', '#ffe1a0', '#343150', '#9e382a'),
  design('family-1', 'Семейное письмо', 'ticket', 'italic', '#fff4df', '#3d443d', '#98452f'),
  design('family-2', 'Раскрытый альбом', 'portrait', 'serif', '#493b34', '#fff2d6', '#ffd097'),
  design('family-3', 'Поколения', 'spread', 'round', '#e2efe9', '#21483b', '#825526'),
  design('memory-1', 'С подписью', 'page', 'italic', '#f7f2e9', '#2f3c3b', '#805433'),
  design('memory-2', 'Голос', 'cutout', 'round', '#2c4050', '#fff6e8', '#ffcb8d'),
  design('memory-3', 'Из дневника', 'banner', 'serif', '#f5e5cf', '#492f28', '#8e392a'),
  design('year-1', 'Лента времени', 'ticket', 'heavy', '#d2ebe8', '#214452', '#893822'),
  design('year-2', 'Календарь', 'spread', 'serif', '#ffedca', '#462e29', '#922b2b'),
  design('year-3', 'Два кадра', 'page', 'round', '#433e65', '#fff6df', '#ffd596'),
  design('year-4', 'На воздушном шаре', 'portrait', 'italic', '#d6e8f5', '#213450', '#8b3c2b'),
  design('welcome-1', 'Открытая дверь', 'portrait', 'heavy', '#ffddba', '#273c33', '#983224'),
  design('welcome-2', 'Начало пути', 'cutout', 'serif', '#204957', '#fff7e7', '#ffe195'),
  design('question-1', 'Блокнот', 'banner', 'round', '#fff5d8', '#33453a', '#8d402c'),
  design('question-2', 'Две птицы', 'page', 'italic', '#f8dedb', '#482e44', '#863546'),
]

export function getTemplate(id: string) {
  return templates.find((item) => item.id === id) ?? templates.find((item) => item.id === 'custom-2')!
}
