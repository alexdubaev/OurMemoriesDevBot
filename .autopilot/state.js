window.STATE =
{
  "version": 2,
  "slug": "memoly-cinema",
  "dir": "2026-12-29-memoly-cinema--wip",
  "title": "memoLy Cinema · только TEST",
  "mode": "semi",
  "depth": "normal",
  "tier": "T2",
  "briefFile": "2026-12-29-brief.md",
  "memoryFile": "AGENTS.md",
  "memoryOwner": "autopilot",
  "skillDir": "C:\\Users\\Alexandr\\.codex\\skills\\autopilot",
  "baseCommit": "4529ff11",
  "startedAt": "2026-12-29T10:15:30+03:00",
  "updatedAt": "2026-12-29T10:32:18+03:00",
  "finishedAt": null,
  "stages": [
    {
      "id": "preflight",
      "status": "done",
      "startedAt": "2026-12-29T10:15:30+03:00",
      "finishedAt": "2026-12-29T10:15:44+03:00"
    },
    {
      "id": "manifest",
      "status": "done",
      "startedAt": "2026-12-29T10:15:44+03:00",
      "finishedAt": "2026-12-29T10:16:44+03:00"
    },
    {
      "id": "briefing",
      "status": "done",
      "startedAt": "2026-12-29T10:16:44+03:00",
      "finishedAt": "2026-12-29T10:18:10+03:00"
    },
    {
      "id": "spec",
      "status": "done",
      "startedAt": "2026-12-29T10:18:10+03:00",
      "finishedAt": "2026-12-29T10:21:55+03:00"
    },
    {
      "id": "plan",
      "status": "done",
      "startedAt": "2026-12-29T10:21:55+03:00",
      "finishedAt": "2026-12-29T10:23:29+03:00"
    },
    {
      "id": "build",
      "status": "active",
      "startedAt": "2026-12-29T10:23:29+03:00"
    },
    {
      "id": "review",
      "status": "pending"
    },
    {
      "id": "final",
      "status": "pending"
    }
  ],
  "requirements": {
    "total": 79,
    "done": 0,
    "inTicket": 79,
    "inSpec": 0,
    "placeholder": 0,
    "deferred": 0,
    "dropped": 0
  },
  "tickets": [
    {
      "id": "01",
      "title": "Общая тема, компоненты, лента и альбомы",
      "requirements": [
        "G05",
        "G06",
        "G03",
        "G04",
        "R01",
        "R02",
        "R03",
        "R04",
        "R05",
        "R06",
        "R07",
        "R08",
        "R09",
        "R15",
        "R16",
        "R17",
        "R18",
        "R19",
        "R20",
        "R21",
        "R22",
        "R23",
        "R37",
        "R38",
        "R39",
        "R40",
        "R41",
        "R68",
        "R69"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "webapp/src/styles/",
        "webapp/src/components/",
        "webapp/src/stories/",
        "webapp/src/features/feed/",
        "webapp/src/features/albums/",
        "docs/design/"
      ],
      "review": "да — фундамент",
      "model": "сильная",
      "status": "in-progress",
      "startedAt": "2026-12-29T10:23:30+03:00",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "02",
      "title": "Карусель, открытки и праздник",
      "requirements": [
        "R24",
        "R25",
        "R26",
        "R27",
        "R28",
        "R29",
        "R30",
        "R31",
        "R32",
        "R33",
        "R34",
        "R35",
        "R36"
      ],
      "blockedBy": [
        "01"
      ],
      "wave": 2,
      "zone": [
        "webapp/src/features/gifts/",
        "webapp/src/features/postcards/",
        "webapp/e2e/gifts.spec.ts"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "03",
      "title": "Цвет аккаунта и личная диагностика",
      "requirements": [
        "R11",
        "R12",
        "R13",
        "R14",
        "R58",
        "R59",
        "R60"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "backend/src/modules/users/",
        "backend/src/app.ts",
        "packages/contracts/src/users.ts",
        "webapp/src/features/theme/",
        "webapp/src/platform/diagnostics/",
        "webapp/src/features/app/"
      ],
      "review": "да — защита данных",
      "model": "сильная",
      "status": "in-progress",
      "startedAt": "2026-12-29T10:28:23+03:00",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "04",
      "title": "Семья, редактирование фото и настройки",
      "requirements": [
        "G02",
        "R10",
        "R42",
        "R43",
        "R44",
        "R45",
        "R46",
        "R47",
        "R48",
        "R49",
        "R50",
        "R51",
        "R52",
        "R53",
        "R54",
        "R55",
        "R56",
        "R57"
      ],
      "blockedBy": [
        "01",
        "03",
        "07"
      ],
      "wave": 3,
      "zone": [
        "webapp/src/features/avatar/",
        "webapp/src/features/family/",
        "webapp/src/features/memoly-ui/",
        "webapp/src/platform/app-zoom.ts"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "05",
      "title": "Семейное приглашение и первый вход",
      "requirements": [
        "G01",
        "R61",
        "R62",
        "R63",
        "R64",
        "R65",
        "R66",
        "R67"
      ],
      "blockedBy": [
        "01",
        "03"
      ],
      "wave": 3,
      "zone": [
        "webapp/src/App.tsx",
        "webapp/src/features/welcome/",
        "webapp/src/features/auth/"
      ],
      "review": "да — вход",
      "model": "сильная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "06",
      "title": "Проверки Cinema и передача на TEST",
      "requirements": [
        "G05",
        "G06",
        "G01",
        "G02",
        "G03",
        "G04",
        "R70",
        "R71",
        "R72",
        "R73"
      ],
      "blockedBy": [
        "02",
        "04",
        "05"
      ],
      "wave": 4,
      "zone": [
        "webapp/e2e/",
        "docs/design/cinema/"
      ],
      "review": "нет",
      "model": "обычная",
      "status": "pending",
      "retries": 0,
      "repairs": 0
    },
    {
      "id": "07",
      "title": "Отзывное разрешение на общее фото",
      "requirements": [
        "G02",
        "R42",
        "R50"
      ],
      "blockedBy": [],
      "wave": 1,
      "zone": [
        "backend/src/modules/uploads/",
        "packages/contracts/src/uploads.ts",
        "webapp/src/features/avatar/delegation-api.ts"
      ],
      "review": "да — права и приватное фото",
      "model": "сильная",
      "status": "in-progress",
      "startedAt": "2026-12-29T10:27:28+03:00",
      "retries": 0,
      "repairs": 0
    }
  ],
  "tests": null,
  "debt": {
    "placeholders": [],
    "assumptions": [],
    "emptyEnv": []
  },
  "additions": [],
  "coverage": {
    "found": 0,
    "fixed": 0,
    "deferred": 0,
    "items": []
  },
  "concerns": [],
  "blind": null,
  "beats": [
    "2026-12-29T10:15:30+03:00",
    "2026-12-29T10:15:44+03:00",
    "2026-12-29T10:16:38+03:00",
    "2026-12-29T10:16:44+03:00",
    "2026-12-29T10:17:05+03:00",
    "2026-12-29T10:18:10+03:00",
    "2026-12-29T10:21:55+03:00",
    "2026-12-29T10:21:56+03:00",
    "2026-12-29T10:22:27+03:00",
    "2026-12-29T10:22:57+03:00",
    "2026-12-29T10:23:29+03:00",
    "2026-12-29T10:23:30+03:00",
    "2026-12-29T10:27:27+03:00",
    "2026-12-29T10:27:28+03:00",
    "2026-12-29T10:28:21+03:00",
    "2026-12-29T10:28:23+03:00",
    "2026-12-29T10:32:18+03:00"
  ],
  "rev": 27,
  "waiting": null,
  "waits": [
    {
      "kind": "briefing",
      "from": "2026-12-29T10:17:05+03:00",
      "to": "2026-12-29T10:18:10+03:00"
    }
  ],
  "log": [
    {
      "t": "2026-12-29T10:15:30+03:00",
      "k": "init"
    },
    {
      "t": "2026-12-29T10:15:44+03:00",
      "k": "stage",
      "id": "manifest",
      "act": "start"
    },
    {
      "t": "2026-12-29T10:16:44+03:00",
      "k": "stage",
      "id": "briefing",
      "act": "start"
    },
    {
      "t": "2026-12-29T10:17:05+03:00",
      "k": "ask",
      "kind": "briefing",
      "note": "Платформы, доступ к общему фото и приветствие"
    },
    {
      "t": "2026-12-29T10:18:10+03:00",
      "k": "answered",
      "kind": "briefing"
    },
    {
      "t": "2026-12-29T10:18:10+03:00",
      "k": "gate",
      "g": "G1",
      "ok": false,
      "open": 73,
      "total": 73
    },
    {
      "t": "2026-12-29T10:18:10+03:00",
      "k": "stage",
      "id": "spec",
      "act": "start"
    },
    {
      "t": "2026-12-29T10:21:55+03:00",
      "k": "gate",
      "g": "G2",
      "ok": true,
      "found": 0,
      "fixed": 0,
      "deferred": 0
    },
    {
      "t": "2026-12-29T10:21:55+03:00",
      "k": "stage",
      "id": "plan",
      "act": "start"
    },
    {
      "t": "2026-12-29T10:21:56+03:00",
      "k": "tier",
      "v": "T2"
    },
    {
      "t": "2026-12-29T10:22:27+03:00",
      "k": "tickets",
      "n": 6
    },
    {
      "t": "2026-12-29T10:22:27+03:00",
      "k": "gate",
      "g": "G3",
      "ok": false,
      "problems": 65
    },
    {
      "t": "2026-12-29T10:22:57+03:00",
      "k": "tickets",
      "n": 6
    },
    {
      "t": "2026-12-29T10:22:57+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-29T10:23:29+03:00",
      "k": "stage",
      "id": "build",
      "act": "start"
    },
    {
      "t": "2026-12-29T10:23:30+03:00",
      "k": "ticket",
      "ids": [
        "01"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-29T10:27:27+03:00",
      "k": "tickets",
      "n": 7
    },
    {
      "t": "2026-12-29T10:27:27+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-29T10:27:28+03:00",
      "k": "ticket",
      "ids": [
        "07"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-29T10:28:21+03:00",
      "k": "tickets",
      "n": 7
    },
    {
      "t": "2026-12-29T10:28:21+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    },
    {
      "t": "2026-12-29T10:28:23+03:00",
      "k": "ticket",
      "ids": [
        "03"
      ],
      "act": "start"
    },
    {
      "t": "2026-12-29T10:32:18+03:00",
      "k": "tickets",
      "n": 7
    },
    {
      "t": "2026-12-29T10:32:18+03:00",
      "k": "gate",
      "g": "G3",
      "ok": true,
      "problems": 0
    }
  ],
  "reqList": [
    {
      "id": "R01",
      "text": "«Сохранить семейные истории, привычные действия и доступы»",
      "status": "in-ticket"
    },
    {
      "id": "R02",
      "text": "«Мобильное приложение в MAX и Telegram, браузер и PWA»",
      "status": "in-ticket"
    },
    {
      "id": "R03",
      "text": "«Служебное администрирование, сайт, сообщения бота и внутренние инструменты не переоформлять»",
      "status": "in-ticket"
    },
    {
      "id": "R04",
      "text": "«Короткий брендбук с удачными и ошибочными примерами»",
      "status": "in-ticket"
    },
    {
      "id": "R05",
      "text": "«Сохранить рабочую основу memoLy»",
      "status": "in-ticket"
    },
    {
      "id": "R06",
      "text": "«Не хранить вручную синхронизируемые копии значений»",
      "status": "in-ticket"
    },
    {
      "id": "R07",
      "text": "«Применять тему к корню документа»",
      "status": "in-ticket"
    },
    {
      "id": "R08",
      "text": "«Пользователь выбирает один акцент»",
      "status": "in-ticket"
    },
    {
      "id": "R09",
      "text": "«Ошибка, удаление, успех, реальные фото, обложки и рисунки сохраняют смысл и цвет»",
      "status": "in-ticket"
    },
    {
      "id": "R10",
      "text": "«Старый пункт «Оформление» с выбором оттенка аватаров убрать»",
      "status": "in-ticket"
    },
    {
      "id": "R11",
      "text": "«При ошибке сохранения вернуть последнее подтверждённое значение»",
      "status": "in-ticket"
    },
    {
      "id": "R12",
      "text": "«Привязка к учётной записи пользователя»",
      "status": "in-ticket"
    },
    {
      "id": "R13",
      "text": "«Не передавать настройку создателя в публичной ссылке»",
      "status": "in-ticket"
    },
    {
      "id": "R14",
      "text": "«Сохранить прежнее поле и совместимость старых клиентов»",
      "status": "in-ticket"
    },
    {
      "id": "R15",
      "text": "«Проверить их на русском языке, узком телефоне и увеличенном тексте»",
      "status": "in-ticket"
    },
    {
      "id": "R16",
      "text": "«Целевые значения контраста для Cinema»",
      "status": "in-ticket"
    },
    {
      "id": "R17",
      "text": "«Свести Button, UiV2Button и обёртки вишлиста к одной реализации»",
      "status": "in-ticket"
    },
    {
      "id": "R18",
      "text": "«Повторный тап во время сохранения не создаёт дубликат»",
      "status": "in-ticket"
    },
    {
      "id": "R19",
      "text": "«Каталог Storybook»",
      "status": "in-ticket"
    },
    {
      "id": "R20",
      "text": "«Сохранить дату, автора, отметки детей, реакции, комментарии и доступные действия»",
      "status": "in-ticket"
    },
    {
      "id": "R21",
      "text": "«Сохранить полноэкранный просмотр»",
      "status": "in-ticket"
    },
    {
      "id": "R22",
      "text": "«Сохранить доступные пути добавления фото, видео и заметки»",
      "status": "in-ticket"
    },
    {
      "id": "R23",
      "text": "«каждый доступный сегодня сценарий остаётся достижимым»",
      "status": "in-ticket"
    },
    {
      "id": "R24",
      "text": "«Убрать верхний переключатель «Все желания / День рождения»»",
      "status": "in-ticket"
    },
    {
      "id": "R25",
      "text": "«Список под ними остаётся полным»",
      "status": "in-ticket"
    },
    {
      "id": "R26",
      "text": "«После жеста прокрутки ложное нажатие исключено»",
      "status": "in-ticket"
    },
    {
      "id": "R27",
      "text": "«Переход к соответствующему событию без открытия»",
      "status": "in-ticket"
    },
    {
      "id": "R28",
      "text": "«Восстановлены ребёнок, карточка по её идентификатору и позиция основного списка»",
      "status": "in-ticket"
    },
    {
      "id": "R29",
      "text": "«Не запускать автопрокрутку»",
      "status": "in-ticket"
    },
    {
      "id": "R30",
      "text": "«Смена ребёнка сразу убирает содержимое предыдущего списка»",
      "status": "in-ticket"
    },
    {
      "id": "R31",
      "text": "«На ней только выбранный праздник и относящиеся к нему подарки»",
      "status": "in-ticket"
    },
    {
      "id": "R32",
      "text": "«Не запрашивать дату и возраст повторно»",
      "status": "in-ticket"
    },
    {
      "id": "R33",
      "text": "«Сохранить выбор желаний, черновики, существующие шаблоны»",
      "status": "in-ticket"
    },
    {
      "id": "R34",
      "text": "«Гость по ссылке видит только опубликованную открытку и выбранные подарки»",
      "status": "in-ticket"
    },
    {
      "id": "R35",
      "text": "«Общая бронь одного подарка учитывается во всех событиях»",
      "status": "in-ticket"
    },
    {
      "id": "R36",
      "text": "«Не терять редактирование, отзыв, замену ссылки и архивирование»",
      "status": "in-ticket"
    },
    {
      "id": "R37",
      "text": "«Не добавлять скругления по бокам»",
      "status": "in-ticket"
    },
    {
      "id": "R38",
      "text": "«Сохранить текущие размеры, отступы между снимками»",
      "status": "in-ticket"
    },
    {
      "id": "R39",
      "text": "«Сохранить переход к оригиналу»",
      "status": "in-ticket"
    },
    {
      "id": "R40",
      "text": "«Комментарии и реакции истории альбома не смешивать»",
      "status": "in-ticket"
    },
    {
      "id": "R41",
      "text": "«До изменения стилей сохранить проверочные снимки»",
      "status": "in-ticket"
    },
    {
      "id": "R42",
      "text": "«У взрослого одно общее фото профиля во всех его семьях»",
      "status": "in-ticket"
    },
    {
      "id": "R43",
      "text": "«сразу вызывает системный выбор»",
      "status": "in-ticket"
    },
    {
      "id": "R44",
      "text": "«Как только файл выбран, показать его в общем редакторе»",
      "status": "in-ticket"
    },
    {
      "id": "R45",
      "text": "«Одним пальцем сдвигать, двумя приближать и отдалять»",
      "status": "in-ticket"
    },
    {
      "id": "R46",
      "text": "«Одно подтверждение запускает загрузку и сохранение кадра»",
      "status": "in-ticket"
    },
    {
      "id": "R47",
      "text": "«Изменить кадр»",
      "status": "in-ticket"
    },
    {
      "id": "R48",
      "text": "«Не требовать ещё одного подтверждения самой фотографии»",
      "status": "in-ticket"
    },
    {
      "id": "R49",
      "text": "«Несохранённые изменения имени не отправлять и не терять»",
      "status": "in-ticket"
    },
    {
      "id": "R50",
      "text": "«Владелец меняет фото родственника»",
      "status": "in-ticket"
    },
    {
      "id": "R51",
      "text": "«Ошибка загрузки оставляет кадр»",
      "status": "in-ticket"
    },
    {
      "id": "R52",
      "text": "«Сохранить добавление ребёнка владельцем»",
      "status": "in-ticket"
    },
    {
      "id": "R53",
      "text": "«Разместить непосредственно под «Пригласить родственника»»",
      "status": "in-ticket"
    },
    {
      "id": "R54",
      "text": "«Это обычная ссылка на бота без семейного токена»",
      "status": "in-ticket"
    },
    {
      "id": "R55",
      "text": "«Семейный архив»",
      "status": "in-ticket"
    },
    {
      "id": "R56",
      "text": "«Настройки семьи»",
      "status": "in-ticket"
    },
    {
      "id": "R57",
      "text": "«О memoLy»",
      "status": "in-ticket"
    },
    {
      "id": "R58",
      "text": "«Действие «Скопировать отчёт об ошибке» предназначено только для одного конкретного аккаунта»",
      "status": "in-ticket"
    },
    {
      "id": "R59",
      "text": "«Ограничить также программную выдачу готового отчёта»",
      "status": "in-ticket"
    },
    {
      "id": "R60",
      "text": "«Сбрасывать разрешение и подготовленные данные»",
      "status": "in-ticket"
    },
    {
      "id": "R61",
      "text": "«Распознать тип ссылки до запуска приветствия»",
      "status": "in-ticket"
    },
    {
      "id": "R62",
      "text": "«Сразу открыть приглашённую семью»",
      "status": "in-ticket"
    },
    {
      "id": "R63",
      "text": "«Открыть «Мои семьи»»",
      "status": "in-ticket"
    },
    {
      "id": "R64",
      "text": "«Не создавать второе членство»",
      "status": "in-ticket"
    },
    {
      "id": "R65",
      "text": "«Показать безопасное объяснение»",
      "status": "in-ticket"
    },
    {
      "id": "R66",
      "text": "«Открыть гостевую страницу события»",
      "status": "in-ticket"
    },
    {
      "id": "R67",
      "text": "«Сохранить действующий безопасный путь до принятия решения»",
      "status": "in-ticket"
    },
    {
      "id": "R68",
      "text": "«Карта макетов и исключений»",
      "status": "in-ticket"
    },
    {
      "id": "R69",
      "text": "«Собрать карту экранов, ролей и переходов»",
      "status": "in-ticket"
    },
    {
      "id": "R70",
      "text": "«Пройти матрицу проверок»",
      "status": "in-ticket"
    },
    {
      "id": "R71",
      "text": "«Для кадрирования, свайпов и системного выбора фото нужны реальные iPhone и Android»",
      "status": "in-ticket"
    },
    {
      "id": "R72",
      "text": "«способ возврата»",
      "status": "in-ticket"
    },
    {
      "id": "R73",
      "text": "«только на тестовый наш, ну наш тестовый сайт»",
      "status": "in-ticket"
    },
    {
      "id": "G01",
      "text": "«Включить также Telegram и изменить это правило»",
      "status": "in-ticket"
    },
    {
      "id": "G02",
      "text": "«Сам человек и владелец семьи с его явным отзывным разрешением»",
      "status": "in-ticket"
    },
    {
      "id": "G03",
      "text": "«фотографией на всю ширину под логотипом и аватаркой»",
      "status": "in-ticket"
    },
    {
      "id": "G04",
      "text": "«справа там иконка аватарка ребенка, через которую мы должны будем попасть в настройки ребенка»",
      "status": "in-ticket"
    },
    {
      "id": "G05",
      "text": "«У нас нижнее меню должно сохраниться как сейчас есть. Вот этот вот стеклянный гласс эффект.»",
      "status": "in-ticket"
    },
    {
      "id": "G06",
      "text": "«Просто если это добавить в новое вспоминание, то такая логика нас не устраивает.»",
      "status": "in-ticket"
    }
  ],
  "gates": {
    "G1": {
      "ok": false,
      "at": "2026-12-29T10:18:10+03:00",
      "open": 73,
      "total": 73
    },
    "G2": {
      "ok": true,
      "at": "2026-12-29T10:21:55+03:00",
      "found": 0,
      "fixed": 0,
      "deferred": 0
    },
    "G3": {
      "ok": true,
      "at": "2026-12-29T10:32:18+03:00",
      "problems": 0
    }
  },
  "result": null
}
