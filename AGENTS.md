# AGENTS.md — правила работы агентов
Версия 2.4. Проект «Наши воспоминания». Документ для корня **нового самостоятельного репозитория**.

## Банк идей владельца

По прямой команде владельца «запиши в идеи» (или эквивалентной) сохраняй мысль в `docs/ideas/IDEAS.md` по правилам `docs/ideas/README.md`. Это отдельная docs-only операция: не начинать реализацию, не запускать продуктовые проверки или production deploy. Запись считается сохранённой только после подтверждённого merge в GitHub. Не терять исходную формулировку и прежние записи.

## 1. Источник истины и минимальный контекст
Читай только инструкции и ссылки, нужные назначенной задаче. Обязательные продуктовые, UI и security документы читай, когда затронута соответствующая область; малые известные изменения не требуют чтения всего task index и дизайн-комплекта.
Не читать `archive/` как инструкции. Не переносить отменённые функции. Не использовать другие проекты владельца как источник кода или архитектуры. В MVP нет AI, групп, платежей, календаря и новых платформ. Поддержка будущего расширения — границы модулей, не пустой код и не SDK на будущее.
Позднейшее прямое решение владельца выше этого документа. При противоречии останови затронутую часть, укажи два конфликтующих требования. Не делай скрытых компромиссов с безопасностью.

## 2. Перед задачей с изменениями репозитория
Для задач, изменяющих файлы репозитория, проверь рабочий каталог и реальное состояние:
```bash
git rev-parse --show-toplevel
git status --short --branch
git branch --show-current
git remote -v
git worktree list --porcelain
git rev-parse HEAD
```
Не публикуй вывод remote, если URL содержит секрет. Зафиксируй в отчёте task ID, base SHA, branch, worktree и свои allowed paths. Если каталог грязный, выясни происхождение изменений; не чисти, не прячь и не присваивай чужую работу. Не переключай ветку в каталоге работающего другого агента.
Канонический продуктовый репозиторий: `alexdubaev/OurMemoriesDevBot`. Допустимые адреса `origin`: SSH `git@github.com:alexdubaev/OurMemoriesDevBot.git` (предпочтительно) либо HTTPS `https://github.com/alexdubaev/OurMemoriesDevBot.git`. Любой другой `origin` — стоп-условие до проверки владельцем. Подробности: `docs/mvp/REPOSITORY.md`.
Если нет Git-репозитория или доступного origin владельца — допустима локальная подготовка; push блокируется. Убедись, что origin не `di-sukharev/vibe`. Сохрани upstream SHA и LICENSE/NOTICE. Инициализация пустого remote и первый push main — отдельное однократное подтверждаемое действие владельца, не обычный обход PR.

Для обычного выпуска на существующий Selectel-хост сначала читай
[памятку выпуска](docs/development/SELECTEL_RELEASE.md). Для миграций с особыми границами,
восстановления, настройки хоста и деталей читай [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) и
[deploy/selectel/README.md](deploy/selectel/README.md). Текущий production host —
`app.memoly.ru`, рабочий каталог на нём — `/opt/memoly/app`. SSH-доступ должен быть
заранее выдан владельцем через защищённое хранилище или SSH agent. Сборка и
production-доставка выполняются вручную по Selectel runbook через этот доступ.

**Повторное использование библиотек и образов.** До установки зависимостей или сборки проверь готовые окружения, образы, кэш пакетов и слои Docker на выбранном сборщике. Если версии, платформа и входные файлы совпадают, используй уже установленные библиотеки и совместимые слои, включая FFmpeg. Не переустанавливай их и не сбрасывай кэш без конкретной причины. Если подходящего слоя нет и повторная установка неизбежна, заранее сообщи владельцу, что потребуется установить и почему. Сохраняй штатные проверки, привязку образов к точному SHA и возможность отката.

Для работы с S3 читай [docs/development/S3_OPERATIONS_ACCESS.md](docs/development/S3_OPERATIONS_ACCESS.md): там указаны постоянные защищённые пути конфигурации и назначение бакетов, без значений секретов.
Для выпуска сначала сверяй реальные SHA backend и webapp. До разработки с предполагаемыми путями и до merge на чистом коммите запускай `node scripts/release-plan.mjs plan <backend-sha> <webapp-sha>`. В режиме check указывай ожидаемый профиль. При расхождении остановись до разбора. Для review-parser и exact-binding обязательна привязанная к коду независимая проверка по малому workflow. TEST не публикуется вместе с PROD. Сохраняй обязательный FULL для всех защищённых изменений и проверки хоста при любом выпуске.
Для выбора проверки следуй [малому workflow](docs/development/SMALL_CHANGE_WORKFLOW.md); проверка определяется риском и затронутой границей. Перед merge для применимого release/risk gate сохраняй evidence точного source SHA.
FAST для косметических/документационных правок, STANDARD для обычной разработки,
FULL для авторизации, сессий, ACL, приватных медиа, данных, контрактов и критической
инфраструктуры. `.githooks/pre-push` запускает риск-классификацию при push в `main`/`master`;
установи hook командой `git config core.hooksPath .githooks`. PR merge локальные
hooks не запускает, поэтому профиль, причина, результат и точный SHA записываются
в PR. Перед production deploy выбирай проверки по малому workflow и риску: FRONTEND для eligible UI, FULL для подтверждённых защищённых рисков; обычный режим серверной выкладки сам по себе не повышает профиль. Перенос evidence описан ниже. Отсутствие
обязательной инфраструктуры означает BLOCKED/FAIL, а не PASS. Для PostgreSQL
используй только изолированную базу с именем `*_test`.
По умолчанию разрешена только публикация в TEST. Production deploy требует явной команды владельца на конкретный выпуск. Он остаётся отдельным от merge действием: обязательны evidence выбранных по риску проверок для release SHA (или разрешённый подтверждённый перенос source evidence). Для eligible UI нужен FRONTEND, для подтверждённых защищённых рисков — FULL, для известных малых non-protected изменений — документированный affected checkset. Host lock, дисковые проверки, immutable SHA-образы, соответствующие recovery/readiness/backup guards и release manifest обязательны при любой фактической выкладке. Документация и read-only подготовка metadata без runtime-эффекта не требуют deploy. Приватные ключи и значения секретов в Git и переписке не хранятся.

## 3. Стратегия веток
Одна долгоживущая ветка `main`. Она всегда должна собираться, но каждое попадание в main не означает production-деплой. Не создавать постоянные `dev`, `develop`, `test`, ветки по именам моделей или новую `main-final`.
Одна задача → одна короткоживущая ветка → один worktree → один PR. Примеры: `feat/t03-private-media`, `feat/t06-design-system`, `fix/t07-audio-seek`, `docs/t00-delivery-rules`. Одновременно два агента не коммитят в одну ветку. После squash-merge эта ветка не используется для следующей задачи.
Используй штатный isolated worktree Codex, если он уже создан. Проверяй linked worktree и submodule, не создавай вложенную изоляцию вслепую. Если изоляции нет, отдельные worktrees в `.worktrees/` уже разрешены данным процессом; каталог должен быть gitignored. Запрещено force-checkout одной ветки в двух worktrees.
Новые задачи начинаются от принятого актуального origin/main; волну параллельной работы интегратор закрепляет общим base SHA. Не начинать зависимую задачу от неподтверждённой соседней ветки. Stacked PR и временный integration branch не нужны этому MVP.

## 4. Команды начала и синхронизации
После проверки и при настроенном origin:
```bash
git fetch origin --prune
git worktree add .worktrees/t03-media -b feat/t03-private-media origin/main
```
Команду выполняет координатор из основного checkout только если путь/ветка ещё не существуют. В уже выделенном Codex worktree повторно её не выполнять. Для каждого worktree отдельные тестовые БД, Compose project, порты и временные storage-папки; один общий тестовый порт не делить.
Проверка связи текущей ветки с base:
```bash
git log --oneline --decorate -8
git diff --stat origin/main...HEAD
```
Если main изменился, после чистого статуса и ревью контракта выполнить **merge origin/main в свою feature-ветку** и повторить затронутые проверки. Такой merge-коммит исчезнет при squash PR. Не ребейзить опубликованную ветку и не переписывать её историю; это сознательно выбранный безопасный процесс. Не применять массовый `ours/theirs` для конфликтов. Конфликт в schema, контракте, auth или lockfile передать интегратору.

## 5. Параллельные агенты и владение файлами
Разрешены только волны из `docs/mvp/PARALLEL_WORK.md`. Каждый агент получает base SHA, task ID, allowlist путей, forbidden paths и модель ревью. Совпадение цвета в Excel не отменяет проверки зависимостей.
Интегратор единолично принимает изменения `package.json`, lockfile, Prisma schema/migrations, shared contracts, composition root, generated route tree, root config и manifests. Предложение изменения общего файла — отдельный diff/описание; два агента не модифицируют его одновременно. Владелец контракта публикует его раньше потребителя.
Автогенерируемые файлы генерирует назначенный владелец один раз после слияния входов. Не исправлять generated files вручную. Не копировать код между worktrees вне Git. Не cherry-pick'ать одни и те же изменения и одновременно сливать их ветку.

## 5A. Субагенты
Основной исполнитель не фиксируется в `AGENTS.md`: модель и reasoning для каждой задачи отдельно выбирает владелец.

Если субагенты полезны для назначенной работы, рутинные bounded read-only задачи и независимые review поручай GPT-6 Luna, `reasoning_effort = high`, тариф standard/non-Pro. Субагенты не обязательны для известных малых изменений.

Не подключать субагентов ради формальности. Рутинное чтение, инвентаризацию и простые проверки предпочтительно поручать Luna, если это экономит время основного исполнителя и не создаёт лишнего риска.

Если Luna обнаруживает архитектурный выбор, изменение data model или migration, вопрос security/ACL, риск для production data, сложный race или idempotency либо несколько несовместимых вариантов решения, она останавливается и возвращает findings основному исполнителю; решение остаётся за ним.

По умолчанию одновременно работает не больше одного Luna-субагента. Большее число допустимо, только если владелец или основной исполнитель явно обосновал независимость задач. Luna не запускает субагентов.

Независимое review поручай GPT-6 Luna, `reasoning_effort = high`, tariff standard/non-Pro только когда того требует риск или фактический gate; основной агент может заказать одно такое review в scope без отдельного разрешения. Не повторяй чистое review.

Подтверждённые findings исправляй в пределах полномочий; затем повтори только затронутую проверку. Для малых изменений handoff краткий. Для релизного review соблюдай соответствующий risk gate.

Не требовать бесконечной самоидентификации модели. Достаточно записанного orchestration call с `model = gpt-6-luna` и `reasoning_effort = high`; фактический уровень подтверждения модели указывать честно.

## 6. Реализация и проверки
По решению владельца от 29.12.2026 в разработку и приёмку memoLy входят MAX Bot, MAX Mini App, Telegram Mini App, Web/PWA с MAX authentication и browser-link MAX. Сохраняй работу существующего входа Telegram. Не объединяй аккаунты мессенджеров автоматически. Изменения конфигурации ботов и реальные отправки требуют отдельного поручения.
Сохраняй Bun/Hono/Prisma, React/Vite и модульный монолит выбранного Vibe. Общие публичные контракты — отдельный пакет. Не импортируй внутренности соседнего домена.
Для малых известных изменений достаточно кратко записать сценарий и выбрать один затронутый осмысленный check. Для значимых изменений сохраняй test-first там, где тест предотвращает реальный регресс; визуальная работа может требовать целевой визуальной приёмки.
Для обычной разработки используй применимый профиль и команды из `docs/TESTING.md`; generic `bun run verify:local` остаётся строгим, когда выбран. Для известного малого изменения используй отдельный документированный targeted checkset из `docs/development/SMALL_CHANGE_WORKFLOW.md`, а не несвязанный auto plan. Dry-run не является PASS.

«Полное ревью», «полный цикл проверок», «проверь тщательно» означают полный цикл **назначенной задачи**: автоматически выбранный профиль, релевантные сценарии и независимое ревью. Эти слова сами по себе не являются запросом профиля FULL. Ручное повышение до FULL допускается при явном запросе именно профиля FULL либо установленном чувствительном изменении в diff; укажи конкретное основание через `--reason` и сохрани его в PR. «На всякий случай» не основание. Ограниченный client-UI R-range сначала проходит read-only semantic review; подтверждённая чувствительная логика требует FULL. Изменения verifier, auth/session, ACL, данных, публичных контрактов и критической инфраструктуры сохраняют FULL. `--profile` не позволяет понижать автоматически требуемый профиль.

Для неизвестной классификации сначала разбери конкретное назначение и риск. Если неопределённость снята как известный малый low-risk scope, применяй targeted checkset; если остаётся нерешённой — остановись. Не меняй classifier ради единичной малой задачи и не обходи риск через `--profile`.

Записывай фактически выполненные проверки и результаты. Указывай профиль/SHA/evidence, когда этого требует применимый release gate. Не объявляй generic verifier PASS, если он не запускался; `--profile` не понижает его классификацию. При сбое установи связь с изменением и сообщи реальные ограничения; обязательные FAIL/BLOCKED не пропускай и не ослабляй assertions.

Проверка merge и production release — разные операции. Для presentation-only UI, доказанно проходящего scope gate, действует FRONTEND с требуемыми receipts. Реально защищённые runtime/guard changes требуют FULL на полном release source tree; известный малый non-protected change использует documented affected checkset и обычные release guards. При нерешённой неопределённости остановись. Любой production deploy сохраняет все host, recovery/readiness, lock, disk, immutable-artifact и smoke safeguards; разрешённый перенос source-bound evidence остаётся только для неизменного доказанного дерева.
Не выполнять реальные платежи, отправку приглашений посторонним, production-удаления, массовые рассылки или создание платной инфраструктуры без прямого разрешения. В тестах только синтетические материалы.

## 7. Коммиты, push и PR
Коммиты небольшие и законченные: `feat(media): ...`, `fix(auth): ...`, `test(feed): ...`, `docs(delivery): ...`. Рекомендуемый формат Conventional Commits — процесс проекта, не повод переписывать старую историю.
Перед commit репозитория с изменениями:
```bash
git diff --check
git diff --stat
git status --short
```
Добавляй **явные пути**, а не бездумный `git add .`. Проверь staged diff и секреты. Не коммить .env, токены, подписанные медиа-URL, семейную переписку, node_modules, БД, uploads, browser cookies, приватные артефакты и файлы шрифтов из окружения агента. Публичную зависимость шрифта разработчик подключает отдельно по лицензии.
После согласованного назначения задачи допускается обычный push **своей task-ветки** в подтверждённый origin и создание draft PR. Если разрешение на публикацию не дано, оставь локальные коммиты и попроси его. Не считать просьбу «написать код» разрешением опубликовать частный проект в публичный repo.
```bash
git push --set-upstream origin feat/t03-private-media
```
При non-fast-forward остановиться и fetch/сравнить историю. `--force`, `--force-with-lease`, `reset --hard`, `clean -fd/-fdx`, удаление чужих веток, reflog rewrite — запрещены по умолчанию. Даже force-with-lease требует отдельного конкретного разрешения и подтверждённого expected SHA.
PR сохраняет base `main`, task ID, пользовательский результат, границы и фактические проверки/ограничения. Используй компактный small-change вариант шаблона для малых задач; скриншоты, миграции и rollback детали прикладывай, когда применимы. Self-review не считается независимым.

## 7A. MAX development-бот и секреты
Проверяй применимые сценарии в MAX Bot, MAX Mini App, Telegram Mini App, Web/PWA с MAX authentication и browser-link MAX. Отдельно указывай синтетические проверки, эмуляцию и фактические проверки на телефоне. Токены MAX и Telegram и секреты webhook существуют только в environment/secret store. Не выводить секреты в debug output, command arguments, screenshots или PR. Если секрет попал в историю Git — остановить работу и потребовать rotation; не пытаться «спрятать» только новым commit.

## 8. Слияние
Merge выполняет назначенный интегратор либо ведущий агент задачи, если отдельный интегратор не назначен. GitHub PR → **Squash and merge**. Владелец заранее разрешил merge при выполнении всех gates: применимый риск-профиль PASS на точном актуальном source SHA с evidence в PR, независимое техническое review, когда требуется риском или применимым gate, отсутствие открытых P0/P1/P2, конфликтов и нерешённых вопросов, требующих решения владельца. Отдельное одобрение владельца на нажатие merge для такого PR не нужно. Если после review изменён код, перепроверь затронутые риски и необходимость узкого повторного review. Перед production deploy нужен применимый FRONTEND/FULL по правилу 2026-10-22 с evidence для итогового релизного SHA; перенос evidence допускается только по разделу «Перенос source-bound evidence после squash». Прямой запрет merge в конкретной задаче сохраняет силу до его отмены владельцем.
После первого PR волны обновить вторую ветку от текущего main, проверить стык и только затем squash. Одна очередь слияния, без гонки двух операторов. Удалённые Actions checks не являются условием публикации.
После squash сверить PR merged status и записать merge SHA. Удалять task branch/worktree можно только после подтверждения, что работа сохранена, PR слит, каталог чистый и агент завершён. Не использовать `branch --merged` как единственное доказательство для squash-ветки. Если обычное безопасное удаление ветки отказывается из-за squash-истории — сообщить, не делать -D автоматически.

## 9. GitHub и публикация
Для main сохраняются PR review policy, запрет force-push и удаления, linear history и разрешение обсуждений. GitHub Actions CI/CD не используется. Перед merge выполни применимые проверки на source SHA; release risk-profile обязателен только когда его требует scope. Серверный merge не запускает локальный hook, evidence прикладывается к PR. Production deployment требует применимый release lane и guards для финального SHA; документы без runtime-эффекта не деплоятся.

## 10. Версии и релизы
Task-коммит не меняет номер продукта. Номер назначает интегратор в релизном PR. Первый кандидат `v0.1.0-rc.1`, следующий `v0.1.0-rc.2`, принятый пилот `v0.1.0`; исправления `v0.1.1` и т.д. Документационный пакет 2.4 не равен версии приложения.
Release tag annotated, неизменяемый, указывает на проверенный commit из main. Запрещено переносить существующий тег. Release manifest: app version, full Git SHA, image digest, web bundle checksum, migration set, окружение, время и результат smoke. Образы не деплоить по mutable `latest`.
Артефакт собирается один раз, тестируется на staging и продвигается по тому же digest. Если конфигурация требует иной сборки, её считать другим артефактом и проверить заново; не обещать, что это тот же build. Production-токен бота и тестовый токен различаются. Миграции запускает один release job, не каждый процесс при старте.
Миграции преимущественно expand → compatible code → contract отдельным релизом. Уже применённую миграцию не редактировать. Безопасный откат кода не равен восстановлению БД: backup restore может удалить новые записи. Если миграция может пересечь границу совместимости схемы и runtime, останови старые пишущие процессы до SQL; не откатывай автоматически несовместимый runtime, а при неизвестном результате применения продолжай только вперёд. Деструктивные миграции и восстановление production только с отдельным согласованием.

## 11. Графика
Собственные иконки генерировать/создавать заранее и поставлять только оптимизированными **WebP RGBA**, с настоящим прозрачным фоном. Не создавать SVG-иконки, inline SVG, SVG data URI, icon-font или SVG sprite. Не подключать Lucide/Hugeicons ради новых пиктограмм. Иконки выбранных UI-библиотек переопределять штатными слотами.
Текст интерфейса, формы, поля, progress, waveform, layout и кнопки — настоящий HTML/CSS, не растровый скриншот. Пользовательские фото/голос/видео не заменять генерацией; оригиналы не уничтожать оптимизацией. Генерация графики — этап разработки, не AI-функция MVP.
Соблюдать `docs/mvp/ASSET_GUIDE.md`, manifest и бюджеты. Не генерировать один и тот же значок заново в каждом блоке; переиспользовать общий WebpIcon. Референсы/demo не включать в production bundle.

## 12. Завершение задачи
Для малой задачи достаточно краткого handoff: результат, изменённые пути и фактически выполненные checks. Для значимых изменений добавь task ID, branch/worktree, SHA, применимые review/migration/contract findings, риски и PR/deploy details. Скриншоты — только для реальной визуальной приёмки.
Статусы: NOT_STARTED → IN_PROGRESS → REVIEW → APPROVED → MERGED. WAITING_FOR_OWNER_APPROVAL — ожидается одно конкретное решение владельца для продолжения той же задачи; BLOCKED — отдельный статус только при доказанной невозможности безопасно продолжать. «Готово» нельзя писать, если обязательные проверки не выполнены. Не завершай назначенную задачу на READY_FOR_MERGE: когда gates зелёные и полномочия позволяют, самостоятельно выполни squash merge, проверь итоговый main SHA и безопасно заверши свой worktree/ветку. Если для назначенной задачи разрешён production release, выполни его со всеми обязательными проверками; если есть явный запрет или неразрешённый риск — соблюдай его. Не начинай следующую независимую задачу без назначения.

## Решение владельца 2026-12-27: TEST по умолчанию
Для разработки memoLy целевой адрес по умолчанию — https://test.memoly.ru. До готовности TEST проверяй локально и указывай, какая часть недоступна. Никогда не подменяй TEST адресом app.memoly.ru. TEST использует отдельные тестовые учётные записи, БД, хранилище и секреты. Не направляй запросы в боевой API и не отправляй уведомления реальным пользователям.
## Единая публикация TEST с 2026-12-28
Любая задача для test.memoly.ru использует один вход `bash deploy/test/publish.sh` из чистого коммита задачи. Никаких ручных команд загрузки, выбора профиля, изменения настроек сервера или подмены подписанного результата в продуктовой задаче. Не запускай накопительный PROD-план для первого показа в TEST. До изменений считай текущий TEST через `bash deploy/test/publish.sh plan`. Для правок только текстов начни ветку `content/…` и меняй только строки каталогов. Не добавляй инфраструктуру, API или медиа ради правки текста. Решение владельца распространяется на все разделы приложения.
Для первой демонстрации совместимой версии используй этот вход сразу после адресной проверки, до PR. Проверки перед merge остаются по риску. Для защищённого кода запусти `bash deploy/test/publish.sh check` до merge после независимого ревью, затем обычную публикацию из проверенного main. Не повторяй FULL на идентичном дереве с теми же базами и окружением. Ни в одном случае не понижай защиту, не обходи STOP. Подробности и границы обновления контроллера описаны в docs/development/SMALL_CHANGE_WORKFLOW.md. При конфликте с общими указаниями по выбору среды этот раздел определяет порядок публикации на TEST. Для PROD остаются свои сравнения и отдельная команда владельца.
После каждого успешного выпуска в прод включи в обязательную приёмку TEST запуск на хосте `bash /opt/memoly-test/ensure-route.sh`. Он проверяет оба сайта и возвращает только ранее согласованный маршрут TEST при точном совпадении исходной конфигурации. Не запускай при откате. Если изменилась сеть или конфигурация, остановись и проверь совместимость вручную.
Для итераций в рамках одной задачи используй её рабочую копию, готовые зависимости и адресные проверки. Не создавай PR на каждую примерку. Сохраняй обязательные проверки по риску, включая FULL для защищённых изменений. Указывай версию, которую видит владелец. Не включай соседние ветки без согласования.
Только явная команда владельца выпустить согласованные изменения в прод разрешает production deploy. Приёмка TEST или merge в main такого разрешения не дают. Перед выпуском сверь весь накопленный diff с принятым составом. Если попали посторонние изменения, останови публикацию до согласования. Процедура остаётся ручной, через существующий guarded release; GitHub Actions не вводить.
Не запускать лишние проверки или повторные ревью для формальности. Уже зелёные целевые проверки повторяются только после новых изменений, ошибки или конкретного оставшегося риска. Проверки перед merge и deploy выбираются по риску с исключением FRONTEND по правилу 2026-10-22; проверка поднявшегося релиза сохраняется.
Сохранять данные и существующую возможность отката. Это правило не разрешает деструктивные миграции, восстановление production-БД, удаление данных или создание платной инфраструктуры. Более позднее прямое указание владельца имеет приоритет.

## Решение владельца 2026-10-20: самостоятельное завершение зелёных задач

Владелец предоставил **постоянное разрешение на Squash Merge** для назначенных задач: после PASS применимых проверок (risk gate, когда он требуется) на точном текущем HEAD, независимого technical review, если оно требуется риском/gate, устранения P0/P1/P2 и проверки стыка с актуальным main интегратор/ведущий агент сам публикует evidence, переводит PR из Draft в Ready, выполняет squash merge с проверкой ожидаемого HEAD и подтверждает merge SHA в main. Не проси владельца служить «прокси» для обычного подтверждения merge; ручной просмотр кода владельцем не требуется, когда независимое review уже закрыто. Если проверка недоступна или реально FAIL — merge запрещён; статус BLOCKED должен быть обоснован.

Разрешение **не отменяет** отдельной продуктовой приёмки, если она прямо назначена, запрета merge/deploy в конкретной задаче, согласования существенных архитектурных изменений, рисков для данных/ACL/безопасности, деструктивных миграций, изменения production-данных без полномочий, а также правил безопасного релиза. Для обычного deploy применяй правило TEST от 2026-12-27 и соответствующие выбранному release lane проверки с evidence для финального release SHA (допустимый перенос — только по разделу «Перенос source-bound evidence после squash»); docs-only PR не требует deploy. Приоритет имеют более поздние прямые указания владельца. Новую независимую задачу без назначения не начинай.

## Autonomous Engineering Ownership

Owner policy: the agent owns the agreed result, not just the plan. A technical obstacle starts investigation, not automatic termination.

1. **Resolve and continue.** Establish the cause, reproduce the failure, verify facts, assess safe alternatives, implement the best authorized fix, verify it, and resume the original task. An unfamiliar error or first failed command is not grounds for BLOCKED.

2. **Investigate independently.** For Windows test failures, evaluate available WSL, Docker or isolated Linux execution. For test infrastructure failures, inspect settings, environment, ports, containers and safe alternatives. For build errors, localize the cause from logs. For vulnerable dependencies, consult authoritative documentation for compatible safe versions, apply a minimal authorized fix and check regressions. For unfamiliar failures use documentation, source and research tools; choose commands and diagnostics independently.

3. **Coordinate available AI.** Use authorized researchers, subagents and independent reviewers where useful, within existing delegation limits. The lead remains accountable. Never ask the owner to relay technical reports between AIs when direct investigation or coordination is available; never claim unavailable delegation occurred.

4. **Stay within authority.** Preserve architecture unless change is necessary and authorized; minimize fixes and avoid unrelated refactoring. Never disable tests, fabricate checks, weaken security, bypass STOP conditions or Git/review/merge/deploy/secret rules, change production data without authority, perform unapproved destructive actions or create paid infrastructure. If a fix exceeds scope, assess a separate safe fix through the existing process; request specific permission before unauthorized changes.

5. **Escalate owner decisions only.** Ask when product behavior, substantial product-impacting architecture, dangerous/irreversible/destructive action, material security/privacy/data risk, unplanned expense, missing access, real manual user acceptance or an otherwise prohibited action requires the owner. Routine technical troubleshooting is the agent's responsibility.

6. **Prove BLOCKED.** Before reporting it, establish or narrow the root cause, check reasonable available alternatives, rule out ordinary safe recovery and identify the exact missing permission, resource or decision. Report evidence and why independent progress is impossible with available tools, authority and reasonable investigation. Missing mandatory checks remain FAIL/NOT RUN while recovery is investigated, never PASS. Continue unaffected authorized work. Stop when evidence shows no safe route; do not risk data or run endless fix/test/review loops.

7. **Communicate without approval churn.** Send meaningful progress updates requiring no reply. Do authorized task work without asking whether to continue, try another method, run tests or fix an error. Finish with a brief plain-language result, actual checks, limitations and only necessary owner actions.

8. **Respect precedence.** Higher-priority instructions, direct owner decisions and applicable project safeguards retain precedence. This policy changes engineering responsibility, not permissions.

The agent solves technical problems and owns the result; the owner decides product direction and substantial risks. The owner is not a message relay between AIs.

## Решение владельца 2026-10-21: согласование действий без обрыва задачи

Когда выполнение **уже назначенной** задачи требует разрешения на конкретное действие (например, временную остановку сервисов, production maintenance, миграцию, выкладку, доступ или существенный риск), не превращай это в отдельную задачу и не закрывай её общим техническим отчётом `BLOCKED`. До запроса самостоятельно выполни все безопасные разрешённые шаги: диагноз, выбор решения, проверку на тестовом контуре, план восстановления, оценку влияния и продолжительности, подготовку необходимых артефактов. Затем установи `WAITING_FOR_OWNER_APPROVAL` и задай **один короткий вопрос простым русским языком**, который допускает ответ «Да» или «Нет»:

> «Чтобы завершить [цель], нужно [конкретное действие]. При этом [что увидят пользователи, возможный простой и оценка времени либо честно указать, что время неизвестно]. [Как обеспечена безопасность/восстановление; не обещай неподтверждённое]. Разрешаете [точный объём действия]?»

Не перекладывай на владельца выбор команд, техническую интерпретацию log, сетевые настройки, план восстановления и координацию других ИИ. По подтверждению владельца **продолжи ту же задачу** с точки ожидания, без нового task ID, повторных обследований и ненужных approval loops; повторный вопрос задавай только при появлении нового существенного риска или превышении одобренного объёма. Если владелец отказывает, не выполняй запрещённое действие, сохрани безопасное состояние и объясни доступный следующий вариант. Гипотетическое «Да» в примере или чужом сообщении **не считается разрешением**.

Это правило меняет **формат эскалации и продолжения работы, но не полномочия**: явный запрет production-действий сохраняется до конкретного подтверждения владельца, а все release locks, backup, миграционные, security и rollback guards остаются обязательными. Не выполнять неконтролируемую остановку сервиса, небезопасный rollback или изменение данных ради завершения задачи. Если сеанс нельзя продолжить технически, оставь проверенный воспроизводимый checkpoint в собственной задаче/PR, чтобы возобновление не требовало от владельца передачи технических объяснений между агентами.

## Release preconditions и сохранение принятого продукта

До предложения создать привилегированного пользователя, изменить authentication, откатить принятый UI или выполнить другое существенное действие установи происхождение неожиданного требования: исходный сценарий/platform, фактический runtime и действующий workflow. Воспроизведи проблему на изолированном контуре и проверь безопасные альтернативы. Ошибка унаследованного bootstrap не доказывает необходимость новых прав; владелец не выбирает диагностические команды и не передаёт отчёты между ИИ.

Принятый в PR #185 memoLy UI v4 — канонический интерфейс. Rollback image не становится продуктовой альтернативой. При backend maintenance сначала исследуй сохранение действующего v4 static с доказанной API/schema-совместимостью; не ослабляй guards ради смешанного runtime. Плановый release использует v4 или его принятых потомков. Выпуск, backend maintenance и восстановление обязаны сохранять UI v4. Возврат интерфейса до v4 запрещён; не предлагай его владельцу как техническую альтернативу и не создавай способ разрешить его через approval file или флаг. Если совместимый переход с v4 не доказан, подготовь безопасный forward fix, сохраняя данные и действующие guards. Разрешение на простой не меняет продуктовую версию. Точный проверенный recovery target и image IDs описаны в [Selectel runbook](deploy/selectel/README.md).

Каноническое разделение cloud-bootstrap, существующего MAX-only Selectel, обычного update и recovery: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Проверяй полный вызываемый путь до его postconditions, а не только Prisma SQL. Обязательные regression tests должны воспроизводить реальный deployment-сценарий без реальных семейных данных. После конкретного согласования продолжай ту же задачу по правилу 2026-10-21 выше. Этот раздел не разрешает production-действия, запрещённые назначением.

## Решение владельца 2026-10-22: короткий выпуск фронтенда по умолчанию

Для client rendering, CSS, кнопок, анимаций, жестов, каруселей, модальных окон и навигации используй **FRONTEND**, если весь накопленный diff относительно реально работающих backend и frontend проходит общий scope gate и обязательную независимую review-проверку R-ranges. Это правило заменяет прежнее безусловное требование FULL перед каждым production deploy. Одного утверждения «backend не трогали» недостаточно: проверь реальные SHA и все ещё не выпущенные изменения.

- FRONTEND применяется только к presentation-only UI, проходящему текущий strict scope gate, с required semantic receipts. FULL сохраняется для фактических auth/session/ACL, contracts, private-media, data/schema, dependency, build/deploy/recovery safety-logic changes. Изменение release metadata/preparation без влияния на gate или host behavior само по себе не меняет guard policy; для любого сомнения остановись до установления scope.
- Запусти применимый профиль один раз для полного source tree в текущей release-сессии и зафиксируй SHA/tree, comparison bases, профиль, команды, результат и среду. FRONTEND включает typecheck, lint, production build, релевантные узкие тесты, выполненный browser journey и целевую визуальную проверку; для каждого R-range нужны независимые report и receipt, A-only не требует receipt. Ноль тестов, skips, dry-run и неполное evidence не считаются PASS. См. [Selectel runbook](deploy/selectel/README.md).
- После squash перенеси source-bound evidence на финальный SHA по разделу «Перенос source-bound evidence после squash» ниже.
- Выпускай через версионированный `ci-release.sh` в режиме `frontend`: строится и обновляется только static/webapp. Backend, worker, scheduler, gateway/config и БД сохраняются; `migrate`, `pg_dump`, подготовка полного application rollback и перезапуск серверных сервисов в этом пути не выполняются. Не вызывай Compose вручную. Scope, текущий main, чистота/ownership, host lock, disk, UI v4, immutable image ID/OCI, read-only migration/history, сохранность серверных сервисов, smoke и manifest остаются обязательными.
- Короткий выпуск сохраняет отдельное точное состояние восстановления frontend с прежним webapp image ID и неизменным backend. Перед promotion проверь возможность такого отката; после — frontend recovery-readiness и public smoke. Designated application recovery pair в `rollback.env` не переписывается и не объявляется заново аттестованной для произвольного source. При ошибке восстанавливается только прежний frontend. БД не откатывается. Операторское восстановление — через тот же guarded entry point в режиме `frontend-rollback`, с проверкой сохранённого состояния.
- Используй готовое локальное тестовое окружение и кэш, когда зависимости не изменились. Не пересоздавай стенд, не запускай backend FULL, повторные полные ревью и матрицы браузеров/скриншотов для формальности. Для затронутых браузерных рисков проверяй соответствующий браузер; реальный iPhone/MAX не объявляй проверенным по desktop WebKit.
- Изменения release/deploy/scope/verifier/recovery safety logic требуют FULL и независимого review. Пассивная документация и read-only metadata preparation без runtime/gate эффекта не требуют app deploy и не объявляют gate PASS. Handoff для малого изменения краткий; для реального выпуска укажи release mode, deployed SHAs, выполненные checks, promotion/smoke/recovery и ограничения.

## Перенос source-bound evidence после squash

Это единственное описание правила, остальные документы ссылаются сюда.

Evidence профиля нужно, когда его требует выбранный release lane. Для известного малого изменения достаточно документированного affected checkset и честного списка того, что реально запускалось. Непрогнанный профиль не объявляется PASS.

После squash проверка не повторяется, если доказано, что проверялось то же самое:
1. checkout итогового main чистый;
2. проверка шла на чистом дереве source SHA, и его tree равен tree итогового main (результат на грязном дереве не переносится);
3. comparison bases и scope те же, зависимости и среда не менялись;
4. нет ошибок и открытых review findings.

Тогда evidence переносится на итоговый SHA с записью обоих SHA, tree и результата сравнения. Не утверждай, что профиль запускался повторно. Если отличаются исходники, bases, scope, зависимости или среда, либо evidence неполное или устаревшее, повтори затронутые проверки и расширяй профиль только по конкретному риску. Универсальный кэш PASS запрещён. Host lock, disk/ownership/current-main, immutable artifacts, recovery/readiness и smoke при фактической выкладке выполняются всегда.

<!-- autopilot:start -->
## 13. Подводные камни и проверенные команды

memoLy помогает семьям сохранять воспоминания о детях и делиться списками желаний. Границы модулей и движение данных описаны в [docs/architecture.md](docs/architecture.md).

### Проверенные команды

Из корня после настройки изолированной тестовой БД. В чистом клоне до проверки типов webapp сгенерируй Prisma Client, иначе TypeScript не найдёт типы backend.

```bash
bun install --frozen-lockfile
bun run --cwd backend prisma:deploy
bun run --cwd backend prisma:generate
bun run --cwd webapp typecheck
bun run --cwd webapp lint
bun run architecture:check
bun run --cwd webapp vite build
bun test webapp/tests/postcards.test.ts
bun run --cwd webapp e2e --config=e2e/memoly-v4.playwright.config.ts -g postcards
```

Последняя команда сама запускает Vite на порту 5224 и проверяет редактор, экспорт и QR в Chromium. Эти команды не заменяют обязательные проверки по §6.

Для Cinema из `webapp` запусти `bun test tests/cinema.test.tsx` и `bunx playwright test --config e2e/memoly-v4.playwright.config.ts --grep Cinema --workers 1`. Эта конфигурация выбирает только `memoly-v4.spec.ts`. Прокрутку, размеры видео и свайпы смешанной записи проверяй отдельно в `e2e/video-lifecycle.spec.ts`.

### Окружение

- `DATABASE_URL` определяет, куда Prisma применит миграции. Для локальных тестов укажи ту же изолированную базу PostgreSQL 18 на loopback с суффиксом `_test`, что и в `TEST_DATABASE_URL`.
- Для маршрутов событий, бесплатного списка и знакомства с MAX нужен `previewTools` в `backend/src/app.ts`. Приложение проверяет тестовый режим `NODE_ENV`, отключённый `MAX_ENABLED` и наличие `WEBAPP_ORIGIN` для сверки Origin.
- Если Docker Compose не создаёт сеть из-за исчерпания пулов адресов, используй отдельный тестовый PostgreSQL и `TEST_SKIP_DOCKER` по [docs/TESTING.md](docs/TESTING.md). Для E2E с готовой БД предусмотрен `E2E_SKIP_DOCKER`.
- Для локальных сценариев MAX см. `webapp/playwright.max.config.ts` и `backend/scripts/max-verification-server.ts`. Обычный запуск backend с включённым ботом обращается к настоящему MAX API.

### Где что

- Для Cinema см. `webapp/src/main.tsx` и `webapp/src/styles/cinema-tokens.css`. Стили ограничивай `html[data-cinema]`, чтобы они не затрагивали админку. `webapp/src/features/memoly-ui/CinemaAccent.tsx` сохраняет акцент оболочки в браузере отдельно для каждого аккаунта. Сохраняй независимую тему аватара.
- Контракты событий и диалога MAX лежат в `packages/contracts/src/gifts-events.ts` и `packages/contracts/src/max-intro.ts`. Базовые правила ссылок и подарков см. в `packages/contracts/src/gifts.ts`.
- В `backend/src/modules/gifts` маршруты событий собраны в `transport/events.ts`, работа с приглашениями в `infrastructure/prisma-gift-events.ts`, блокировки и покупки в `infrastructure/event-list.ts` и `infrastructure/event-purchase.ts`.
- В `webapp/src/features/gifts` редактор открывается через `EventBoard.tsx`, гостевой экран через `FreeWishlist.tsx` и `Invitation.tsx`. Для запросов используй `event-api.ts`.
- Общий редактор и экспорт открыток доступны через `webapp/src/features/postcards/index.ts`. Формат ссылки проверяет `webapp/src/features/postcards/qr.ts`.
- Диалог MAX связывает `webapp/src/features/family/MaxIntroduction.tsx` с `backend/src/modules/max/application/introduction.ts`. Для метрик используй `webapp/src/features/family/max-metrics.ts`.
- Карусель и просмотрщик находятся в `webapp/src/features/feed/FeedPage.tsx`. Сценарии `?max-mixed`, `?video-chain`, `?viewer-geometry` и `?fullscreen-swipe` собраны в `webapp/e2e/fixed-carousel.harness.tsx`.
- В альбомах см. `webapp/src/features/albums/latest-transport.ts` и `webapp/src/features/albums/WorkshopGallery.tsx`. У закрытого нижнего листа в `webapp/src/components/ui/drawer.tsx` сохраняй `pointer-events-none`.
- Повторную проверку изображений по ETag см. в `webapp/src/platform/media/use-private-image-url.ts` и `webapp/public/private-media-sw.js`. Журнал транзакций тестового IndexedDB ведёт `webapp/tests/indexeddb-fake.ts`.

### Подводные камни

- В ленте Cinema закрепляй существующую `.astryx-feed-identity` без второго аватара. Для смешанной записи сохраняй высоту области при смене кадра и проверяй положение подписи после свайпов в обе стороны. Свободное место заполняй средствами CSS без повторной загрузки постера.
- Гостевой токен читай из фрагмента `#event=` и передавай только в теле POST. Не включай его в query string, метрики или логи. Формат ссылки в `event-api.ts` и проверка QR должны совпадать.
- После HTTP 409 заново открой список и запроси подтверждение. Сохраняй `requestId` только для точного повтора запроса. Цены и доли передавай целым числом копеек.
- При пагинации `gifts` содержит текущую страницу, а `event.items` — весь выбор события. Сохраняй выбор за пределами видимой страницы.
- Для нового `MediaAssetPurpose` проверь `resolveContent` в `backend/src/modules/media/infrastructure/prisma-media-repository.ts` и оба фильтра `media:pending:cleanup` в `backend/src/jobs.ts`. Без первого чтение даст 404, без второго очистка может удалить связанное фото. Образец — `giftPhotoFor`.
- При добавлении сохраняемого экрана в `webapp/src/App.tsx` обнови `PersistentFamilyPresentation.screen` и `validatePresentation` в `webapp/src/platform/persistence/private-cache.ts`. При отзыве доступа новые ключи приватных запросов должна удалять `removePrivateFamilyQueries`.
- В IndexedDB версии 2 байты изображений хранятся отдельно в `imageBytes`. Старый клиент с версией 1 не откроет обновлённую базу. Лимиты кэша составляют 500 записей, 40 МиБ всего и 2 МиБ на изображение. Скорость WebKit на Windows не характеризует физический iPhone.
- Для внешних ссылок на магазины вызывай `isSafeExternalLink` из `webapp/src/platform/external-link.ts` и проверяй результат необязательного `openExternalLink`. `HostBridge.openExternalUrl` предназначен для собственного адреса приложения.
- Для свайпа с новой полноразмерной кнопки кадра обнови `SWIPE_MEDIA_SURFACE_SELECTOR` в `webapp/src/features/feed/swipe-target.ts`. Проверку используют и карусель, и просмотрщик.
- В `scripts/verify-local.mjs` новый E2E-сценарий без поддерживаемой конфигурации Playwright приводит к `REVIEW_REQUIRED`. Проверяй пробелы во всём diff ветки, включая `.autopilot/`.

### Правка без автопилота
Мелкий баг или доводка после сборки — обычная сессия, без прогона.
Сначала прочитай:
1. `.autopilot/PROGRESS.md` — что не доделано, известные баги, о чём договорились с пользователем.
2. Что правили после последней сборки — первая строка таблицы в «История git».
3. Только если правка их касается: что именно просили — `manifest.md` в папке сборки (указана в начале `PROGRESS.md`).
После правки:
- коммит — по правилам из «История git»;
- строка в «Правки без автопилота» в `PROGRESS.md`: дата — что — почему;
- починенный пункт из «Не доделано» или «Известные баги» — удали;
- договорились с пользователем о том, что следующая сборка не должна пересматривать, — строка в «Договорились», его словами.

### История git
Целиком не читай — бери срез под вопрос:

| Вопрос | Команда |
|---|---|
| что правили после последней сборки | `git log --oneline "$(git log -1 --format=%h --grep='^Autopilot: сборка сдана')"..HEAD -- . ':(exclude).autopilot'` |
| всё, что делали ради требования | `git log --oneline --grep="R02"` |
| история файла | `git log --oneline -10 -- <файл>` |
| когда появился или исчез код | `git log --oneline -S "<фрагмент>"` |
| почему строка такая | `git blame -L <с>,<по> <файл>`, затем `git show <sha>` |

Коммит: стиль Conventional Commits по §7 (`feat(gifts): ...`, `fix(media): ...`), заголовок — что, тело — почему. Трейлер `--trailer "Requirements: R02"`, если правка касается требования из `manifest.md`. Заголовок `Autopilot: сборка сдана` и трейлер `Autopilot-Run` пишет только автопилот.
<!-- autopilot:end -->
