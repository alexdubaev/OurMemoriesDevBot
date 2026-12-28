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

type Layout = 'top' | 'bottom' | 'invitation'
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

function invitation(id: string, name: string, type: Type, ink: string, accent: string) {
  return design(id, name, 'invitation', type, '#fff9ee', ink, accent)
}

export const templates = [
  invitation('birthday-1', 'Полёт за облака', 'round', '#334362', '#9c3d53'),
  invitation('birthday-2', 'Сахарная карусель', 'italic', '#62334d', '#a34037'),
  invitation('birthday-3', 'Сладкий пилот', 'heavy', '#214563', '#a6412b'),
  invitation('birthday-4', 'Чаепитие в облаках', 'serif', '#573845', '#805126'),
  invitation('birthday-5', 'До Луны и обратно', 'round', '#323970', '#69428a'),
  invitation('birthday-6', 'Зефирный замок', 'italic', '#623564', '#a63460'),
  invitation('birthday-7', 'Парад динозавров', 'heavy', '#234d42', '#984224'),
  invitation('birthday-8', 'Кораблик мечты', 'round', '#2a4366', '#1d666d'),
  invitation('winter-1', 'Снежный экспресс', 'heavy', '#18465a', '#a12f36'),
  invitation('winter-2', 'Снежный шар', 'italic', '#3d4377', '#326679'),
  invitation('winter-3', 'Почта Деда Мороза', 'serif', '#2b4947', '#9d3437'),
  invitation('winter-4', 'Пряничная ёлка', 'round', '#603829', '#21644c'),
  invitation('birth-1', 'Колыбельная', 'italic', '#483d6e', '#905071'),
  invitation('birth-2', 'Первая улыбка', 'round', '#624253', '#9f3c51'),
  invitation('birth-3', 'Китёнок', 'heavy', '#274767', '#256271'),
  invitation('birth-4', 'Аист с подарком', 'serif', '#354c59', '#92522a'),
  invitation('christening-1', 'Белое крыло', 'serif', '#345266', '#7b592d'),
  invitation('christening-2', 'Светлый день', 'italic', '#60414b', '#85562c'),
  invitation('custom-1', 'Облако сладкой ваты', 'round', '#543b65', '#a23c57'),
  invitation('custom-2', 'Сюрприз', 'heavy', '#2c4951', '#9c3a3b'),
  invitation('custom-3', 'Воздушный змей', 'round', '#20536a', '#954621'),
  invitation('custom-4', 'Мороженое с собой', 'heavy', '#604339', '#a1395c'),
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
