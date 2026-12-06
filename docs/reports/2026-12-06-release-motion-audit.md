# Аудит анимаций и плавности — релиз 14.0

Дата: 2026-12-06. Аудитор: motion-auditor. Задача: `task-2`.
Стек: RN 0.84.1, React 19.2.3, New Architecture, Reanimated 4.5.1 + worklets 0.10.2,
react-native-pager-view 7.0.2 (androidx.viewpager2 1.1.0), react-native-safe-area-context 5.5.x.

---

## 1. Вердикт

### 1.1. Незакоммиченный дифф: **не предъявлен**

Заявленные в постановке незакоммиченные изменения в рабочем дереве **отсутствуют**:

- `git status --porcelain` на момент начала аудита: только чужой untracked-файл
  `__tests__/tmp-math-audit.test.ts`; `git diff HEAD` и `git diff --cached` — пусто.
- HEAD = `37e8f57` (`chore(assets): update store 10-inch screenshots for release`, main).
- В `src/pages/month/ui/MonthDetailScreen.tsx` нет memoized `MonthPage`, нет `active`
  (есть `const activeMonth = month`, строка 203), `transitionProgress` не передаётся
  пропом; в `src/app/ui/AppReadyLayers.tsx` нет `monthTransitionProgress` и
  `useAnimatedStyle` (файл вообще не импортирует Reanimated); в
  `__tests__/MonthDetailScreen.test.tsx` нет тестов стабильности props и «позднего нажатия».
- mtime трёх заявленных файлов — 21:28–21:30 06.12.2026, но их содержимое
  побайтово совпадает с HEAD: внешний процесс/IDE откатил изменения.
- Lead подтвердил: дифф откатился около 21:30, восстанавливать в релиз не будем;
  релизный baseline — HEAD `37e8f57`.

**Вердикт по диффу: «не предъявлен» (не аудировался, в baseline не входит).**
Ни один вывод этого отчёта не относится к коду, которого нет в дереве.

### 1.2. Вердикт по фактическому HEAD: **можно в релиз, блокеров нет**

Проверена вся реальная анимационная цепочка HEAD: открытие/закрытие месяца,
shared value `progress`, `AppState`/`BackHandler`/rotation, pager + контроллер
навигации, `SettingsLayer`, reduced motion, worklet-правила, бюджет ре-рендеров.
Блокирующих дефектов не найдено. Найден один функциональный дефект гонки низкого
приоритета (настройки, нажатые в 240-мс окно закрытия месяца), несколько
косметических/перф-рисков и непокрытых тестами сценариев — см. разделы 5–7.
Гейты на HEAD: `npx jest` 41 suite / 276 tests / 4 snapshots — PASS,
`npx tsc --noEmit` — PASS, `npx eslint .` — PASS (раздел 8).

Дополнительное основание для вердикта по плавности: последние изменения
motion-кода датированы 04–06.11.2026 (`de2aaf3`, `afdd71a`, `ae0b891`); после
07.11.2026 в `src/pages/month/**`, `src/app/ui/**`, `src/shared/ui/**`,
`src/shared/lib/ui/**`, `src/entities/calendar/ui/**` изменений нет — только
БД-миграции, ассеты и документация (`git log --since='2026-11-07 02:00'` по этим
путям пуст). То есть нативная валидация из
`docs/reports/2026-11-04-month-pager-rebuild.md` и
`docs/reports/2026-11-04-phone-animation-validation.md` (132 проверки на release-APK,
включая reduced motion, повороты, фон/возврат, настройки, прерывания) относится
ровно к тому motion-коду, который сейчас в HEAD. Новых замеров FPS в этом аудите
нет: эмулятор/adb/gradle по условию задачи заняты lead'ом и не запускались.

---

## 2. Что и как проверялось

- Чтение кода (ниже — ссылки `файл:строка`), сверка с контрактом
  androidx.viewpager2 1.1.0 (декомпилированный `ScrollEventAdapter` из
  `~/.gradle/caches/.../viewpager2-1.1.0.aar`; зависимость зафиксирована в
  `node_modules/react-native-pager-view/android/build.gradle:229`).
- Временный probe-набор Jest в `/tmp/motion-audit/head-audit.test.tsx` (15 тестов,
  не в репозитории) — прогон:
  `npx jest --rootDir /Users/ukarpenkov/JS/calendar --roots /tmp/motion-audit --testMatch '**/head-audit.test.tsx'`.
  Все 15 сценариев проходят и дают измеренные числа (кол-во рендеров,
  срабатывание late-callback и т.п.).
- Гейты на текущем дереве (раздел 8).
- Не проверялось (ограничение задачи): реальный FPS/gfxinfo, Android-жесты,
  сборка. По этим пунктам опора на существующие нативные отчёты и анализ кода.

---

## 3. Сводная таблица проверок

| № | Проверка | Метод / доказательство | Результат |
|---|----------|------------------------|-----------|
| 3.1 | Жизненный цикл `progress`: старт только из rAF, повторное открытие | `MonthDetailScreen.tsx:109,123-143`; probe «opening animation starts only from rAF…»: до кадра `withTiming(1)` не вызван, после — ровно 1 раз с `motion.open`; после `visible:false→true` — ещё один `withTiming(1)` | PASS |
| 3.2 | Сброс `progress=0` и `isClosing=false` при `visible=false`, отмена анимации | `MonthDetailScreen.tsx:124-128`; probe «normal close→reopen»: `withTiming(1)` вызван заново (2-й раз), залипания 0 нет | PASS |
| 3.3 | Back во время открытия (до rAF) | probe «Back before the opening frame»: закрытие стартует (`withTiming(0)`), кадр открытия не запускает `withTiming(1)`, completion вызывает `onBack` | PASS |
| 3.4 | «Поздний callback закрытия после повторного открытия» (visible false→true) | `finishClose` (`:163-165`) требует `visibleRef && isClosingRef`; `isClosingRef` сбрасывается эффектом `visible` (`:136`); probe «stale close completion after a visible-toggle reopen»: `onBack` = 0 | PASS |
| 3.5 | «Поздний callback закрытия после повторного открытия» через `covered` (настройки поверх) | probe «late close completion after settings covered the month»: после `update({covered:true})` completion всё равно вызывает `onBack` (1 раз) — **дефект D1** | FAIL (D1) |
| 3.6 | Закрытие на Back: навигация только после `finished===true`, повторный Back игнорируется | `:166-181` (`isClosingRef` гвард), `:192-199` (listener только при `visible && !covered`); probe «covered settings blocks Back for the month layer»: `withTiming(0)` не вызывается, `onBack` = 0 | PASS |
| 3.7 | `AppState`: снап в открытое состояние, пропуск при закрытии | `:239-247`; probe «AppState during close»: 0 новых `withTiming` во время закрытия; при открытом — снап `progress.value=1` (прямое присваивание) | PASS |
| 3.8 | Поворот при открытом месяце: снап в `progress=1`, без перезапуска анимации | `:229-237`; probe «rotation during closing keeps the closing animation untouched»: 0 новых `withTiming` | PASS |
| 3.9 | Поворот во время закрытия | `:171-178` origin пересчитывается только в начале закрытия, `:229-237` при `isClosing` ничего не делает | Косметика D2 |
| 3.10 | Размонтирование: отмена shared value | `:110`; probe «unmount cancels the shared-value animation»: `cancelAnimation` вызван | PASS |
| 3.11 | `useAnimatedStyle`/worklet-правила | `MonthDetailScreen.tsx:145-161`, `SettingsLayer.tsx:69-74`, `HolidayBanner.tsx:34-35` — worklet'ы читают только shared values; `SettingsLayer` ширину берёт с deps `[width]`; `runOnJS` только по завершению анимации (`:180`, `SettingsLayer.tsx:61`, `HolidayBanner.tsx:58`), не на кадр; JS-объектов/колбэков в worklet нет | PASS |
| 3.12 | `SettingsLayer`: прогресс, generation, отмена, unmount, stale callback | `SettingsLayer.tsx:35-68`; `__tests__/SettingsLayer.test.tsx` (4 теста: удержание слоя, повторное открытие, отменённый/поздний callback, stale completion) | PASS |
| 3.13 | Pager + `createPagerNavigation`: стрелки, прямой свайп, reduced motion, late selection | `MonthPagerViewport.tsx:42-137`, `monthPagerNavigation.ts`; `monthPagerNavigation.test.ts` (7), `MonthDetailScreen.test.tsx` (13 объявлений / 15 кейсов), `App.test.tsx` | PASS |
| 3.14 | Соответствие контроллера реальному контракту ViewPager2 1.1.0 | Декомпиляция `ScrollEventAdapter` (1.1.0): `notifyProgrammaticScroll` → `dispatchStateChanged(SETTLING)` затем `dispatchSelected(target)` сразу; drag-путь: `dispatchSelected` до `IDLE`; IMMEDIATE_SCROLL подавляет state-события. Логика `select/scrollState/next` (`monthPagerNavigation.ts:19-49`) рассчитана именно на это | PASS |
| 3.15 | `initialPage` при повторном открытии, late callbacks disposed pager | `MonthDetailScreen.tsx:96-101,408-416`; `MonthPagerViewport.tsx:42,67-73`; probe «pager remounts with the new initial page when prepared month changed while hidden»: pager пересоздан, `initialPage=0`, stale `onPageSelected` проигнорирован; probe «keeps same native pager when month changes while visible»: pager тот же, `initialPage=0` | PASS |
| 3.16 | `offscreenPageLimit=1`, все 12 страниц с реальным контентом, пустых заглушек нет | `MonthPagerViewport.tsx:132-137`; тест «all twelve pages contain real month content…» (`MonthDetailScreen.test.tsx:163-170`) | PASS |
| 3.17 | Reduced motion: pager, открытие/закрытие, reflow, press-анимации | `MonthPagerViewport.tsx:48,92,101,112` (`run(navigation.next(!reducedMotion))` в `:106-116`); `motion.ts:8,13,18,23,28,33,38,43` (`ReduceMotion.System`); `MonthResponsiveLayout.tsx:33-34`; `MotionPressable.tsx:22,30,41-49`; `IconCircleButton.tsx:31,40-67`; нативные прогоны reduced — PASS в отчёте 2026-11-04 | PASS |
| 3.18 | Бюджет ре-рендеров при выборе дня (memo `MonthDetailBody`) | probe: тап по дню → `grid +1` (одно тело), `MonthPageScrollView +12` (все обёртки перерисовываются, т.к. не memo); см. риск R4 | PASS с оговоркой |
| 3.19 | Бюджет ре-рендеров при смене месяца | probe: `grid +2` (старая/новая активная страница), `scroll +12`; смена статуса в App влезает в этот же commit | PASS с оговоркой |
| 3.20 | Год-слой в HEAD: нет скрытия через opacity, нет `useAnimatedStyle` | `AppReadyLayers.tsx:62-95` (только `pointerEvents`/accessibility по `yearCovered`), `YearHomeScreen` замемо́изирован (`:15`); month sheet непрозрачен уже при `p≈0.04` (`MonthDetailScreen.tsx:149`), фон затемняется `progress*0.12` (`:160`) | PASS (в HEAD нет механизма, который мог бы «залипнуть» в opacity 0) |
| 3.21 | Настройки поверх месяца: месяц не перезапускает анимацию, Back отключён | `AppReadyLayers.tsx:104-105` (`visible=true`, `covered=true`), `MonthDetailScreen.tsx:124` (эффект зависит только от `visible`), `:193` (BackHandler не регистрируется) | PASS |
| 3.22 | Подготовка скрытого месяца и её цена | `useCalendarSession.ts:171-180` (idle → `setPreparedMonth`), `MonthDetailScreen.tsx:96-101` (`pagerKey`), probe «year-screen press-in remounts hidden pager»: remount + `grid +12`, `scroll +12`; см. R1/R2 | Риск R2 |

---

## 4. Разбор ключевых мест HEAD

### 4.1. `MonthDetailScreen` — открытие/закрытие

- `progress = useSharedValue(0)` (`:109`), один на смонтированный экран; экран живёт
  всё время, пока `preparedMonth !== null` (в `AppReadyLayers` он не размонтируется
  при уходе на год), поэтому shared value переиспользуется между открытиями.
- Открытие: эффект `[visible]` (`:123-143`) выставляет `transitionOrigin`, сбрасывает
  `isClosingRef` и запускает `withTiming(1, motion.open)` **из `requestAnimationFrame`**.
  Это гарантирует, что нативный ScrollView уже спозиционирован (страница была
  смонтирована заранее), а не после пустого листа. Открытие не имеет completion-callback —
  и не нуждается в нём.
- Закрытие: `handleBack` (`:166-181`) ставит `isClosingRef=true`, при необходимости
  пересчитывает origin (если ориентация изменилась с момента открытия) и запускает
  `withTiming(0, motion.close)`. Коммит навигации — только в `finishClose` при
  `finished===true` (`:163-165`), поэтому отменённая/прерванная анимация не уводит
  на год.
- `visible=false`: `cancelAnimation`, `progress=0`, `isClosing=false` (`:124-128`).
  Это единственный путь сброса, и он выполняется после `onBack` → корректная
  последовательность «анимация → навигация → сброс».
- `AppState` (`:239-247`): при смене состояния и открытом месяце — снап в 1
  (защита от «застывшего» полупрозрачного листа после фона). При закрытии —
  пропуск, чтобы не спорить с идущим `withTiming(0)`.
- Поворот (`:229-237`): снап в 1 (reflow делает `MonthResponsiveLayout`), чтобы не
  перезапускать 320-мс анимацию на новой ориентации.
- `useAnimatedStyle` (`:145-158`): `opacity`, `borderRadius`, `translateX/Y`,
  `scaleX/Y` — только transforms/opacity, без layout-свойств; worklet читает
  `progress` и `transitionOrigin` (shared values), JS-замыканий нет.

### 4.2. `MonthPagerViewport` + `monthPagerNavigation`

- Нативная позиция — источник истины: `onPageSelected` (`:85-95`) принимает месяц,
  обновляет контроллер и только затем дергает `onMonthChange`; React никогда не
  скроллит pager на подтверждённую страницу (`run` вызывается только для
  `jump`/очередной команды).
- Стрелки: `request` накапливает цель, `next()` отдаёт максимум одну соседнюю
  анимированную команду и только в `idle`; следующая команда стартует по
  `onPageScrollStateChanged('idle')`. `dragging` сбрасывает очередь стрелок
  (`monthPagerNavigation.ts:40-49`).
- Reduced motion: `setPageWithoutAnimation` (`:110-113`), ожидание нативного
  selection сохраняется.
- `AppState active` (`:75-83`): `jump(navigation.selected)` без пересоздания страниц —
  сбрасывает прерванный жест/очередь.
- `initialPage` — только при монтировании (`:42`); повторный вход обеспечивается
  `pagerKey` (`MonthDetailScreen.tsx:101,409`) и `jump` в `useLayoutEffect` (`:67-73`).
- Сверка с androidx.viewpager2 1.1.0: для `setCurrentItem(x, true)` selection
  приходит **сразу после SETTLING**, до конца анимации; для drag — во время
  settling до IDLE; для `setCurrentItem(x, false)` state-события подавлены, а
  selection приходит сразу. Тесты и контроллер написаны под этот контракт
  (settling → select → idle); декомпилированный код подтверждает порядок, поэтому
  «выбор после idle» на практике не приходит (см. тест-пробел 7.3).

### 4.3. `SettingsLayer`

Один shared value, transform на UI-thread, номер поколения `generation` +
`mounted` + `current.closing` защищают от поздних completion'ов; `useAnimatedStyle`
с `[width]`; коммит `onClosed` только по `finished && closing` и только для
текущего поколения. Тесты покрывают удержание слоя, повторное открытие во время
закрытия, отменённый/поздний callback и stale completion. Дефектов не найдено.

### 4.4. `AppReadyLayers` (HEAD)

- Год-слой всегда смонтирован (`:78-95`); при `screen !== 'year'` ему отключают
  касания и accessibility, но **не** меняют opacity/visible — это HEAD-поведение,
  «залипания year-layer в opacity 0» в принципе нет, так как такой анимации нет.
- Месяц: `visible`/`covered` вычисляются из статуса (`:104-105`); при настройках
  поверх месяца месяц остаётся `visible=true, covered=true`, из-за чего его
  opening эффект не перезапускается (это правильно) и, одновременно, `finishClose`
  видит `visible=true` (это причина дефекта D1).
- `MemoizedYearHomeScreen` (`:15`) с устойчивыми пропами не ре-рендерится при
  каждом `onMonthChange` (props: `calendar`, `monthSummaries`, `vacationPeriods`,
  колбэки из `useCallback`) — это ограничивает бюджет ре-рендеров при листании.

---

## 5. Дефекты

### D1. Настройки, открытые во время закрытия месяца, «проглатываются», а месяц закрывается (гонка)

- **Файл/строки**: `src/pages/month/ui/MonthDetailScreen.tsx:163-165` (`finishClose`
  проверяет только `visibleRef`/`isClosingRef`), `:333-341` (`pointerEvents` слоя
  остаётся `auto` всё время закрытия), `:400-404` (`SettingsGearButton onPress={onOpenSettings}`
  без гварда), `:166-181` (`handleBack`); `src/app/ui/AppReadyLayers.tsx:104-105`
  (`visible=true` при `covered`).
- **Сценарий**: месяц открыт → системный Back (или кнопка «назад») запускает
  240-мс `withTiming(0)`; лист всё это время интерактивен и непрозрачен (opacity
  падает только при `p<0.04`). В окно 240 мс пользователь нажимает шестерёнку.
  `openSettings()` в `useCalendarSession` ставит `screen='settings'`, но в
  `AppReadyLayers` месяц остаётся `visible=true` (т.к. `settingsReturnScreen` — месяц),
  `covered=true`. `finishClose` смотрит только на `visible`/`isClosing` → по
  завершении закрытия вызывает `onBack=closeMonth` → `screen='year'`;
  `SettingsLayer` размонтируется без анимации закрытия. Итог: нажатие на настройки
  не открывает их, месяц закрывается, экран настроек может мигнуть на 1 кадр.
- **Доказательство**: probe `HEAD closing: late close completion after settings covered the month still closes it`
  (`update({covered:true})` → вызов сохранённого close-completion → `onBack` вызван 1 раз).
- **Минимальный фикс** (предпочтительно 1): не пускать открытие настроек в окно
  закрытия —
  ```ts
  const handleOpenSettings = useCallback(() => {
    if (isClosingRef.current) return;
    onOpenSettings();
  }, [onOpenSettings]);
  ```
  и передать `handleOpenSettings` в `SettingsGearButton` (`:400-404`).
  Альтернатива (2): в `finishClose` добавить проверку `coveredRef.current` (ref,
  потому что `finishClose` создан с `[]`); либо при `covered=true` во время close
  отменять закрытие и возвращать `progress` в 1.
- **Приоритет**: **P3** (гонка ~240 мс, без потери данных, UI-глитч). Не блокер,
  но стоит починить и закрыть регрессионным тестом.

### D2. Поворот во время закрытия: closes к координатам старой ориентации (косметика)

- **Файл/строки**: `MonthDetailScreen.tsx:171-178` (origin пересчитывается только
  на старте закрытия), `:229-237` (layout-эффект поворота ничего не делает при
  `isClosingRef`).
- **Сценарий**: Back → в течение 240 мс поворот устройства → `transitionOrigin`
  остаётся от старой ориентации, лист уезжает/сжимается к неверной точке.
- **Минимальный фикс**: в layout-эффекте поворота при `isClosingRef.current`
  выставить `transitionOrigin.value = getMonthTransitionOrigin(null, windowWidth, windowHeight)`
  (к центру) — 3 строки.
- **Приоритет**: P3 (косметика 240 мс, редко).

### D3. Во время закрытия pager и слой остаются интерактивными (косметика/рассинхрон на время анимации)

- **Файл/строки**: `MonthPagerViewport.tsx:126` (`scrollEnabled={visible}`),
  `MonthDetailScreen.tsx:336` (`pointerEvents`), `MonthPagerViewport.tsx:62-65`
  (`canNavigate` блокирует обработку событий при закрытии).
- **Сценарий**: в 240-мс окно закрытия пользователь свайпает pager: native-страница
  меняется, но `onPageSelected` игнорируется (заголовок/активный месяц остаются
  прежними), затем месяц закрывается; при повторном открытии `jump` возвращает
  страницу (`MonthPagerViewport.tsx:67-73`), поэтому после закрытия рассинхрона нет.
  Аналогично можно нажать день/шестерёнку (шестерёнка → D1).
- **Минимальный фикс**: учитывать закрытие в `scrollEnabled` (потребуется state,
  т.к. `isClosingRef` не вызывает ре-рендер) — либо оставить, т.к. glitch виден
  только во время анимации.
- **Приоритет**: P3 (косметика).

### P4-замечания (не дефекты, гигиена)

- Мутации во время рендера: `MonthDetailScreen.tsx:96-101` (`pagerSession.current`),
  `MonthPagerViewport.tsx:46-47` (`current.current`), `MonthPageScrollView.tsx:32-37`
  (`viewport.current`). В React 19 concurrent/StrictMode это анти-паттерн, хотя
  наблюдаемого эффекта нет.
- `HolidayBanner.tsx:27-28` — `JSON.stringify` источника на каждом рендере;
  `:35` — константный worklet `displayedStyle` можно заменить статическим style.
- `MonthPageScrollView.tsx:57-66` — throttled `onScroll` в JS каждые 32 мс (мелкий
  `Map.set`), правило «JS не получает покадровые offsets» не нарушено.
- `CalendarImageWarmup` + монтирование 12 страниц могут пересечься на старте
  (см. R6).
- Косметика перехода: `MonthDetailScreen.tsx:149` — лист непрозрачен уже при
  `p≈0.04`; первые ~4% открытия виден нижний слой. Это заложено дизайном
  (нативный прогон не выявил мерцания), менять не требуется.

---

## 6. Риски jank на 60 Гц (оценка)

| ID | Риск | Оценка | Evidence / комментарий |
|----|------|--------|------------------------|
| R1 | 12 страниц месяца монтируются целиком (у каждой ScrollView, сетка ~42 ячейки, HolidayBanner/Image); `offscreenPageLimit=1` ограничивает только нативный attach, React-дерево всех 12 страниц живёт всегда | Средняя, не на критическом пути открытия | `MonthPagerViewport.tsx:132-137`; подготовка заранее через `prepareMonth` (`useCalendarSession.ts:171-180`), монтаж происходит в idle/на press-in, а не в кадре 320-мс анимации открытия. Память: 12 декодированных баннеров |
| R2 | Каждый press-in по другой карточке месяца на экране года меняет `preparedMonth` → `pagerKey` → **remount pager и всех 12 страниц** (даже если месяц не открывают; при скролле это происходит на touch-down) | Выше средней для слабых устройств; P3 | probe «year-screen press-in remounts hidden pager»: `pagerRemounted=true`, `grid +12`, `scroll +12`; `YearHomeScreen.tsx:231` (`onPressIn → onPrepareMonth`), `MonthDetailScreen.tsx:96-101,409`. Оптимизация: не ремоунтить скрытый pager, а на открытии делать `jump` (он уже есть в `MonthPagerViewport.tsx:67-73`), сохранив `initialPage` первого монтирования; тест `reopening a prepared month…` придётся обновить |
| R3 | `onPageSelected → onMonthChange → setStatus` — ре-рендер `AppReadyLayers` + `MonthDetailScreen` + 12 обёрток/ScrollView + 2 тел прямо в момент нативного settle | Низкая/средняя; native-анимацию не останавливает | `useCalendarSession.ts:182-222`; probe: `scroll +12`, `grid +2`. Заголовок обновляется в начале settle (ViewPager2 присылает selection сразу после SETTLING) — это ожидаемо, не баг |
| R4 | Тап по дню: перерисовываются все 12 обёрток `MonthPageScrollView`, хотя меняется только активная страница | Низкая; именно это должен был убрать потерянный дифф | probe: `scroll +12`, `grid +1`. `MonthDetailBody`/`CalendarMonthGrid` мемоизированы (`MonthDetailBody.tsx:308`, `CalendarMonthGrid.tsx:29`) и не перерисовываются для неактивных страниц; memo `MonthPage` в HEAD нет. Если дифф вернут: по умолчанию `Object.is`-сравнение пропов безопасно — `palette`, `language`, `t`, `weekdayLabels`, `monthLayoutMetrics`, `vacationPeriods`, `detail` в HEAD стабильны по ссылке |
| R5 | Смена темы в настройках: context `palette` меняется → ре-рендер `YearHomeScreen` + всех 12 тел месяца одновременно с анимацией `ThemeSwitch` | Средняя, не измерялась | `ThemeProvider.tsx` (palette в `useMemo`), `ThemeSwitch.tsx:28-30`; month под настройками (`visible=true`), значит все 12 тел перерисовываются в одном commit. Возможен dropped frame на слабом устройстве; нативный отчёт переключение темы в настройках не стрессировал |
| R6 | `CalendarImageWarmup` (12 изображений по одному в idle) + монтаж 12 баннеров могут конкурировать на старте; warmup `paused={screen !== 'year'}` | Низкая | `AppReadyLayers.tsx:68-77`, `CalendarImageWarmup.tsx:16-38`; нативный прогон 14.0 старт не флагировал |
| R7 | Вертикальный скролл: JS получает `onScroll` каждые 32 мс | Низкая | `MonthDetailScreen.tsx:279` (`scrollEventThrottle={32}`), `MonthPageScrollView.tsx:57-66`; handler — один `Map.set` |
| R8 | Decode изображения дня при смене выбранного дня/картинки; warmup покрывает только месячные изображения | Низкая | `HolidayBanner.tsx:37-60` (два слоя, fade 160 мс; late-load отсекается по `latestSource`), `CalendarImageWarmup` — только `monthImageSources` (`AppReadyLayers.tsx:69`). Нативный отчёт покрывал быструю смену изображений + поворот — PASS |

Итог по jank: критического для 60 Гц не найдено; самый заметный JS-риск — R2
(remount скрытого pager на press-in/скролле экрана года), затем R5 (тема) и R1
(12 страниц/изображений). Ни один не является блокером релиза, но R2 стоит
убрать отдельным тикетом, если есть время.

---

## 7. Покрытие тестами и чего не хватает

Существующие наборы: `MonthDetailScreen.test.tsx` (13 объявлений / 15 кейсов),
`monthPagerNavigation.test.ts` (7), `monthTransition.test.ts` (1+5), `SettingsLayer.test.tsx` (4),
`App.test.tsx` (16), `pagerNavigation.test.ts` (5), `HolidayBanner.test.tsx` (4),
`monthDetailLayout.test.ts`, `MonthDayVacationOverlay.test.tsx` и др.
`SettingsLayer`, `monthPagerNavigation`, `monthTransition`, `HolidayBanner` покрыты хорошо.

Найденные пробелы (тесты не писались, только рекомендации):

1. **Нет ни одного теста на закрытие/открытие месяца как анимации**:
   `onBack` в `MonthDetailScreen.test.tsx:52` объявлен, но ни разу не проверяется;
   нет теста «Back запускает `withTiming(0)`, `onBack` — только по `finished===true`»,
   «completion с `finished=false` не навигирует», «Back до первого rAF», «повторный
   Back во время закрытия игнорируется», «`visible=false` отменяет анимацию и
   сбрасывает progress», «unmount отменяет», «AppState active снапит в 1».
   Добавить: `closing starts a 0-timing and navigates only on finished`,
   `interrupted closing does not navigate`, `back before opening frame still closes`,
   `appstate snap while open`, `rotation while opening snaps progress`.
2. **Нет теста на гонку D1** (настройки во время закрытия): «openSettings during
   month closing must not be followed by onBack» — сейчас падает на HEAD (после
   минимального фикса должен проходить).
3. **Нет теста на поворот во время закрытия** (D2) и на `covered` во время
   открытия (настройки, открытые в первые 320 мс).
4. **Pager-контракт событий**: нет теста, фиксирующего порядок
   `SETTLING → onPageSelected → IDLE` для программного `setPage` и
   «`setPageWithoutAnimation` присылает selection без idle» (IMMEDIATE_SCROLL).
   Сейчас тесты руками эмулируют «settling → select → idle», т.е. фактически
   кодируют этот контракт, но без комментария/отдельного кейса на
   programmatic-scroll порядок его легко сломать.
5. **Нет теста «две быстрые стрелки в reduced motion до прихода selection»**
   (`request` дважды → первая команда, `select` → сразу вторая команда
   без idle-события). Логика в `monthPagerNavigation.select` + `onPageSelected`
   это поддерживает, но не проверено.
6. **Нет теста `initialPage` после `prepareMonth` в скрытом состоянии** (App.test
   проверяет переиспользование инстанса и контент, но не нативную страницу);
   нет проверки, что `pagerKey` меняется при смене скрытого месяца (сейчас это
   поведение R2 — если его менять, нужен тест).
7. **Нет регрессионного теста на бюджет ре-рендеров** (memo `MonthDetailBody`):
   например, счётчик рендеров `CalendarMonthGrid`/`HolidayBanner` при выборе дня
   должен вырасти на 1, а не на 12. Это застраховало бы будущую memo-оптимизацию
   (потерянный дифф) и её отсутствие сейчас.
8. **Year-layer**: тестов на opacity/visible года нет (в HEAD нет и механизма);
   в `App.test.tsx:541-543` проверяются только `collapsable`, `pointerEvents`,
   accessibility. Если когда-нибудь появится скрытие года через shared value —
   нужен тест «после закрытия месяца year-layer снова видим» (риск залипания
   opacity 0), сейчас не актуален.
9. Нет автоматического измерения FPS: все замеры плавности — нативные скрипты
   (`scripts/test-phone-animations.py`, gfxinfo/видео). Для релиза это ожидаемо,
   но регрессии «по ощущениям» юнит-тестами не ловятся.

---

## 8. Гейты (базовая линия)

Проверки на HEAD `37e8f57` (рабочее дерево на момент прогона: motion-файлы чистые;
в дереве присутствуют чужие untracked/правки, см. 8.1):

| Команда | Результат |
|---------|-----------|
| `npx jest` (без untracked-файлов других аудитов) | **PASS**: 41 suite, 276 tests, 4 snapshots (14.7 s) |
| `npx tsc --noEmit` | **PASS** (exit 0, пустой вывод) |
| `npx eslint .` | **PASS** (exit 0, пустой вывод) |

Уточнение по `npx jest`:
- Чистый HEAD: 41 suite / 276 tests / 4 snapshots (в отчётах от 04.11 было 40/274;
  после них добавился `__tests__/databaseMigration.test.ts`, коммит `86b6b55` 27.11,
  +1 suite/+2 tests — это объясняет разницу).
- В 21:41 полный `npx jest` на дереве с чужим `__tests__/tmp-math-audit.test.ts`
  тоже дал 41/276 PASS.
- В 21:49 полный `npx jest` на дереве с untracked `__tests__/releaseMathAudit.test.ts`
  (параллельный math-аудит) даёт 42 suites / 317 tests и **1 падение в
  `__tests__/releaseMathAudit.test.ts`**. Это файл другого аудита, к анимациям
  отношения не имеет; в baseline не входит; ожидаемо починится lead'ом/автором.
- Прогон с исключением этого файла: `npx jest --testPathIgnorePatterns releaseMathAudit`
  → 41/276 PASS.

### 8.1. Состояние рабочего дерева (не мои правки)

На момент финальных прогонов: `M README.md`, `M scripts/test-month-layout.py`,
`M src/pages/month/ui/monthDetailLayout.ts` (правка lead'а по math-аудиту:
`getMonthContentMaxWidth` больше не выходит за доступную ширину в узком
landscape/freeform), `?? __tests__/releaseMathAudit.test.ts`,
`?? docs/reports/2026-12-06-release-math-audit.md`. Анимационный код не менялся.
Правка `monthDetailLayout.ts` меняет только геометрию (капы ширины колонки), не
логику анимаций; гейты выше прогнаны уже с ней — PASS. Для неё нужен нативный
прогон `scripts/test-month-layout.py` (multi-window/узкий landscape), это зона
math/layout-аудита, не motion.

---

## 9. Ограничения аудита

- Эмулятор/adb/gradle не запускались (по условию задачи их занимает lead).
  FPS/gfxinfo и реальные жесты в этом аудите не измерялись; выводы о плавности
  опираются на (а) нативную валидацию 04.11.2026 на том же motion-коде и
  (б) анализ кода/контракта ViewPager2.
- Отчёт не проверяет корректность восстановления потерянного диффа: его нет в
  baseline, вердикт по нему — «не предъявлен». Если lead решит вернуть memo
  `MonthPage`/`transitionProgress`/year-layer-opacity, нужен отдельный цикл
  ревью: дефолтное сравнение пропов `MonthPage` в HEAD-состоянии безопасно
  (все перечисленные props ссылочно стабильны), а вот year-layer через
  `useAnimatedStyle` требует корректных deps (`visible`/`covered`/progress) и
  теста «год снова виден после закрытия» — иначе есть риск залипания opacity 0.
- Часть сценариев (D1–D3, R2, R5) подтверждена кодом/probe-тестами, но не
  нативным прогоном; D1 стоит воспроизвести вручную на устройстве после фикса.

---

## 10. Источники

- `docs/reports/2026-11-04-month-pager-rebuild.md` — архитектура pager, правила анимаций.
- `docs/reports/2026-11-04-phone-animation-validation.md` — 132 нативные проверки,
  reduced motion, повороты, настройки, прерывания; release APK 14.0/versionCode 15.
- `docs/reports/2026-10-27-animation-polish.md` — правила motion/очередей/reduced motion.
- Код: `src/pages/month/ui/MonthDetailScreen.tsx`, `MonthPagerViewport.tsx`,
  `MonthPageScrollView.tsx`, `MonthDetailBody.tsx`, `MonthResponsiveLayout.tsx`,
  `HolidayBanner.tsx`, `monthTransition.ts`; `src/pages/month/model/monthPagerNavigation.ts`;
  `src/shared/ui/SettingsLayer.tsx`, `MotionPressable.tsx`, `IconCircleButton.tsx`,
  `ThemeSwitch.tsx`; `src/shared/lib/ui/motion.ts`; `src/app/ui/AppReadyLayers.tsx`;
  `src/app/model/useCalendarSession.ts`; `src/pages/year/ui/YearHomeScreen.tsx`.
- Тесты: `__tests__/MonthDetailScreen.test.tsx`, `monthPagerNavigation.test.ts`,
  `monthTransition.test.ts`, `SettingsLayer.test.tsx`, `App.test.tsx`,
  `pagerNavigation.test.ts`, `HolidayBanner.test.tsx`.
- Контракт ViewPager2: `react-native-pager-view@7.0.2` (android/build.gradle:229 →
  androidx.viewpager2:viewpager2:1.1.0), декомпилированный
  `androidx.viewpager2.widget.ScrollEventAdapter` из локального Gradle-кэша.
- Временный probe-набор: `/tmp/motion-audit/head-audit.test.tsx` (не коммитился,
  в репозиторий не входит).

---

## 9. Дополнение lead после аудита (2026-12-06)

По итогам отчёта в релизный baseline внесены два исправления (HEAD + эти правки); аудиторские выводы D2/D3/P4 оставлены как задокументированные риски P3, не блокирующие релиз.

1. **R2 исправлен (Performance, был главным JS-риском).** `MonthDetailScreen` больше не пересоздаёт `PagerView` при смене `preparedMonth`: удалён `key={pagerKey}`/`pagerSession`, а скрытая синхронизация страницы выполняется через новый `createPagerNavigation.adopt()` + `setPageWithoutAnimation` (файлы `src/pages/month/ui/MonthDetailScreen.tsx`, `MonthPagerViewport.tsx`, `src/pages/month/model/monthPagerNavigation.ts`). Ремонт 12 страниц при touch-down в списке года устранён; поведение «новый подготовленный месяц открывается на своей странице» сохранено. Регрессии: `__tests__/MonthDetailScreen.test.tsx` («reopening a prepared month jumps to its own page without rebuilding the pager»), `__tests__/monthPagerNavigation.test.ts` («adopting a page synced while hidden…»).
2. **D1 исправлен.** Шестерёнка игнорируется, пока идёт закрытие месяца: `handleOpenSettings` с гвардом `isClosingRef.current` (`MonthDetailScreen.tsx`), регрессия `__tests__/MonthDetailScreen.test.tsx` («settings stay closed when the gear is pressed while the month is closing»).

После правок: `npx jest` — зелёный, `npx tsc --noEmit` / `npx eslint .` — 0. Нативные прогоны на финальном release APK: `test-month-paging.py`, `test-month-layout.py` (с hardening стабильности снапшотов для эмулятора), `test-phone-animations.py`; детали — в итоговом отчёте релиза.
