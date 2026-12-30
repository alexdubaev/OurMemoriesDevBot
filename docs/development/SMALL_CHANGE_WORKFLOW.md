# Small change workflow

## TEST для всего приложения

Рабочая станция владельца использует `bash deploy/test/publish.sh`. У команды нет входов для выбора мощности проверок, пути к архиву, адреса или SHA. Для просмотра решения без проверки и публикации есть `plan`. Команда обновляет origin/main, сверяет чистоту checkout, живую версию статики TEST, образы API и mediaworker, активную конфигурацию и фактический diff. Проверяет обе стороны переименования, режимы файлов и собственно ветку. Новый публичный адрес, реальные уведомления и GitHub Actions не используются.

* Для задачи на тексты создать ветку `content/…` от origin/main. Только неизменная структура и строки в backend/src/content/questions.json и webapp/src/content/ru.ts допускаются к этому пути. Проверяются каталог, календарь и сборка. Аргумент `content` дополнительно сужает любую ветку до этого режима. В остальных ветках класс определяется содержимым. Добавление нового словаря — отдельная разработка.
* Обычный вызов сам применяет проверки по риску. Для стилей и растров проверяется diff и строится приложение. Для STANDARD независимый reviewer выдаёт MEMOLY_RELEASE_REVIEW на RELEASE_KEY из поля review плана по формату ниже. Не подтверждать свои изменения. Для потенциально чувствительного кода в обычном пути нельзя выдавать отрицательное заключение о риске. Неопределённость останавливает выпуск.
* Для защищённых изменений выполнить `bash deploy/test/publish.sh check` на точном коммите до PR, после ревью. Запускается FULL с изолированной БД. Для FULL независимый ревьюер передаёт четыре строки в отдельный файл MEMOLY_RELEASE_REVIEW (по умолчанию .memoly-test-release/full-review.txt у владельца). Первая строка RELEASE_KEY=<review из плана>, затем REVIEWER_ID=<ID ревьюера>, REVIEWED_SHA=<исходный SHA>, OPEN_P0_P1_P2=0. Автор не составляет подтверждение сам. Проверяется привязка, личность подтверждает сам процесс ревью. Изменение механизмов выкладки требует также накопительного сравнения с живыми PROD SHA. После проверок и squash перейти в чистой рабочей копии на подтверждённый origin/main, затем обычный вызов. Подпись результата действует до суток в рамках той же сессии, только при том же дереве, исходных базах, составе и конфигурации. Чужие изменения не включать. После каждого выпуска сверить /preview-version.txt за паролем, 401 без входа и затронутый сценарий. Сохранить evidence в PR. Никакой автоматической публикации в PROD.
* Схема, зависимости, сеть и контроллер требуют отдельной подготовки. Для TEST согласованы только описанные ниже переходы. Любое другое изменение special или расхождение при сверке останавливает выпуск. Менять правила из рабочей ветки запрещено. Пропущенные проверки не считать успешными.
* Установка отделена от продуктовой задачи. Доверенная версия в домашнем каталоге .memoly-test-release/current содержит точные Git blobs из списка pinned контроллера. config.json задаёт только SSH-транспорт. Закрытый ключ Ed25519 хранится как Windows DPAPI key.dpapi вне репозитория и контейнера с кодом. В /opt/memoly-test установлены принадлежащие root receiver.py, receive.sh, publisher.pub и publisher.policy (SHA256 JSON-массива идентификаторов pinned). Обновлять только после FULL и проверки совпадения дерева и независимого ревью. Доступ администратора хоста и учётная запись владельца являются доверенными границами. Изоляция от них требует отдельной учётной записи.
* Перед переключением сервер проверяет подпись, версии, конфигурацию, внутренние сети, схему, свободное место и блокировки. Для API сохраняет копию БД, медиа и прежний compose.override.yml. Сбой готовности возвращает старые ссылки и образы без перезаписи данных. Номер TEST, хеш архива, проверенный коммит и дерево записываются в builds/<SHA>/manifest. При незавершённой операции сверить журнал и фактическое состояние. Не убирать блокировку работающего процесса.

### Переход TEST с 70 на 72 миграции

Сначала отдельно проверить контроллер на обеих живых базах PROD и TEST, получить независимое ревью и FULL. После merge и сверки дерева установить точные blobs из main на рабочей станции и сервере, обновить publisher.policy. Сохранить прежние файлы, права и ключи. Контроллер принимает подписанный манифест версии 2. Этот переход не разрешает выпуск в PROD.

В продуктовой ветке синхронизировать main. При `migration: true` план требует FULL и ровно пять входов special с закреплёнными в policy.mjs SHA-256 и режимами Git. Это две новые миграции `20261228120000_gift_events` и `20261228180000_max_introduction`, schema.prisma, webapp/package.json и bun.lock. В выделенном runner до check подготовить чистый detached HEAD точного кандидата и актуальный origin/main, выполнить `bun install --frozen-lockfile`. Проверяются установленные версии обоих пакетов QR. Далее действуют обычные независимое ревью, check, сверка дерева после squash и подписанная публикация из main.

Сервер сверяет журнал Prisma и структуру PostgreSQL 18. В образе без сети генерирует Prisma Client, проверяет конфигурацию, схему и все SQL. Под обеими блокировками останавливает API и mediaworker, проверяет отсутствие подключений, создаёт и проверяет копии БД, медиа и конфигурации. Затем запускает штатный Prisma migrate deploy только в TEST. До переключения проверяет результат и повторяет проверку после старта.

При потере ответа или частичном применении проверить `builds/<SHA>/` и фактическую схему. При `sql-unconfirmed`, промежуточной схеме, незавершённой операции или расхождении не запускать приложения и повторную публикацию до разбора. Если состояние подтверждено и прежние версии успешно возвращены, отметка `failed` позволяет повторить ту же подписанную поставку. При `schema-72` SQL повторно не применяется, резервные копии первой попытки остаются в каталоге предыдущей попытки. Автоматический откат возвращает только код и статику. Не восстанавливать БД поверх новых данных. После успешного перехода обычные публикации проверяют схему 72 без запуска миграций.

### Установка контроллера TEST для перехода 72 → 73

Это отдельная задача для TEST. Если установленный издатель остановился на расхождении pinned, оставьте его без изменений до merge. Не запускайте кандидат с ключом, не подменяйте файлы current и не переносите квитанцию со старой политикой.

1. Зафиксируйте живые SHA API и статики TEST, образы двух сервисов и конфигурацию только чтением. Проверьте владельца файлов, старые контрольные суммы и состояние 72 штатным receiver. Отдельно сверьте обе живые базы PROD. Если расходится уже установленный pinned-файл, включая deploy/selectel/frontend-safe-paths.txt, сверьте его историю с принятым main. Не меняйте правила PROD.
2. В изолированной копии чистого коммита с актуальным origin/main вычислите план через экспорт plan({api,web}) из deploy/test/policy.mjs. Получите независимое ревью точного SHA, дерева, обеих баз и состава изменений. Без SSH и ключей подготовьте штатный изолированный runner и новую базу preview_<16 строчных hex>_test по правилам ниже. Выполните в нём команду из блока ниже с фактическими значениями. Она заново вычислит план, проверит базы и SHA, запустит тесты контроллера и накопительный FULL через release-plan. Это проверка новой версии контроллера без установки, подписи и публикации. При расхождении или любом сбое остановитесь.
3. Только после FULL, независимого ревью, merge и подтверждения совпадения дерева сохраните старые файлы контроллера с правами и publisher.policy. Исключите одновременную публикацию через локальную блокировку busy и обе серверные блокировки .publish.lock и .selectel-deploy.lock. Не удаляйте действующие блокировки. Подготовьте отдельно полный набор pinned из Git blobs итогового main без преобразования переводов строк. Сверьте каждый файл и SHA-256 компактного JSON-массива идентификаторов blobs в порядке pinned. Замените комплект current и root-owned receiver.py, receive.sh, publisher.policy под блокировками. Не меняйте ключи, config.json, конфигурацию сервисов, данные или маршрут. При сбое до изменения схемы верните оба комплекта и прежнюю политику вместе. Дождитесь сверки файлов, владельцев, прав и политики, затем освободите блокировки и выполните обычный bash deploy/test/publish.sh plan. Установка сама по себе не публикует приложение.

```sh
node deploy/test/check.mjs "$TEST_API" "$TEST_WEB" "$SOURCE" "$MAIN" full "$DB_NAME" "$PROD_API" "$PROD_WEB"
```

### Публикация фотокниг в TEST

Только после установки контроллера синхронизируйте продуктовую ветку с main. Сверьте план. Для обеих живых версий требуется одинаковый набор закреплённых входов. Схема 72 после вишлиста допускает отдельный FULL без SQL для уже принятого #340 (package.json и bun.lock) либо прямой FULL на 73. Прямой переход включает package.json, bun.lock, backend/package.json, backend/prisma/schema.prisma и только новую миграцию 20261230121500_photo_books. После #340 изменяются те же входы, кроме корневого package.json. Смена зависимостей всегда требует backend и FULL. Пропуск с 70 на 73, обратный переход, другой режим файла или неизвестный blob останавливают выпуск.

Подготовьте чистый detached HEAD точного кандидата в выделенном Linux runner и выполните bun install --frozen-lockfile при изменившихся зависимостях. Контроллер сверяет SHA-256 воспроизводимых архивов до проверки и перед подписью. patch.tar содержит minimatch, brace-expansion и их зависимости. pdf.tar содержит pdf-lib с вложенным tslib, fontkit, standard-fonts, upng, DejaVu, fflate и pako. Архивы входят в подписанный API. Сервер сверяет их до распаковки, собирает без сети и проверяет байты в образе и отсутствие затеняющих копий. Загрузка пакетов на хосте запрещена.

Далее применяются штатные независимое ревью, bash deploy/test/publish.sh check, merge и публикация из проверенного main. Действуют те же проверки резервных копий, остановки пишущих сервисов, блокировок и журнала Prisma, что и при 70 → 72. Сверяются все 73 SQL и структура PostgreSQL 18. При неопределённом SQL не запускайте сервисы или повторный выпуск. При подтверждённом откате приложения схема и данные сохраняются. Повтор идентичного выпуска с отметками failed и schema-73 пропускает SQL. Старая версия контроллера без поддержки 73 после применения SQL непригодна. При приёмке проверьте закрытый доступ, номер выпуска и формирование PDF с кириллицей в тестовой семье.

## Выбор проверок до разработки и до merge

Из корня чистого checkout после `git fetch origin main` укажите полные SHA реально работающих backend и webapp согласно [памятке Selectel](SELECTEL_RELEASE.md). SHA из GitHub не заменяет версии контейнеров.

```sh
node scripts/release-plan.mjs plan "$BACKEND" "$WEBAPP" backend/src/modules/max/application/gift-share.ts
node scripts/release-plan.mjs plan "$BACKEND" "$WEBAPP"
```

Первая команда даёт предварительный прогноз с предполагаемыми путями. Вторая оценивает готовый коммит по содержимому. В отчёт входят обе версии прода и diff к актуальному origin/main, включая отмену чужих изменений. До merge сверить фактический diff, профиль и режим выкладки. Сомнительную границу разобрать до публикации.

| Проверка | Как использовать |
| --- | --- |
| FAST | Текст, допустимые литералы настроек, косметика. Для настроек выполняются регрессии MAX. Для PROD UI действует отдельный FRONTEND. |
| STANDARD | Обычная разработка. Для документированных парсеров — типы, тесты парсера и прямые зависимости. Независимое ревью подтверждает, что нет новых побочных эффектов и защищённых изменений. |
| FULL | Доступ, данные, приватные медиа, контракты, зависимости, инфраструктура, логика выпуска, защиты или восстановления. Пример — изменение обработчика, который выбирает фото из личного сообщения и сохраняет его. |
| FRONTEND | Только допустимый статический UI. Сохранить оба сравнения, квитанции, сборку, адресный браузерный сценарий и визуальную приёмку по памятке Selectel. |

Путь в TEST и путь в PROD проверяются раздельно. Новые правки защиты TEST проходят FULL. Уже принятые в main файлы изолированного deploy/test не требуют повторного FULL при следующей публикации продукта. Ветка только с TEST не выкладывает PROD. Профиль проверок и серверный режим full независимы.

### Независимое подтверждение

Для STANDARD, подготовки новой привязки и принятия exact-binding независимый ревьюер сверяет обе базы, фактическое изменение и совместимость данных. Команда plan выдаёт RELEASE_KEY после коммита. Ключ включает origin/main, базы сравнения, все файлы и режимы с учётом единственной ожидаемой вставки. Передайте путь к внешнему текстовому файлу через переменную окружения `MEMOLY_RELEASE_REVIEW`. Формат из четырёх строк задаёт ревьюер.

```text
RELEASE_KEY=<ключ из plan>
REVIEWER_ID=<проверяемый идентификатор независимого ревьюера>
PROTECTED_CHANGE=no
ROLLBACK_COMPATIBLE=yes
```

Автор не создаёт подтверждение сам. Отметьте источник и результат ревью в PR. Файл фиксирует решение, личность подтверждает сам процесс ревью. При наличии защищённого риска выполняется FULL. Новый код или новая база меняют ключ. После squash при выполнении условий переноса evidence запишите фактическое равенство деревьев и исходные базы в PR. Не выдавайте старый ключ за новый и не выполняйте повторно check при подтверждённом переносе.

### Точная привязка отката

Команда `node scripts/release-plan.mjs prepare "$BACKEND" "$WEBAPP"` предназначена для малого серверного изменения после проверки совместимости. Она оставляет одну незакоммиченную строку в существующем списке точных привязок. Вручную сверить пару образов, схему, миграции, хранилище, установщик и отсутствие изменений защит. Зафиксировать строку в этой же ветке, повторить plan. Только побайтовое совпадение с вычисленной вставкой получает правило exact-binding. Само правило не снижает профиль продуктовых файлов. Изменение кода защиты или неизвестная модель восстановления требует отдельного разбора. Команда не подтверждает готовность хоста.

### Выполнение

```sh
node scripts/release-plan.mjs check "$BACKEND" "$WEBAPP" standard
```

Последний аргумент — ожидаемый результат планирования (`fast`, `standard` или `full`). При несовпадении проверки не начинаются. Процедура использует общий верификатор. Для защищённого риска, обнаруженного на ревью поверх меньшего профиля, выполнить `bun run verify:local --base "$BACKEND" --frontend-base "$WEBAPP" --profile full --reason "<конкретный риск>"`. Для FRONTEND использовать раздел 3 памятки. Прогноз, dry-run и отчёт об отпечатке не дают PASS.

Записать в PR обе базы, main, SHA и дерево кандидата, фактические команды и их результаты. При неизменных исходниках применять правила переноса после squash из AGENTS.md. Не повторять те же проверки после одного только merge. При изменении базы, кода или окружения заново определить затронутые проверки. Подтвердить разрешение на PROD, затем выполнить выпуск по памятке, включая проверку отката и публичного адреса.

## Повторное использование окружения

Для локальной Linux-проверки выделены контейнеры `memo-risk-320` и `memo-risk-pg-320`. PostgreSQL 18 работает с синтетическими данными в tmpfs. Запускать БД первой, затем runner. Перед использованием подтвердить изоляцию и чистоту `/tmp/qa`, доставить объекты Git bundle из актуального checkout, обновить origin/main обычным fast-forward, перейти в detached HEAD точного проверяемого SHA. Сверить tree с основным checkout. Во время запуска запрещены параллельные операции в этом runner.

Использовать проверенный Node 22 из `/opt/node-v22.23.4-linux-x64/bin`, Bun 1.4 и браузеры в `/opt/playwright`. Не переносить файлы .env. Для тестов указать только выделенную базу с суффиксом _test. Проверить `bun install --frozen-lockfile` при изменении зависимостей или состояния окружения, переиспользовать локальный кэш. После проверки остановить runner и БД. Повторно используются инструменты и зависимости, а не неподтверждённые результаты старых прогонов.

Use this path when the location is known, the change is bounded, and it needs no product or architecture decision or uncertain ownership. Small work must not change actual auth, session, ACL, persistence, private-media, contract, dependency, deployment, recovery, scope/verifier safety logic, or other protected behavior. Read-only metadata preparation is not a protected logic change. Unresolved uncertainty stops for a concrete ruling; confirmed protected changes use FULL.

One executor may implement an eligible change directly. Leave a short scenario and affected-check note. Skip separate scout, specification, planning document, and worker handoff when the surface is known. Use at most one independent short review when risk warrants it or an actual release gate requires it.

При локальном ревью после сбоя повтори только упавший сценарий и проверки, затронутые правкой. Например, если проверка альбома перепутала два ответа, исправь ожидание и запусти этот тест отдельно. Не перезапускай весь FULL после исправления теста, смены SHA или устранения сбоя окружения. Укажи версию каждого прогона и отметь непройденные этапы как NOT RUN. Для merge и выпуска действуют обязательные проверки итогового кандидата из AGENTS.md.

Run one meaningful check set for the affected behavior. For example, use `git diff --check` for documentation or passive non-executable text, or the existing focused module/typecheck command for a known isolated code or message-literal change. Do not invent a wrapper or profile to bypass a gate. Generic `verify:local` remains strict when used; do not claim it passed if it was not run or use `--profile` to downgrade it. Docs-only changes need no app tests or deployment.

For release preparation metadata only, the local `teamlead-development/scripts/prepare-selectel-release.mjs` helper accepts `--repo PATH --base FULL_SHA [--candidate FULL_SHA]` (default candidate `HEAD`). It reads the accepted `origin/main` fingerprint function and reports fingerprints and changed blobs/deletions. Its output is not approval, a gate result, a compatibility decision, a patch, or deployment. Actual verifier/scope/recovery/deployment safety logic changes remain protected and require FULL plus relevant proof and review.

For eligible presentation-only UI releases, retain the existing FRONTEND scope, receipts, host lock, disk/source checks, immutable images, and smoke protections. Evidence transfer follows [AGENTS.md, «Перенос source-bound evidence после squash»](../../AGENTS.md#перенос-source-bound-evidence-после-squash). Full-service deployment is a release mode, not the FULL verification profile. Recovery, readiness, backup, SQL, and ownership safeguards remain mandatory. Mechanical source binding for an already proven recovery model is evidence metadata and does not authorize guard changes.

Reuse ready services and caches when inputs are unchanged. PostgreSQL tests use a unique `*_test` database and isolated ports/storage. Preserve shared ready servers and clean only task-owned artifacts. On WSL, keep the environment alive before starting a native database, and migrate the test database before starting a fixture web server.

Measure start through confirmed result, including discovery, setup, review, checks, and authorized publication/deployment. Report cleanup/report tail and server-only time separately when useful. Keep handoffs brief; screenshots, matrices, or long reports are needed only when actual acceptance or risk requires them. Historical evidence is not procedural authority.
