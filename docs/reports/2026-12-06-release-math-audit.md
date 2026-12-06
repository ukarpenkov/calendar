# Аудит математической корректности к релизу 14.0 (versionCode 15)

- **Дата:** 2026-12-06
- **Аудитор:** math-auditor (субагент lead)
- **Область:** календарная арифметика bundled-данных 2027, агрегация месяца/года, отпускная математика, UI-метрики
- **Артефакты:** регрессионный property-тест [`__tests__/releaseMathAudit.test.ts`](../../__tests__/releaseMathAudit.test.ts), настоящий отчёт
- **Режим:** аудитор не менял `src`, существующие тесты, конфиги и ассеты (только новый тест и отчёт). Найденный дефект D1 исправлен lead 2026-12-06 в `src/pages/month/ui/monthDetailLayout.ts`; регрессия закреплена тестом.
- **Статус прогонов:** все гейты зелёные — новый тест `41 passed / 41 total`, полный jest `42 suites / 317 tests passed`, `tsc`/`eslint` — 0.

## Вердикт

**Математика корректна; найден и исправлен 1 дефект уровня P3 (edge-case, multi-window/freeform). Все гейты релиза зелёные.**

- Все 5 bundled JSON (365 дней каждый) проходят property-проверки: каждый день соответствует реальной дате, ISO-weekday (1 = Пн … 7 = Вс, UTC), типу, `workHours` (8 / 7 / 0), `isShortened`; месяцы, годовые суммы и ISO-недели согласованы.
- Отпускная математика (рабочие/отпускные дни, включительные границы, пересечения, доступность до следующего отпуска/конца года, високосные 2000/2024/2100) совпадает с независимыми эталонными реализациями.
- UI-метрики `yearGridMetrics` и `monthDetailLayout` не дают NaN/деления на 0, укладываются в задокументированные клампы, sum-of-widths для split равна контейнеру, экстремальные полноэкранные размеры (320×640, 844×390, 1080×2400, 1600×2560, планшет, split-screen, малая высота) корректны.
- **Дефект D1 (исправлен lead 2026-12-06):** в узком альбомном окне (`windowWidth` 221…311 dp, достижимо в свободном/многоконном режиме Android, min ~220 dp) `getMonthContentMaxWidth()` возвращал захардкоженный минимум 280 dp, который больше доступной ширины контейнера → календарь обрезался справа. Было/стало, минимальный фикс и регрессионный тест — ниже.

Итоговое состояние после фикса D1 (lead, 2026-12-06):

```text
npx jest __tests__/releaseMathAudit.test.ts   # 41 passed / 41 total
npx jest --silent                             # 42 suites / 317 tests passed
npx tsc --noEmit                              # 0
npx eslint .                                  # 0
```

Историческая справка: до фикса этот же тест был `40 passed / 1 failed` ровно на кейсе `регрессия D1` (так дефект и был зафиксирован), полный прогон — `42 suites / 317 tests, 1 failed`.

> Замечание к постановке задачи: заявленный базлайн «41 suite / 277 тестов» фактически на текущем дереве — **41 suite / 276 tests** (проверено `npx jest --silent` до добавления нового файла). Расхождение на 1 тест, на аудит не влияет.

## Методика и доказательства

Property-тест построен на **независимых эталонных реализациях** (не вызывает проверяемые функции для вычисления ожиданий):

- ISO-дата/неделя/weekday: `Date.UTC` + ISO-8601 (четверг недели, `Math.floor(diffDays / 7) + 1`), группировка дней месяца по понедельнику ISO-недели;
- дни в месяце/году: `new Date(Date.UTC(year, month, 0))`, 29 февраля;
- часы: `workday → 8`, `shortened → 7`, иначе `0`;
- отпуска: замкнутые интервалы `[start, end]`, независимый подсчёт дней циклом, «день до праздника» через `+1 день` в UTC;
- UI: инварианты (диапазоны клампов, конечность, целочисленность, монотонность, `calendar + gap + side === fullContent`, `maxWidth ≤ fullContent`), а не копия формул.

Прогоны:

| Команда | Результат |
|---|---|
| `npx jest __tests__/releaseMathAudit.test.ts` | **41 passed / 41 total** (после фикса D1; до фикса — 40 passed / 1 failed) |
| `TZ=UTC npx jest __tests__/releaseMathAudit.test.ts` | 41 passed (до фикса — 40/1) |
| `TZ=Asia/Tokyo npx jest __tests__/releaseMathAudit.test.ts` | 41 passed |
| `npx jest --silent` | **42 suites / 317 tests passed** |
| `npx tsc --noEmit` | exit 0, без ошибок |
| `npx eslint .` | exit 0 |
| `npx jest --silent` (базлайн до нового файла) | 41 suite / 276 tests passed |

Тест детерминированный: без снапшотов, без `setTimeout`/сна/сети, только чтение bundled JSON `fs.readFileSync`, фиксированные диапазоны и seeded-LCG для «случайных» отпускных диапазонов.

## Таблица проверок

| # | Проверка | Инвариант / эталон | Результат |
|---|---|---|---|
| 1 | Контракт 5 bundled JSON | ровно 5 файлов, `year: 2027`, уникальные даты, `weekends` только сб/вс, `preholidays` не пересекаются с праздниками/выходными, имена непустые | ✅ |
| 2 | Нормализация дня | дата = реальный UTC-день, `year/month/day/weekday` согласованы, 365 дней без пропусков/дублей | ✅ |
| 3 | Тип дня и часы | приоритет holiday > shortened > weekend > workday; `workHours` = 8/7/0; `isShortened === (type === 'shortened')` | ✅ |
| 4 | Имена праздников | `name_ru`/`name_en` + локализованные `tr/id/ja/es` совпадают с JSON; у не-праздников все имена `null` | ✅ |
| 5 | Дни месяца | `getCalendarDaysForMonth` = григорианское число дней, дни 1..N, валидные месяцы 1/12, невалидные 0/13/−1 → `[]` | ✅ |
| 6 | Агрегаты месяца | `buildMonthDetail`: `totalDays`, `workingDays` (workday+shortened), `nonWorkingDays = total − working`, `workHours = Σ` | ✅ |
| 7 | Year summary | 12 месяцев, значения = month detail, `Σ totalDays = 365`, `Σ workingDays + Σ nonWorkingDays = 365`, `Σ workHours = 8·workday + 7·shortened` | ✅ |
| 8 | Year view cache | `monthDetails[1..12]` = `buildMonthDetail`, `monthSummaries` = `buildYearMonthSummaries`, без потерь месяцев | ✅ |
| 9 | ISO-недели | каждая дата ровно в одной неделе, 7 слотов, колонка = weekday, `isoWeek` = ISO-8601; все месяцы **1970…2100** | ✅ |
| 10 | `getUtcDaysInMonth` | 10 лет × 12 месяцев vs эталон; 2000/2024 = 29, 2100 = 28, 2400 = 29 | ✅ |
| 11 | `normalizeCalendarImport` границы | 1970/1999/2000/2023/2024/2099/2100/2400/9999: число дней, первый/последний день, 29 февраля только в високосные, типы/часы/weekday | ✅ |
| 12 | Пустые данные | `buildMonthWeeks([]) = []`; `buildMonthDetail(..., [])` = нули и `weeks: []`; summary = 12 нулевых месяцев; cache = `{}`/`[]`; без исключений | ✅ |
| 13 | Невалидные данные | 12 кейсов (1969/10000/дробный год, пропущенные поля, выходной не сб/вс, чужой год, дубликаты, `2027-02-30`, `2100-02-29`, пустое имя, битый JSON) → `CalendarImportValidationError` с нужным кодом | ✅ |
| 14 | Dedupe preholidays | пересечение с holiday/weekend вычищается валидацией, праздник остаётся holiday с `isShortened: false` | ✅ |
| 15 | `getLocalIsoDate` | локальные, а не UTC-геттеры (fake-Date с бросающими UTC-геттерами); в Europe/Moscow точные значения границы суток (+03) | ✅ |
| 16 | `getVacationDaysInRange` | все 5 календарей: весь год, месяцы, праздники, предпраздничные, 40 seeded-диапазонов — `totalDays/workDays/vacationDays/preHolidayDates` = эталон | ✅ |
| 17 | Границы отпуска | включительные концы, 1 день, 1 января и 31 декабря; обратный диапазон = нули; пустой календарь; диапазон вне года = 0 | ✅ |
| 18 | `overlapsVacation` | 66 пар дат × 2 периода, касание концов включительно, зазор, порядок периодов не влияет, пустой список | ✅ |
| 19 | `getMaxVacationDays` | эталон на сетке 4 лет (2000/2024/2027/2100) × 10 стартов × 9 наборов периодов; верхняя граница года, следующий отпуск, «внутри отпуска → 0», високосные 366/365 | ✅ |
| 20 | `findVacationPeriod` / `isDateOnVacation` / `getVacationColorForDate` | границы включительно, пустой список, перекрывающиеся периоды | ✅ |
| 21 | `vacationFormDates` | `daysBetweenDates` включительный (365/366), `addDaysToDate` (+29.02.2024, +31.12 → 01.01), round-trip на 10 стартов × 14 длин | ✅ |
| 22 | `yearGridMetrics` | 24 ширины × 8 fontScale × 9 columns: все поля finite, целочисленный `dayCellSize` ∈ [14, 22], клампы шрифтов, `maxFontSizeMultiplier = 1`, иерархия размеров | ✅ |
| 23 | `yearGridMetrics` монотонность | при росте ширины шрифты/ячейка не убывают; при росте fontScale не растут; при росте колонок ячейка не растёт | ✅ |
| 24 | `yearGridMetrics` вырожденные входы | width ≤ 0 и fontScale ≤ 0 → как для 320/1, без NaN/отрицательных; column ≤ 0 клампится | ✅ |
| 25 | `getYearGridTextStyle` | `fontSize`/`lineHeight = ceil(font·1.15)`, override `lineHeight`, Android-метрики (`includeFontPadding`, `sans-serif`) | ✅ |
| 26 | `monthDetailLayout` реалистичные размеры | 24 размера: положительные конечные ширины, `maxWidth ≤ fullContent`, минимум соблюдён, split только в альбоме, `cal + gap + side = fullContent`, `cal ≥ 150`, `side ≥ 160`, `cal ≤ 440` | ✅ |
| 27 | `monthDetailLayout` контракт | телефон портрет = вся ширина, планшет портрет = 440, альбом = мин. сторона − отступы; stack/split по ориентации; 320×240 → stack 280 (≤ 288) | ✅ |
| 28 | Масштабы | `getMonthCalendarScale` ∈ [0.78, 1], `getMonthSideScale` ∈ [0.72, 1], клампы для 0/отрицательных, монотонность | ✅ |
| 29 | Крайние окна | 0×0, 1×1, отрицательные, 10000×10000 → без исключений и NaN | ✅ |
| 30 | **D1 (регрессия)** | узкое альбомное окно (220…320 dp): `maxWidth`/ширина календаря не превышают контейнер | ✅ (фикс lead 2026-12-06; до фикса ❌) |

## Данные bundled-календарей (для сверки сумм)

Все файлы: 365 дней; `workHours` = 8·workday + 7·shortened; `nonWorking = weekend + holiday` (праздник имеет приоритет над выходным типом).

| Регион | Файл | workday | weekend | holiday | shortened | workHours | nonWorking |
|---|---|---:|---:|---:|---:|---:|---:|
| RU/EN | `calendar2027.json` | 243 | 98 | 20 | 4 | 1972 | 118 |
| TR | `calendar2027TR.json` | 248 | 102 | 13 | 2 | 1998 | 115 |
| ID | `calendar2027IDN.json` | 241 | 97 | 26 | 1 | 1935 | 123 |
| JA | `calendar2027JP.json` | 243 | 103 | 18 | 1 | 1951 | 121 |
| ES (MX) | `calendar2027MX.json` | 256 | 101 | 8 | 0 | 2048 | 109 |

Особенности, проверенные тестом: праздники на сб/вс (RU 5, TR 2, ID 7, JA 1, MX 3) остаются типом `holiday` (приоритет выше `weekend`); RU `2027-02-20` — рабочая суббота (`нет` в `weekends`, есть в `preholidays`, 7 ч), что соответствует `docs/feat/calendar-2027.md`.

## Найденные дефекты

### D1 — `monthDetailLayout`: ширина календаря превышала контейнер в узком альбомном окне (P3, edge) — ИСПРАВЛЕН

- **Файл:** `src/pages/month/ui/monthDetailLayout.ts` — ветка `isLandscape` в `getMonthContentMaxWidth`: до фикса строки `49-50`, после фикса блок `49-57` (`let w` заменён на `availableWidth` + кламп по `fullContentWidth`).
- **Сценарий:** окно приложения в свободном/многоконном режиме Android (freeform / DeX / ChromeOS; минимальный размер окна ~220 dp), альбомная ориентация, ширина 221…311 dp. `fullContentWidth = windowWidth − 32 < 280`, но функция возвращала 280.
- **Было (до фикса):**

  ```ts
  let w = Math.min(fullContentWidth, minDimension - horizontalPadding);
  return Math.max(w, MONTH_CONTENT_MIN_WIDTH); // 280 — могло быть > fullContentWidth
  ```

- **Воспроизведение (фактические значения до фикса):**
  - `getMonthContentMaxWidth(300, 200)` → **280**, доступно 268 (переполнение 12 dp);
  - `getMonthDetailLayoutMetrics(221, 220)` → `layout: 'stack'`, `calendarColumnWidth: 280`, доступно 189 (переполнение 91 dp);
  - полный перебор 220…320 dp: нарушения только для альбомных окон шириной **221…311 dp** (макс. переполнение 91 dp). Для окон ≥ 312 dp, всех портретных и планшетных полноэкранных размеров нарушений не было.
- **Влияние:** `MonthResponsiveLayout` ставит `width: metrics.calendarColumnWidth` при `page { overflow: 'hidden' }` — правая часть календарной сетки и подписи обрезались. Функциональной поломки данных нет (UI-верстка), поэтому приоритет низкий; на типовых телефонах/планшетах в полноэкранном режиме дефект не воспроизводился.
- **Стало (применённый фикс lead, 2026-12-06):**

  ```ts
  // Never exceed the column that is actually available: in narrow freeform /
  // multi-window landscape windows the min width must shrink, not overflow the
  // page and clip the calendar.
  const availableWidth = Math.min(fullContentWidth, minDimension - horizontalPadding);
  return Math.max(
    0,
    Math.min(Math.max(availableWidth, MONTH_CONTENT_MIN_WIDTH), fullContentWidth),
  );
  ```

  Для `windowWidth ≥ 312` результат идентичен прежнему; для 221…311 dp ширина сжимается до доступной, а не переполняет её. Симуляция подтвердила, что все инварианты property-теста (включая полноэкранные размеры) проходят.
- **Регрессионный тест:** `__tests__/releaseMathAudit.test.ts` → `monthDetailLayout: ширины, split/stack и округления › регрессия D1: узкое альбомное окно (freeform/split-screen) не шире контейнера`. До фикса падал (40 passed / 1 failed), после фикса проходит (41 passed / 41 total).
- **Статус:** исправлен lead 2026-12-06; проверено прогоном `npx jest __tests__/releaseMathAudit.test.ts` → 41/41.

## Наблюдения и ограничения (не дефекты релиза, без изменения статуса гейта)

1. **`getMonthContentMaxWidth` при `windowWidth < 32`** (портретная ветка) возвращает отрицательную ширину (`fullContentWidth`); фикс D1 закрыл только альбомную ветку. Недостижимо: минимальный размер окна Android ~220 dp. Для устойчивости можно добавить `return Math.max(fullContentWidth, 0)` и в портретной ветке.
2. **NaN во входах UI-метрик** (`getYearGridMetrics(NaN, …)`, `getMonthCalendarScale(NaN)`) даёт NaN-поля — `Math.max(NaN, 320)` не клампит. `useWindowDimensions()` всегда возвращает конечные числа, поэтому не воспроизводится; при желании — guard `Number.isFinite` на входе.
3. **`getYearGridMetrics` клампит `windowWidth` до 320** (`safeWindowWidth`): в split-screen уже 320 dp метрики считаются как для 320 (фактический слот уже). Реальная раскладка использует `flex: 1` для колонок, поэтому переполнения нет; искажается только «давление» на шрифт (косметически). Типично для узких окон.
4. **`dayCellSize` имеет минимум 14 при фактическом слоте 11.14 dp** (320 dp, 2 колонки). В `YearMonthDayCell` ячейка растягивается по `flex`, `dayCellSize` используется как `minHeight`/радиус, поэтому ширины не переполняет; «квадратность» чипа в узком окне чуть нарушается (косметика).
5. **`getCalendarDaysForMonth` проверяет только количество строк** месяца, а не последовательность `day = 1..N`. Дубликат строки при совпадающем количестве пройдёт (тест на `monthFromYear` это фиксирует как ограничение). Импорт/БД гарантируют ровно один день на дату, поэтому не дефект.
6. **`buildYearMonthSummaries` фильтрует дни только по `month`, без проверки `year`** (в отличие от `getCalendarDaysForMonth`). Для валидного одногодового payload это эквивалентно; смешанный по годам `CalendarYear` недостижим через импорт/БД (валидатор отклоняет чужой год).
7. **`getVacationDaysInRange.preHolidayDates`** включает любой день диапазона, следующий за которым идёт праздник из диапазона, — в том числе сами выходные/праздники (например, 2 января перед 3 января). Сейчас поле нигде в UI не используется (`VacationScreen`/`VacationForm` берут только `totalDays`/`workDays`), существующие тесты фиксируют это поведение. Если поле понадобится — специфицировать семантику («только workday/shortened накануне праздника»).
8. **`normalizeCalendarImport` без предварительной валидации** может выдать `isShortened: true` при `type: 'holiday'` (пересечение preholiday+holiday не вычищается). Публичный конвейер (`parseValidateAndNormalizeCalendarImport`) валидирует первым шагом, пересечения вычищаются; прямой вызов с «сырым» объектом — вне контракта.
9. **`overlapsVacation`/`getMaxVacationDays`** корректны для упорядоченных диапазонов (`start ≤ end`); обратные диапазоны — ошибка вызывающего, форма валидирует порядок и год.

## Что осталось непокрытым

- **Реальный рендеринг RN** (Android/iOS): размеры, OEM-шрифты (OnePlus Slate/OPPO Sans), очень большой системный fontScale, RTL, а также Android-виджет. По ограничению задачи эмулятор/adb/gradle не запускались — проверена только чистая математика метрик, не фактические пиксели.
- **Слой БД/SQLite** (`repository.ts` → строки → `mappers.ts`): протестированы чистые агрегаторы; сквозной round-trip «записали в БД → прочитали → агрегировали» не покрыт (это отдельная существующая suite, математика строк — pass-through).
- **Правдивость праздничных дат относительно официальных источников** (постановление РФ, 内閣府 JP, SKB 3 Menteri ID, Diyanet TR, MX): аудит внутрисистемной согласованности и соответствия `docs/feat/calendar-2027.md`; внешняя сверка с первоисточниками в рамках аудита не выполнялась.
- **Экзотические таймзоны/DST**: `getNextDate` в `vacation-utils` использует локальный конструктор `new Date(y, m-1, d+1)`; проверено в Europe/Moscow и косвенно в UTC/Asia/Tokyo. Зоны с переходом в полночь/пропуском дня (например, Pacific/Apia) не покрыты.
- **Будущие годы**: тест прибит к 5 bundled-файлам 2027; для 2028+ нужны новые данные (инварианты теста переиспользуемы, но фикстуры обновляются отдельно).
- **Невалидные размеры окон < 32 dp и NaN** — см. наблюдения 1–2 (недостижимо, но API не защищён).

## Как воспроизвести

```bash
cd /Users/ukarpenkov/JS/calendar
npx jest __tests__/releaseMathAudit.test.ts   # 41 passed / 41 total
npx jest                                      # 42 suites / 317 tests passed
npx tsc --noEmit                              # 0
npx eslint .                                  # 0

# Историческое состояние до фикса D1: 40 passed / 1 failed
# (кейс «регрессия D1» в monthDetailLayout).
```
