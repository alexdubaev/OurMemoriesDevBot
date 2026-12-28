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

type Layout = 'top' | 'bottom' | 'left' | 'center'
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
  design('birthday-1', 'Бумажный театр', 'bottom', 'italic', '#fcebd5', '#542b21', '#8d231a'),
  design('birthday-2', 'Вишнёвая лента', 'top', 'heavy', '#f7d8c6', '#74172b', '#8b251c'),
  design('birthday-3', 'Бумажный карнавал', 'bottom', 'heavy', '#ffd565', '#322973', '#7d2314'),
  design('birthday-4', 'Медвежонок с тортом', 'left', 'serif', '#fff4df', '#513329', '#af2f1e'),
  design('birthday-5', 'Экспедиция', 'left', 'heavy', '#001332', '#fff1cf', '#ffd390'),
  design('birthday-6', 'Летняя фотополоска', 'bottom', 'round', '#fdf0dc', '#183b32', '#883b2e'),
  design('birthday-7', 'Цирковая афиша', 'top', 'serif', '#ffefca', '#172956', '#943525'),
  design('birthday-8', 'Карта сокровищ', 'top', 'italic', '#f7e6be', '#303c36', '#953825'),
  design('winter-1', 'Зимнее окно', 'bottom', 'serif', '#e3efec', '#153c39', '#9a3828'),
  design('winter-2', 'Бумажная деревня', 'top', 'round', '#284971', '#fffbef', '#ffd38f'),
  design('winter-3', 'Новогодняя почта', 'bottom', 'heavy', '#fff3dd', '#842928', '#305947'),
  design('winter-4', 'Тёплый вечер', 'top', 'italic', '#612b30', '#fff2de', '#fcd092'),
  design('birth-1', 'Первая страница', 'top', 'serif', '#fff6e8', '#393747', '#805245'),
  design('birth-2', 'Вышитый зайчонок', 'bottom', 'round', '#e7edd8', '#304f44', '#7a4737'),
  design('birth-3', 'Звёздный кит', 'top', 'italic', '#333354', '#fff7de', '#f5cb92'),
  design('birth-4', 'Ладошка', 'bottom', 'heavy', '#f8ddd4', '#552930', '#87422e'),
  design('christening-1', 'Белые пионы', 'top', 'italic', '#f5f4dd', '#394737', '#75552f'),
  design('christening-2', 'Лебединое озеро', 'bottom', 'serif', '#f2eee4', '#293f59', '#795032'),
  design('custom-1', 'Галерея', 'top', 'round', '#f6f2e9', '#213835', '#7b502b'),
  design('custom-2', 'Подарок', 'bottom', 'serif', '#e7efdf', '#184337', '#9f402f'),
  design('custom-3', 'Коллаж', 'bottom', 'heavy', '#e3d8fa', '#352961', '#79366c'),
  design('custom-4', 'Праздник от руки', 'top', 'round', '#ffe1a0', '#343150', '#9e382a'),
  design('family-1', 'Семейное письмо', 'bottom', 'italic', '#fff4df', '#3d443d', '#98452f'),
  design('family-2', 'Раскрытый альбом', 'top', 'serif', '#493b34', '#fff2d6', '#ffd097'),
  design('family-3', 'Семейная яблоня', 'bottom', 'round', '#e2efe9', '#21483b', '#825526'),
  design('memory-1', 'С подписью', 'top', 'italic', '#f7f2e9', '#2f3c3b', '#805433'),
  design('memory-2', 'Голос', 'bottom', 'round', '#2c4050', '#fff6e8', '#ffcb8d'),
  design('memory-3', 'Из дневника', 'top', 'serif', '#f5e5cf', '#492f28', '#8e392a'),
  design('year-1', 'Паровозик времени', 'bottom', 'heavy', '#d2ebe8', '#214452', '#893822'),
  design('year-2', 'Календарь', 'top', 'serif', '#ffedca', '#462e29', '#922b2b'),
  design('year-3', 'Два котёнка', 'bottom', 'round', '#433e65', '#fff6df', '#ffd596'),
  design('year-4', 'На воздушном шаре', 'top', 'italic', '#d6e8f5', '#213450', '#8b3c2b'),
  design('welcome-1', 'Калитка в саду', 'bottom', 'heavy', '#ffddba', '#273c33', '#983224'),
  design('welcome-2', 'Начало пути', 'top', 'serif', '#204957', '#fff7e7', '#ffe195'),
  design('question-1', 'Блокнот', 'top', 'round', '#fff5d8', '#33453a', '#8d402c'),
  design('question-2', 'Две птицы', 'bottom', 'italic', '#f8dedb', '#482e44', '#863546'),
]

export function getTemplate(id: string) {
  return templates.find((item) => item.id === id) ?? templates.find((item) => item.id === 'custom-2')!
}
