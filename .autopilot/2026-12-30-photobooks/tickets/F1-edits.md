# F1 — Правки книги, доступность и отзыв доступа

**Требования:** R06, R15, R23, R28, R29, R30, R32, R34, R35, R45, R47, R53, R66, R70
**Зависит от:** —
**Зона:** `webapp/e2e/fixtures/photo-books.ts` · `packages/contracts/src/photobook-layout*.ts` · `webapp/src/features/photo-books` · `webapp/src/styles` · `webapp/e2e/helpers/photo-books.ts` · `webapp/tests` · `packages/contracts/src/photobooks.ts` · `packages/contracts/src/photobooks.test.ts` · `backend/src/modules/photobooks`
**Волна:** 5
**Ревью:** да — ремонт ветки
**Модель:** сильная

## Критерии приёмки
- [ ] P1 Craft · webapp/src/features/photo-books/Editor.tsx:73–74, draft.ts:42–45; backend/src/modules/photobooks/infrastructure/books.ts:49–60 · Автосохранение сбрасывает страницы до завершения полной пересборки, текущие правки не отображаются на странице. Сохранять доступный живой предпросмотр с применённым черновиком.
- [ ] P1 Craft · webapp/src/features/photo-books/Pages.tsx:14–19, books.css:176–179 · Область кнопки текста перекрывает фото между заголовком и рассказом, а все строки ведут к story. Разделить цели по строкам и targetId, проверить тап по фото и подписи.
- [ ] P1 Spec · webapp/src/features/photo-books/CreateBook.tsx:150–172, api.ts:48–50; backend/src/modules/photobooks/infrastructure/books.ts:21–26 · Деление отредактированной книги создаёт тома без edits. Переносить и валидировать относящиеся к каждому тому правки.
- [ ] P2 Spec · backend/src/modules/photobooks/render/stories.ts:25–42 · При выключенном общем «Текст» авторский заголовок главы остаётся в PDF. Скрывать авторские заголовки глав и восстанавливать при включении.
- [ ] P2 Security · webapp/src/features/photo-books/ReadBook.tsx:54–61, 110–135; BookImage.tsx:14–35 · После отзыва показа активная готовая книга остаётся видимой в Blob до следующего запроса. Проверять активный просмотр при возврате/периодически, очищать данные при отказе.
- [ ] P2 Accessibility · webapp/src/features/photo-books/Pages.tsx:79–83; backend/src/modules/photobooks/infrastructure/books.ts:103–105 · У читателя alt содержит только номер страницы. Передать проверенный текстовый слой страницы и обеспечить доступность рассказов диктору.
- [ ] P2 Spec · webapp/src/features/photo-books/CreateBook.tsx:217–231, selection.ts:22–43 · При обновлении состава теряются ручные правки без показа затронутой страницы. Перед потерей показать её и дать выбор.
- [ ] Дополнительная приёмка §16. Перед выгрузкой показать развёртку обложки и технологическую полосу отдельно от книги, обозначить пробный макет.
- [ ] R77. В образце на экране выбора периода до нажатия «Собрать книгу» сохранён кремовый фон с засечками. Для Минимализма нужны белая бумага и простой шрифт, как в готовой книге.
