# Границы, решённые в спецификации
- 01. Сервер gifts владеет основными таблицами Gift, FreeWishlist, GiftEvent, GiftEventItem, GiftInvitation и GiftPledge, приоритетом, хранением отдельной копии и совместимостью старых броней. Владелец 01 единолично меняет schema.prisma, миграцию подарков и packages/contracts/src/gifts*.ts. Сначала публикует типы для 04. События под /api/v1, вызовы с familyId/childId либо owner cookie. Гостевой токен только из фрагмента, передать server-side в теле, не журналировать. Публичный DTO содержит лишь выделенные поля и агрегаты без чужих долей, секретов и фото-оригинала. Проверять гонки в реальном PostgreSQL.
- 02. webapp/src/features/postcards/index.ts экспортирует редактор и рендер Postcard, список templates, экспорт PNG и QR. Базовый контракт PostcardData { templateId, title, date?, age?, message?, photo?, url?, month?, duration? }, строковые поля кроме month (число), photo локальный url либо dataURL. Общий интерфейс и идентификаторы объявить до интеграции с 03/04. QR локально проверенной библиотекой. Новые зависимости и lock только у 02. Корневые иконки не заменять. Эскизы, каталог и воспроизводимый экспорт на синтетических данных. Для приглашения не использовать управление или одноразовый токен.
- 03. Диалог MAX в modules/max, маршруты и UI симуляции TEST, аналитика и метрики, семья и приглашения, демо. Подключение через существующие previewTools в app.ts. Единственный владелец изменений app.ts, App.tsx, main.tsx и семейных поверхностей. Состояние и метрики в отдельных таблицах миграции MAX, согласовать добавления Prisma с 01. Не заходить в таблицы подарков напрямую. Передать 04 точку входа гостевого события и единый вызов аналитики, без payload с личными данными. Только тестовые входы, никаких реальных сообщений.
- 04. Клиент gifts потребляет контракты 01, компоненты 02 и экспортирует экран события для 03. Включает family/free/guest, редактор, выбор снимка, переходы и совместные покупки. Проверять UX и запросы с раздельными контекстами пользователей. Не менять auth, shell и общие контракты без согласования.
- Интеграция последовательная через Git. Защиты выпуска и исходные проверки неизменны. База 29a4b9bc, TEST api e318b23a, web 2dd116d8, обе базы PROD 85320433. Исторический порядок выпуска ниже заменён действующим AGENTS.md. Никакого PROD.
<!-- autopilot:progress -->
# memoLy — что осталось

Последняя сборка: `.autopilot/2026-11-24-feed-date-period/` — в ленте выбираются год, месяц, диапазон месяцев или день. Сервер применяет период до пагинации.

## Договорились — не пересматривать

- Эталон полноэкранного просмотра — просмотр карусели; одиночное фото и подпись одиночного фото открывают его же (R06, брифинг 2026-11-20).
- Тап без движения по видео запускает его, свайп с кадра видео листает (R05).
- Выпуск по правилам проекта: FULL на итоговом коммите, короткий выпуск фронтенда; перед merge и выкладкой — подтверждение владельца (G01).
- R10: автоматически не объединять MAX и Telegram identities; членства и роли не менять административно.
- R11/G01 прошлой сборки: обновлять только URL меню Telegram на https://app.memoly.ru/; webhook отсутствует; сообщения не отправляются.
- Telegram auth-only использует TELEGRAM_AUTH_BOT_TOKEN; TELEGRAM_ENABLED=false сохраняет выключенный message lifecycle.
- Docker/образы/локальные среды на D; одна задача, одна ветка/PR, один общий выпуск.
- Акварельные альбомы, пять пунктов навигации, AlbumEntry discussions и Owner/Full/Viewer policy сохраняются.
- Recovery/S3/locks и запрет отката БД сохраняются. Legacy recovery pair не меняется.
- Вход не трогать: «вход вообще не трогай, с ним нет проблем» (2026-11-21). Находки ревью о входе на общем телефоне и коде входа через браузер сняты.
- Отдельный уменьшенный вариант `thumb` не делаем: плитки уже грузят превью 720 px, выигрыш только в мелких сетках, а цена — backend и полный выпуск (2026-11-21).


Bun 1.4.0, Node 22, Hono/Prisma и React/Vite. bun install --frozen-lockfile, bun run dev, bun test <путь>, bun run typecheck:backend, bun run typecheck:webapp. Полный набор через bun run verify:local только в подготовленном окружении. Не трогать секреты, релиз, чужой код, Telegram и production.
## Уточнение 03, 04
Экран гостя на TEST открывается через https://test.memoly.ru/api/v1/auth/preview?wishlist#event=TOKEN с переходом на /wishlist. 03 разрешает через wishlistGate только нужные POST /api/v1/free-wishlist/events и /api/v1/free-wishlist/invitation, сохраняет проверки, 04 обрабатывает hash в FreeWishlist. Семейный POST /api/v1/gift-events/{familyId}. Серии birthday-1..8, winter-1..4, birth-1..4, christening-1..2, custom-1..4, family-1..3, memory-1..3 (photo,voice,text), year-1..4 (month 1..12,13=birthday), welcome-1..2, question-1..2. PostcardData {templateId:string,title:string,occasion?:string,date?:string,age?:string,message?:string,photo?:string,url?:string,month?:number,duration?:string}, Postcard({data,format?:'chat'|'story'|'a5'}), PostcardEditor({data,onChange:(data:PostcardData)=>void,series?:string[],onPickFamilyPhoto?:()=>Promise<Blob|null>}), PostcardActions({data}), exportPostcard(data,format?) => Promise<Blob>, exportQr(url,'png'|'svg') => Promise<Blob>, preparePhoto(file:Blob)=>Promise<string> (JPEG dataURL), templates: {id,series,name}[], postcardText(data):string.
03 начинает с независимой логики состояний, метрик и приложения в отдельной копии. Подключение открыток последовательно при интеграции с 02, подключение событий в 04. Свою миграцию 03 делает добавочной, без изменения таблиц 01, интегрируем определения схемы последовательно.
## Уточнение аналитики для 04
webapp/src/features/family/max-metrics.ts экспортирует trackWishlist(event: 'view'|'reserve'|'pledge'|'create'|'publish'|'archive'|'skip'|'decline'|'error', source: 'guest'|'free'|'family' = 'guest'):void. Переход /?max=1 к истории, /wishlist#product= с encodeURIComponent(url) для вставки ссылки. GiftsPage принимает birthdayHint?:{childId:string,date:string,age:number}, onBirthdayHandled?:()=>void, productHint?:{childId:string,url:string}, onProductHandled?:()=>void.
