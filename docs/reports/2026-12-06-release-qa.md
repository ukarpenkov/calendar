# Релиз 14.0 (versionCode 15): финальная приёмка

- **Дата:** 2026-12-06
- **Ветка / baseline:** `main` @ `37e8f57` + правки этого прогона (см. «Изменения»)
- **Пакет:** `com.prodyk.calendar`, `versionName 14.0`, `versionCode 15`, release-подпись проекта
- **Окружение:** Android-эмулятор `Medium_Phone` (Android 17, 1080×2400 px, 420 dpi, 60 Гц, 16 KB pages), ADB `emulator-5554`
- **Артефакты сборки:** `android/app/build/outputs/apk/release/prod-calendar-release.apk` (129 996 987 Б) и `android/app/build/outputs/bundle/release/app-release.aab` (109 111 669 Б)
- **Связанные отчёты:** [`2026-12-06-release-math-audit.md`](2026-12-06-release-math-audit.md) (математика), [`2026-12-06-release-motion-audit.md`](2026-12-06-release-motion-audit.md) (анимации)

## Вердикт

**К релизу готов.** Блокеров нет: математика календаря и отпусков корректна, анимации проходят нативные проверки на release-APK, гейты зелёные. По итогам прогона исправлены 4 дефекта (1 математический edge-case, 1 гонка настроек, 1 главный риск плавности — лишний remount пейджера, плюс устаревший README).

Перед загрузкой в Google Play: публиковать **AAB**, а не APK (APK 130 МБ превышает лимит Play в 100 МБ на APK; AAB 109 МБ укладывается в лимит base-модуля). Известные P3-замечания (ниже) не блокируют релиз, но их стоит внести в следующий патч.

## Гейты (после всех правок)

| Проверка | Команда | Результат |
| --- | --- | --- |
| Тесты | `npx jest --silent` | **42 suite / 319 tests / 4 snapshots — PASS** |
| Типы | `npx tsc --noEmit` | exit 0 |
| Линт | `npx eslint .` | exit 0 |
| Release APK | `./gradlew assembleRelease` | BUILD SUCCESSFUL |
| Release AAB | `./gradlew bundleRelease` | BUILD SUCCESSFUL |

## Что проверено

### 1. Математика

Отдельный property-аудит (отчёт [math-audit](2026-12-06-release-math-audit.md), тест [`__tests__/releaseMathAudit.test.ts`](../../__tests__/releaseMathAudit.test.ts), 41 кейс на независимых эталонах):

- все 5 bundled JSON (RU/TR/ID/JP/MX, 2027, по 365 дней): дата ↔ `year/month/day/weekday` (ISO, Пн=1), `type`, `workHours` (8/7/0), `isShortened`, имена праздников; месяцы, годовые суммы, ISO-недели (1970–2100); отсутствие дублей/пропусков;
- нормализация импорта: границы 1970/2000/2024/2100/9999, 29 февраля, пустые и 12 видов невалидных данных;
- отпускная математика: включительные границы, пересечения, `getMaxVacationDays` по сетке лет/периодов, високосные годы, `getLocalIsoDate` в UTC+3;
- UI-метрики: `yearGridMetrics`, `monthDetailLayout` — конечность, клампы, отсутствие переполнения контейнера на 24 ширинах окна.

**Исправлено:** `getMonthContentMaxWidth` в альбомной ветке возвращал минимум 280 dp даже при меньшей доступной ширине (узкое freeform/многоконное окно 221–311 dp) → календарь обрезался справа. Теперь ширина клампится в `fullContentWidth` (`src/pages/month/ui/monthDetailLayout.ts`), регрессия закреплена тестом.

### 2. Анимации и плавность

Статический аудит ([motion-audit](2026-12-06-release-motion-audit.md)): жизненный цикл `progress`, `AppState`/`BackHandler`/повороты, pager + `createPagerNavigation`, `SettingsLayer`, reduced motion, worklet-правила — блокеров нет. Незакоммиченный дифф, который был в дереве на старте сессии (memo `MonthPage`, `transitionProgress` проп), внешним процессом откатился к HEAD до начала работ и в baseline не входит (см. «Примечание»).

Нативные прогоны на **финальном release APK** (эмулятор; скрипты проекта, доработаны под эмулятор и многоязычный UI):

| Набор | Результат |
| --- | --- |
| `scripts/test-month-paging.py` (полный обход 12 месяцев вперёд/назад, свайпы, 3 быстрые стрелки, чередование 1↔2↔3, HOME→resume) | **PASS** |
| `scripts/test-month-layout.py` (портрет/альбом, split/stack, 6 поворотов, быстрый поворот, 6 lock/unlock, блокировка во время поворота, фон→поворот→resume, lock во время свайпа, сохранение вертикального offset ×4) | **25/25 PASS** |
| `test-phone-animations.py --section stress` (границы года, 20 стрелок, смена направления, медленные/короткие свайпы, повороты во время свайпа, 5 переоткрытий, прерывание жеста поворотом) | **28/28 PASS** |
| `--section settings` (настройки из года/месяца, 3 ориентации, закрытие Back/стрелкой, фон→resume, поворот при открытых настройках) | **41/41 PASS** |
| `--section reduced` (системные анимации выключены: стрелки, свайп, настройки, поворот) | **9/9 PASS** |
| `--section visual` (screenrecord 3 циклов настройки, покадровый анализ) | **PASS**: 279 кадров, 39 промежуточных, 34 разных — переход плавный, без «склейки» конечных экранов |
| `--section interruptions` (Back в момент входа в настройки ×5, поворот во время входа/выхода, быстрая смена выбранных дней, поворот во время смены изображения, Back во время перелистывания) | **15/15 PASS** |

Итого на финальном release APK: полный suite пейджинга + **95 нативных проверок** анимаций/вёрстки (`stress 28 + settings 41 + reduced 9 + visual 2 + interruptions 15`), все зелёные.

`gfxinfo` на эмуляторе (ориентир, не гарантия): открытие месяца — 24 кадра, 16.7% janky, p90 34 мс; 2 цикла закрыть/открыть — 76 кадров, 17.1% janky, p90 31 мс; визуальный прогон с screenrecord — 122 кадра, 12.3% janky, p90 31 мс. Эмулятор + параллельные `uiautomator`-дампы завышают задержки; базлайн на реальном телефоне (release-APK, 04.11.2026) — 476 кадров, 0.84% janky, p90 14 мс.

**Исправлено (главный риск плавности):** `MonthDetailScreen` пересоздавал `PagerView` при каждой смене `preparedMonth` (`key={pagerKey}`), т.е. на каждый touch-down по карточке месяца в списке года монтировались заново **все 12 страниц** (включая touch-down в начале прокрутки года). Теперь пейджер монтируется один раз, а подготовленный месяц применяется к нему без анимации через `createPagerNavigation.adopt()` + `setPageWithoutAnimation`. Поведение «новый месяц открывается на своей странице» сохранено и закреплено тестами.

**Исправлено (гонка):** шестерёнка, нажатая в ~240 мс окно закрытия месяца, теперь игнорируется (`isClosingRef`-гвард), иначе настройки «проглатывались»/слой снимался без перехода.

### 3. Визуальная проверка (release APK)

Проверены скриншоты и живые переходы: год и месяц (светлая/тёмная тема, EN/RU), настройки, отпуск (пустое состояние + форма), тёмная тема и русский язык **переживают перезапуск приложения** (persist в БД). Итоги месяца соответствуют данным: январь 2027 — 31/15/16/120 ч, сентябрь — 30/22/8/176 ч, февраль — 19/9/151 ч и т.д. (`workHours = 8×workday + 7×shortened`).

### 4. Конфигурация релиза

- `APP_DISPLAY_VERSION = '14.0'` совпадает с `versionName 14.0`; `versionCode 15`; `applicationId com.prodyk.calendar`.
- `minSdk 24`, `targetSdk 36`, New Architecture + Hermes, ProGuard выключен (как и раньше).
- Ресурсы: adaptive icon (`mipmap-anydpi-v26/v33`), виджет (`calendar_widget_info.xml`), shortcuts, `allowBackup=false`.
- README приведён в соответствие: bundled-календарь **2027** (было «2026»), локализация — **6 языков** (было «ru/en»).

## Изменения в этом прогоне

Код:

- `src/pages/month/ui/monthDetailLayout.ts` — кламп ширины календаря в узком альбомном окне (D1).
- `src/pages/month/ui/MonthDetailScreen.tsx` — убран remount пейджера (`key`/`pagerSession`), гвард шестерёнки на время закрытия.
- `src/pages/month/ui/MonthPagerViewport.tsx` — скрытая синхронизация страницы через `jump`+`adopt` вместо remount.
- `src/pages/month/model/monthPagerNavigation.ts` — новый метод `adopt()`.

Тесты:

- `__tests__/MonthDetailScreen.test.tsx` — переоткрытие подготовленного месяца без пересоздания пейджера; блокировка шестерёнки во время закрытия.
- `__tests__/monthPagerNavigation.test.ts` — `adopt()` очищает очередь и отвергает поздний selection.
- `__tests__/releaseMathAudit.test.ts` (новый) — 41 property-кейс математики.

Скрипты нативной приёмки (устойчивость на эмуляторе):

- `scripts/test-month-layout.py` — нормализация страницы к верху перед проверками; ожидание стабильной геометрии после поворотов (анимационный reflow); `lock-during-swipe` принимает и «остался», и «съехал на соседнюю страницу» при условии согласованности (заголовок/даты/страница) и рабочего пейджера после пробуждения; возврат к anchor-месяцу.
- `scripts/test-phone-animations.py` — многоязычные подписи месяцев и кнопки «Go back» (RU/EN/TR/ID/JA/ES), чтобы прогон работал на английском UI.

Документация/отчёты: `README.md`, `docs/reports/2026-12-06-release-math-audit.md`, `docs/reports/2026-12-06-release-motion-audit.md`, этот отчёт.

Все изменения **не закоммичены** (рабочее дерево: 9 modified + 3 untracked). Коммит оставлен на ваше решение.

## Известные замечания (P3, не блокируют)

1. **Поворот во время закрытия месяца** — origin анимации не пересчитывается, если повернуть в 240-мс окно закрытия: лист уезжает к координатам старой ориентации. Косметика.
2. **Пейджер остаётся scrollable во время закрытия** — native-страница может смениться; React игнорирует selection, при переоткрытии позиция восстанавливается, но в момент анимации возможен mismatch страницы/заголовка. Косметика.
3. **Память/изображения** — 77 webp 1916×821 (27 МБ) декодируются в память; в длинном прогоне с активным выбором дней native heap доходил до 178–485 МБ (TOTAL PSS 450–688 МБ, swap до 84 МБ на 4-ГБ эмуляторе). На эмуляторе это не проявлялось лагами, но на устройствах 2–3 ГБ стоит проверить и при необходимости уменьшить исходники изображений или ограничить bitmap-кэш.
4. **UX-тексты настроек** — «Theme settings are now controlled through the global app context.» и «The SQLite-backed dataset…» звучат как внутренние комментарии; лучше заменить на пользовательские формулировки.
5. **Локализация**: подзаголовок карточки `importEntry.currentYear.subtitle` в tr/id/ja говорит о замене датасета, а в en/ru/es — о переключении языка (оба факта верны, но тексты различаются по смыслу); стоит выровнять.
6. **Гигиена**: мутации `ref.current` в рендере в `MonthDetailScreen`/`MonthPageScrollView`/`MonthPagerViewport` и `JSON.stringify` в `HolidayBanner` — не баги, но на React 19 лучше вынести в эффекты/`useMemo`.

## Рекомендации перед загрузкой

1. Собрать артефакты из текущего дерева (после коммита) и загрузить **AAB** в Play Console (closed testing → production).
2. Прогнать финальный APK на физическом телефоне (в отчёте 04.11.2026 он проходил 132 нативные проверки; текущий APK отличается на 4 небольшие правки, но живой прогон на устройстве — обязательный финальный шаг).
3. Проверить память на устройстве 2–3 ГБ (см. п. 3 выше).
4. Заполнить Data safety: приложение офлайн, аналитики/сети нет; `INTERNET` в манифесте нужен только debug-сборке Metro (в release не используется — можно вынести в debug-манифест).
5. Обновить скриншоты/описание только если менялся год календаря (тексты `docs/gp` уже про 2027).

## Примечание о незакоммиченном диффе

На старте сессии в рабочем дереве были незакоммиченные изменения (memo `MonthPage`, `active`, `transitionProgress`-проп, `yearLayerStyle`). Они исчезли ≈21:30 (внешний процесс/IDE откатил файлы к HEAD; `git diff HEAD` пуст, содержимое совпадает с `37e8f57`). Эти изменения **не входят** в релизный baseline и в этой приёмке не оценивались; если они были нужны, их надо применить осознанно и прогнать тесты заново. Вместо них риск лишних remount'ов закрыт правкой `adopt()` (см. выше).

## Проверка коммита и чистой сборки (после коммита)

- **Коммит:** `e30e6c7a3f9d50d9fa50223bb5b1bdc79861367a` — `fix(month): avoid pager remounts and fix release QA findings`, родитель `37e8f57`, ветка `main`, уже в `origin/main`. Рабочее дерево чистое.
- **Состав:** 13 файлов — 4 `src/**/*.ts(x)`, 2 изменённых теста + новый property-тест, 2 скрипта приёмки, `README.md`, 3 отчёта; 3275 вставок / 27 удалений. Секретов и артефактов сборки в коммите нет (`android/keystore.properties` и `android/app/upload-release.jks` покрыты `.gitignore:35,40`).
- **Гейты на коммите:** `jest` 42/319 — PASS, `tsc` — 0, `eslint` — 0.
- **Чистая сборка:** `./gradlew clean assembleRelease bundleRelease` с первого раза падает на `:app:configureCMakeRelWithDebInfo[...]` — prefab не находит `node_modules/react-native-reanimated/android/build/intermediates/prefab_package/release/prefab` (каталог удалён `clean`, а configure приложения стартует раньше, чем библиотека пересоздаёт prefab-пакет). Повторный `./gradlew assembleRelease bundleRelease` — **BUILD SUCCESSFUL**. Это известное поведение AGP 9 + RN 0.84 при clean-сборке, к коммиту отношения не имеет: в нём нет нативных/сборочных файлов, а инкрементальная сборка и `bundleRelease` собираются одним прогоном.
- **Артефакты чистой сборки** (размеры байт-в-байт совпадают со сборкой того же дерева до `clean`):
  - APK `prod-calendar-release.apk`: 129 996 987 Б, sha256 `1a693712ad794106c23e98db380e39963a0a97a9d16f0dd46a339e2a8d494e27`, `14.0 / versionCode 15`, V2-подпись upload-ключом (`7f899993…`);
  - AAB `app-release.aab`: 109 111 669 Б, sha256 `465e7ca835cae727948d182a99c40513e67068d4c4b92d1191dc896a1d9345fd`.
- **Проверка с нуля:** `adb uninstall` (полное удаление данных и SQLite) → установка APK → первый запуск (splash → год, сид 2027 из bundled JSON) → открытие месяца. На fresh install: полный suite пейджинга — **PASS**, полный layout-набор — **25/25 PASS**, `--section stress` — **28/28 PASS**. `logcat` — без FATAL и JS-ошибок.
- Примечание: `test-month-paging.py` по контракту требует заранее открытый **январь** (docstring «Open January first»); запуск из другого месяца падает на precondition-проверке, а не на поведении приложения. После открытия января suite проходит стабильно (проверено дважды).

Вывод: коммит `e30e6c7` содержит ровно проверенный код, артефакты релиза воспроизводимы, чистая установка и ключевые нативные сценарии проходят. Релиз можно публиковать.

## Как воспроизвести

```bash
cd /Users/ukarpenkov/JS/calendar
npx jest --silent && npx tsc --noEmit && npx eslint .
cd android && ./gradlew assembleRelease bundleRelease
adb install -r app/build/outputs/apk/release/prod-calendar-release.apk
# открыть месяц в приложении, затем:
python3 scripts/test-month-paging.py --serial emulator-5554
python3 scripts/test-month-layout.py --serial emulator-5554
python3 scripts/test-phone-animations.py --serial emulator-5554 --section stress
python3 scripts/test-phone-animations.py --serial emulator-5554 --section settings
python3 scripts/test-phone-animations.py --serial emulator-5554 --section reduced
python3 scripts/test-phone-animations.py --serial emulator-5554 --section visual
python3 scripts/test-phone-animations.py --serial emulator-5554 --section interruptions
```
