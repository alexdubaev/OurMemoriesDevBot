# Выпуск на Selectel: памятка

Короткая выжимка обычного выпуска на `app.memoly.ru`. Миграции с особыми границами, восстановление, первичная настройка хоста и все детали описаны в [Selectel runbook](../../deploy/selectel/README.md). Если памятка и runbook расходятся, прав runbook.

## 1. Выбрать режим

- **Короткий (`frontend`).** Весь diff от реально работающих backend и webapp проходит `deploy/selectel/frontend-scope.sh`: только пути A и R, для каждого диапазона с R есть квитанция независимого ревью. Обновляется только static. Backend, worker, scheduler, БД и миграции не трогаются.
- **Полный (`full`).** Всё остальное. Третий аргумент `true` (миграция) — только если в выпуске есть новая миграция.

Перед разработкой и до merge выполните `node scripts/release-plan.mjs plan "$BACKEND" "$WEBAPP"` с полными SHA из раздела 2. Для предварительного прогноза добавьте пути планируемых файлов. Порядок FAST, STANDARD, FULL, независимого ревью и подготовки привязки приведён в [малом workflow](SMALL_CHANGE_WORKFLOW.md). Профиль FRONTEND применяется по разделу 3. Серверный режим full сам по себе не запускает профиль проверок FULL. Перенос результатов после squash выполняется по AGENTS.md.

## 2. Узнать, что сейчас работает

Если Windows OpenSSH сообщает `connect to host app.memoly.ru port 22: Permission denied`,
сначала проверь доступ по инструкции [Windows SSH via WSL](../../deploy/selectel/README.md#windows-ssh-via-wsl).

```sh
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@app.memoly.ru \
  'docker inspect --format "{{.Config.Image}} {{.Image}}" memoly-backend-1 memoly-static-1'
```

Записать полные SHA backend и webapp. Не брать их из checkout на сервере.

## 3. Короткий выпуск

1. В чистом checkout кандидата:

   ```sh
   bun run verify:local --profile frontend --base '<SHA backend>' \
     --frontend-base '<SHA webapp>' [--frontend-review '<каталог квитанций>'] \
     --journey webapp/e2e/<сценарий>.spec.ts
   ```

2. Для диапазонов с R: `bash deploy/selectel/frontend-scope.sh inspect '<база>' '<кандидат>'` для каждой базы, независимое ревью, установка отчёта и квитанции в `/opt/memoly/frontend-reviews` (root, 0600). Формат — runbook, «Short frontend releases», шаг 2.
3. Squash merge, перенос результата проверки на итоговый SHA.
4. Из чистого `main`:

   ```sh
   SHA=$(git rev-parse HEAD)
   git show "$SHA:deploy/selectel/ci-release.sh" |
     ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@app.memoly.ru \
       bash -s -- "$SHA" DEPLOY false id911018762027_bot frontend
   ```

5. В журнале выпуска проверить: разные SHA backend и frontend, smoke, готовность отката фронтенда.

Откат: тот же вход с пятым аргументом `frontend-rollback`.

Первый выпуск после изменения `frontend-safe-paths.txt`, `frontend-scope.sh`, `frontend-release.sh` или `scripts/verify-local.mjs` идёт только полным: короткий режим не принимает диапазон, в котором менялись его собственные правила.

## Быстрый выпуск настроек MAX

Для изменения одного файла `backend/src/bot-settings.ts` оставьте четыре строки в прежнем порядке. Допустимы порог 3–5 слов для однострочного заголовка Ozon, формулировка выбора ребёнка с сохранением срока, подсказка о фото и одна из команд /gift, /wish, /wishlist. Произвольный код и новые адреса магазинов сюда не входят.

Специальная проверка `bash scripts/check-max-settings.sh <полный-SHA-работающего-backend>` предназначена только для этой узкой замороженной версии. Если состав продукта изменился, примените общий план до merge. Провал тестов, ошибки чтения или нарушение защит требуют исправления. Повторять одни и те же тесты без изменения исходников не нужно.

Используйте обычный DEPLOY false из раздела 4 с явным разрешением владельца. Проверка на хосте сверяет остальные файлы продукта с измеренной версией и сохраняет проверки S3, образов, миграций, резервного копирования и отката. Режим frontend здесь неприменим.

## 4. Полный выпуск

1. Убедиться, что отпечаток кандидата принят `rollback_source_compatibility_profile`. Для уже доказанной модели отката малой правки подготовить единственную точную строку по [малому workflow](SMALL_CHANGE_WORKFLOW.md) до merge. Изменение логики восстановления или новой границы совместимости требует FULL и независимого ревью по разделу «Measured application rollback compatibility». Фактическая проверка хоста остаётся обязательной.

2. Из чистого `main`:

   ```sh
   SHA=$(git rev-parse HEAD)
   test -z "$(git status --porcelain)"
   git show "$SHA:deploy/selectel/ci-release.sh" |
     ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@app.memoly.ru \
       bash -s -- "$SHA" DEPLOY false id911018762027_bot
   ```

3. Проверить журнал выпуска и статус миграций.

## 5. Запуск с Windows

Команды выше рассчитаны на Git Bash. Из PowerShell не передавай `ci-release.sh` конвейером: в stdin попадут BOM и CRLF. Сохрани скрипт в файл из Git Bash и передай его через `cmd /c "ssh … bash -s -- … < файл"`.

## 6. Что записать после выпуска

Режим, развёрнутые SHA backend и frontend, выполненные проверки, результат promotion, smoke и готовности отката, ограничения.
