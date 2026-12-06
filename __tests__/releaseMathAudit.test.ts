/**
 * Регрессионный property-аудит математики календаря к релизу 14.0 (versionCode 15).
 *
 * Покрывает:
 *  1) арифметику нормализации всех 5 bundled JSON (calendar2027{,TR,IDN,JP,MX}.json);
 *  2) агрегаты месяца/года и ISO-недели (month-detail, year-summary, year-view-cache);
 *  3) границы: високосные годы 2000/2024/2100, месяцы 1 и 12, пустые/невалидные данные,
 *     getLocalIsoDate в таймзоне UTC+3 (Europe/Moscow);
 *  4) отпускную математику и UI-метрики (yearGridMetrics, monthDetailLayout).
 *
 * Отчёт: docs/reports/2026-12-06-release-math-audit.md
 * Тест детерминированный, без снапшотов; ожидаемое «корректное» поведение зафиксировано
 * формулами-эталонами, независимыми от проверяемых реализаций.
 */

import fs from 'fs';
import path from 'path';
import { Platform } from 'react-native';

import {
  buildCalendarYearViewCache,
  buildMonthDetail,
  buildYearMonthSummaries,
  getCalendarDaysForMonth,
  getUtcDaysInMonth,
  type CalendarDay,
  type CalendarYear,
} from '../src/entities/calendar';
import { buildMonthWeeks } from '../src/entities/calendar/model/month-helpers';
import {
  CalendarImportValidationError,
  normalizeCalendarImport,
  parseCalendarImportJson,
  parseValidateAndNormalizeCalendarImport,
  validateCalendarImportData,
} from '../src/features/calendar-import';
import { getMaxVacationDays, overlapsVacation } from '../src/features/vacation/lib/vacation-availability';
import { getVacationDaysInRange } from '../src/features/vacation/lib/vacation-utils';
import {
  getMonthCalendarScale,
  getMonthContentMaxWidth,
  getMonthDetailLayoutMetrics,
  getMonthSideScale,
  MONTH_SPLIT_COLUMNS_GAP,
} from '../src/pages/month/ui/monthDetailLayout';
import { addDaysToDate, daysBetweenDates } from '../src/pages/vacation/ui/vacationFormDates';
import { getYearGridMetrics, getYearGridTextStyle } from '../src/pages/year/ui/yearGridMetrics';
import { BUNDLED_CALENDAR_JSON_FILENAME_BY_REGION } from '../src/shared/config/agreedLanguagesAndBundledCalendars';
import type { AppLanguage } from '../src/shared/lib/i18n';
import { getLocalIsoDate } from '../src/shared/lib/date/localIsoDate';
import {
  findVacationPeriod,
  getVacationColorForDate,
  isDateOnVacation,
} from '../src/shared/lib/date/vacationRange';
import { layout } from '../src/shared/lib/ui/layout';

// ---------------------------------------------------------------------------
// Константы и типы
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const BUNDLED_YEAR = 2027;
const ASSETS_CALENDARS_DIR = path.join(__dirname, '..', 'assets', 'calendars');

const REGIONS = ['ru', 'tr', 'id', 'ja', 'es'] as const;
type Region = (typeof REGIONS)[number];

const LANGUAGE_BY_REGION: Record<Region, AppLanguage> = {
  ru: 'ru',
  tr: 'tr',
  id: 'id',
  ja: 'ja',
  es: 'es',
};

type RawHoliday = {
  date: string;
  name_ru: string;
  name_en: string;
  name_tr?: string;
  name_id?: string;
  name_ja?: string;
  name_es?: string;
};

type RawCalendarJson = {
  year: number;
  holidays: RawHoliday[];
  weekends: string[];
  preholidays: string[];
};

type LocalizedNameKey = 'holidayNameTr' | 'holidayNameId' | 'holidayNameJa' | 'holidayNameEs';

const LOCALIZED_NAME_FIELDS: ReadonlyArray<{
  dayKey: LocalizedNameKey;
  jsonKey: 'name_tr' | 'name_id' | 'name_ja' | 'name_es';
}> = [
  { dayKey: 'holidayNameTr', jsonKey: 'name_tr' },
  { dayKey: 'holidayNameId', jsonKey: 'name_id' },
  { dayKey: 'holidayNameJa', jsonKey: 'name_ja' },
  { dayKey: 'holidayNameEs', jsonKey: 'name_es' },
];

// ---------------------------------------------------------------------------
// Эталонные функции (независимые от src)
// ---------------------------------------------------------------------------

function parseIsoUtc(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    throw new Error(`Невалидная ISO-дата: ${iso}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Несуществующая дата: ${iso}`);
  }

  return date;
}

function isoFromUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addIsoDays(iso: string, days: number): string {
  const date = parseIsoUtc(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return isoFromUtc(date);
}

/** ISO-8601: 1 = понедельник … 7 = воскресенье. */
function referenceWeekday(iso: string): number {
  const utcDay = parseIsoUtc(iso).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

/** ISO-8601: номер недели по четвергу этой недели (эталонная формула). */
function referenceIsoWeek(iso: string): number {
  const date = parseIsoUtc(iso);
  const utcDay = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - utcDay);

  const isoYearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const diffDays = Math.floor(
    (date.getTime() - isoYearStart.getTime()) / DAY_MS,
  );

  return Math.floor(diffDays / 7) + 1;
}

function referenceMondayOf(iso: string): string {
  return addIsoDays(iso, -(referenceWeekday(iso) - 1));
}

function referenceDaysInMonth(year: number, month: number): number {
  // day 0 следующего месяца = последний день запрошенного месяца.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function referenceDaysInYear(year: number): number {
  return new Date(Date.UTC(year, 1, 29)).getUTCDate() === 29 ? 366 : 365;
}

function referenceWorkHours(type: CalendarDay['type']): number {
  if (type === 'workday') {
    return 8;
  }
  if (type === 'shortened') {
    return 7;
  }
  return 0;
}

function allDatesOfYear(year: number): string[] {
  const result: string[] = [];
  const start = `${year}-01-01`;
  const total = referenceDaysInYear(year);

  for (let index = 0; index < total; index += 1) {
    result.push(addIsoDays(start, index));
  }

  return result;
}

function referenceWeekendDates(year: number): string[] {
  return allDatesOfYear(year).filter(iso => referenceWeekday(iso) >= 6);
}

function makeSyntheticDay(
  iso: string,
  type: CalendarDay['type'] = 'workday',
): CalendarDay {
  const date = parseIsoUtc(iso);

  return {
    date: iso,
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: referenceWeekday(iso),
    type,
    holidayNameRu: type === 'holiday' ? 'Тестовый праздник' : null,
    holidayNameEn: type === 'holiday' ? 'Test holiday' : null,
    holidayNameTr: null,
    holidayNameId: null,
    holidayNameJa: null,
    holidayNameEs: null,
    isShortened: type === 'shortened',
    workHours: referenceWorkHours(type),
  };
}

function makeSyntheticMonth(year: number, month: number): CalendarDay[] {
  const length = referenceDaysInMonth(year, month);
  const days: CalendarDay[] = [];

  for (let day = 1; day <= length; day += 1) {
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(
      2,
      '0',
    )}`;
    days.push(
      makeSyntheticDay(
        iso,
        referenceWeekday(iso) >= 6 ? 'weekend' : 'workday',
      ),
    );
  }

  return days;
}

type ReferenceWeek = {
  isoWeek: number;
  /** 7 слотов: понедельник … воскресенье; null — день из другого месяца. */
  daysByWeekday: Array<CalendarDay | null>;
};

/**
 * Эталонная разбивка дней месяца на недели: группируем подряд идущие дни по
 * понедельнику их ISO-недели и раскладываем по колонкам weekday.
 */
function referenceMonthWeeks(days: CalendarDay[]): ReferenceWeek[] {
  if (days.length === 0) {
    return [];
  }

  const groups: Array<{ monday: string; days: CalendarDay[] }> = [];

  for (const day of days) {
    const monday = referenceMondayOf(day.date);
    const lastGroup = groups[groups.length - 1];

    if (lastGroup && lastGroup.monday === monday) {
      lastGroup.days.push(day);
    } else {
      groups.push({ monday, days: [day] });
    }
  }

  return groups.map(group => {
    const slots = Array<CalendarDay | null>(7).fill(null);
    for (const day of group.days) {
      slots[referenceWeekday(day.date) - 1] = day;
    }

    return {
      isoWeek: referenceIsoWeek(group.days[0].date),
      daysByWeekday: slots,
    };
  });
}

// ---------------------------------------------------------------------------
// Хелперы загрузки данных и проверок
// ---------------------------------------------------------------------------

function loadBundledCalendarJson(region: Region): RawCalendarJson {
  const filename = BUNDLED_CALENDAR_JSON_FILENAME_BY_REGION[region];
  const filePath = path.join(ASSETS_CALENDARS_DIR, filename);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;

  return parsed as RawCalendarJson;
}

const normalizedCalendarCache = new Map<Region, CalendarYear>();

function normalizedCalendar(region: Region): CalendarYear {
  const cached = normalizedCalendarCache.get(region);
  if (cached) {
    return cached;
  }

  const calendar = parseValidateAndNormalizeCalendarImport(
    loadBundledCalendarJson(region),
  );
  normalizedCalendarCache.set(region, calendar);
  return calendar;
}

function expectNoViolations(violations: string[]): void {
  if (violations.length > 40) {
    expect([
      ...violations.slice(0, 40),
      `… и ещё ${violations.length - 40} нарушений`,
    ]).toEqual([]);
    return;
  }

  expect(violations).toEqual([]);
}

function check(
  violations: string[],
  condition: boolean,
  message: string,
): void {
  if (!condition) {
    violations.push(message);
  }
}

function expectValidationFailure(
  action: () => unknown,
): CalendarImportValidationError {
  try {
    action();
  } catch (error) {
    if (error instanceof CalendarImportValidationError) {
      return error;
    }
    throw error;
  }

  throw new Error('Ожидалась CalendarImportValidationError.');
}

function makeLcg(seed: number): () => number {
  // Детерминированный ЛКГ-генератор без bitwise-операций (их запрещает lint).
  // state < 2^32, произведение < 2^53 — точность Number сохраняется.
  let state = seed % 0x100000000;
  const modulus = 0x100000000;
  return () => {
    state = (state * 1664525 + 1013904223) % modulus;
    return state / modulus;
  };
}

function compareWeeksWithReference(
  violations: string[],
  label: string,
  days: CalendarDay[],
): void {
  const expectedWeeks = referenceMonthWeeks(days);
  const actualWeeks = buildMonthWeeks(days);

  check(
    violations,
    actualWeeks.length === expectedWeeks.length,
    `${label}: число недель ${actualWeeks.length} != ${expectedWeeks.length}`,
  );

  const seenDates = new Set<string>();

  for (let weekIndex = 0; weekIndex < actualWeeks.length; weekIndex += 1) {
    const actual = actualWeeks[weekIndex];
    const expected = expectedWeeks[weekIndex];

    if (!expected) {
      check(violations, false, `${label}: лишняя неделя #${weekIndex + 1}`);
      continue;
    }

    check(
      violations,
      actual.isoWeek === expected.isoWeek,
      `${label}: isoWeek ${actual.isoWeek} != ${expected.isoWeek} (неделя #${weekIndex + 1})`,
    );
    check(
      violations,
      actual.days.length === 7,
      `${label}: неделя #${weekIndex + 1} содержит ${actual.days.length} слотов`,
    );

    for (let slot = 0; slot < 7; slot += 1) {
      const actualDay = actual.days[slot] ?? null;
      const expectedDay = expected.daysByWeekday[slot] ?? null;

      check(
        violations,
        (actualDay?.date ?? null) === (expectedDay?.date ?? null),
        `${label}: слот ${slot + 1} недели #${weekIndex + 1} = ${String(
          actualDay?.date,
        )}, ожидался ${String(expectedDay?.date)}`,
      );

      if (actualDay) {
        check(
          violations,
          actualDay.weekday === slot + 1,
          `${label}: ${actualDay.date} лежит в колонке ${slot + 1}, а weekday = ${actualDay.weekday}`,
        );
        check(
          violations,
          referenceIsoWeek(actualDay.date) === actual.isoWeek,
          `${label}: isoWeek недели ${actual.isoWeek} не совпадает с ISO-8601 для ${actualDay.date} (${referenceIsoWeek(
            actualDay.date,
          )})`,
        );
        check(
          violations,
          !seenDates.has(actualDay.date),
          `${label}: дата ${actualDay.date} встречается в неделях дважды`,
        );
        seenDates.add(actualDay.date);
      }
    }
  }

  for (const day of days) {
    check(
      violations,
      seenDates.has(day.date),
      `${label}: дата ${day.date} не попала ни в одну неделю`,
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Bundled JSON: нормализация, даты, типы, часы
// ---------------------------------------------------------------------------

describe('bundled 2027: каждый день соответствует реальной дате, типу и часам', () => {
  test('набор bundled-файлов ровно 5, все с годом 2027', () => {
    expect(Object.keys(BUNDLED_CALENDAR_JSON_FILENAME_BY_REGION).sort()).toEqual(
      [...REGIONS].sort(),
    );

    const filenames = REGIONS.map(
      region => BUNDLED_CALENDAR_JSON_FILENAME_BY_REGION[region],
    );
    expect(new Set(filenames).size).toBe(5);

    for (const region of REGIONS) {
      expect(loadBundledCalendarJson(region).year).toBe(BUNDLED_YEAR);
    }
  });

  for (const region of REGIONS) {
    test(`${region} (${BUNDLED_CALENDAR_JSON_FILENAME_BY_REGION[region]})`, () => {
      const raw = loadBundledCalendarJson(region);
      const violations: string[] = [];

      // --- Контракт сырого JSON -------------------------------------------------
      const holidayByDate = new Map<string, RawHoliday>();
      for (const holiday of raw.holidays) {
        check(
          violations,
          !holidayByDate.has(holiday.date),
          `${region}: дубликат праздника ${holiday.date}`,
        );
        holidayByDate.set(holiday.date, holiday);
        check(
          violations,
          holiday.name_ru.trim().length > 0 && holiday.name_en.trim().length > 0,
          `${region}: пустое имя праздника ${holiday.date}`,
        );
        check(
          violations,
          parseIsoUtc(holiday.date).getUTCFullYear() === BUNDLED_YEAR,
          `${region}: праздник вне года ${holiday.date}`,
        );
      }

      const weekendSet = new Set<string>();
      for (const date of raw.weekends) {
        check(
          violations,
          !weekendSet.has(date),
          `${region}: дубликат выходного ${date}`,
        );
        weekendSet.add(date);
        check(
          violations,
          referenceWeekday(date) >= 6,
          `${region}: выходной ${date} не суббота/воскресенье`,
        );
        check(
          violations,
          parseIsoUtc(date).getUTCFullYear() === BUNDLED_YEAR,
          `${region}: выходной вне года ${date}`,
        );
      }

      const preholidaySet = new Set<string>();
      for (const date of raw.preholidays) {
        check(
          violations,
          !preholidaySet.has(date),
          `${region}: дубликат предпраздничного ${date}`,
        );
        preholidaySet.add(date);
        check(
          violations,
          !holidayByDate.has(date) && !weekendSet.has(date),
          `${region}: предпраздничный ${date} пересекается с праздником/выходным`,
        );
        check(
          violations,
          parseIsoUtc(date).getUTCFullYear() === BUNDLED_YEAR,
          `${region}: предпраздничный вне года ${date}`,
        );
      }

      // --- Нормализация ---------------------------------------------------------
      const calendar = parseValidateAndNormalizeCalendarImport(raw);
      const days = calendar.days;
      const yearStart = `${BUNDLED_YEAR}-01-01`;
      const expectedDayCount = referenceDaysInYear(BUNDLED_YEAR);

      check(
        violations,
        calendar.year === BUNDLED_YEAR,
        `${region}: год ${calendar.year} != ${BUNDLED_YEAR}`,
      );
      check(
        violations,
        days.length === expectedDayCount,
        `${region}: ${days.length} дней вместо ${expectedDayCount}`,
      );

      const expectedTypeFor = (iso: string): CalendarDay['type'] => {
        if (holidayByDate.has(iso)) {
          return 'holiday';
        }
        // Нормализация не должна оставлять предпраздничные поверх выходных/праздников
        // (это гарантирует validateCalendarImportData; в bundled-данных пересечений нет).
        if (preholidaySet.has(iso)) {
          return 'shortened';
        }
        if (weekendSet.has(iso)) {
          return 'weekend';
        }
        return 'workday';
      };

      const normalizedDates = new Set<string>();
      for (let index = 0; index < days.length; index += 1) {
        const day = days[index];
        const expectedDate = addIsoDays(yearStart, index);
        const expectedType = expectedTypeFor(expectedDate);
        const rawHoliday = holidayByDate.get(expectedDate);

        check(
          violations,
          day.date === expectedDate,
          `${region}: индекс ${index} = ${day.date}, ожидалась ${expectedDate}`,
        );
        check(
          violations,
          !normalizedDates.has(day.date),
          `${region}: дубликат даты ${day.date}`,
        );
        normalizedDates.add(day.date);

        const parsed = parseIsoUtc(day.date);
        check(
          violations,
          day.year === parsed.getUTCFullYear() &&
            day.month === parsed.getUTCMonth() + 1 &&
            day.day === parsed.getUTCDate(),
          `${region}: поля даты ${day.date}: ${day.year}-${day.month}-${day.day}`,
        );
        check(
          violations,
          day.weekday === referenceWeekday(day.date),
          `${region}: weekday ${day.date} = ${day.weekday}, ожидался ${referenceWeekday(
            day.date,
          )}`,
        );
        check(
          violations,
          day.type === expectedType,
          `${region}: тип ${day.date} = ${day.type}, ожидался ${expectedType}`,
        );
        check(
          violations,
          day.workHours === referenceWorkHours(day.type),
          `${region}: workHours ${day.date} (${day.type}) = ${day.workHours}`,
        );
        check(
          violations,
          day.isShortened === (day.type === 'shortened'),
          `${region}: isShortened ${day.date} = ${day.isShortened} при типе ${day.type}`,
        );

        if (rawHoliday) {
          check(
            violations,
            day.holidayNameRu === rawHoliday.name_ru.trim(),
            `${region}: name_ru ${day.date}`,
          );
          check(
            violations,
            day.holidayNameEn === rawHoliday.name_en.trim(),
            `${region}: name_en ${day.date}`,
          );
          for (const { dayKey, jsonKey } of LOCALIZED_NAME_FIELDS) {
            check(
              violations,
              day[dayKey] === (rawHoliday[jsonKey] ?? null),
              `${region}: ${dayKey} ${day.date}`,
            );
          }
        } else {
          check(
            violations,
            day.holidayNameRu === null &&
              day.holidayNameEn === null &&
              day.holidayNameTr === null &&
              day.holidayNameId === null &&
              day.holidayNameJa === null &&
              day.holidayNameEs === null,
            `${region}: у нерабочего праздника ${day.date} осталось имя`,
          );
        }
      }

      // Каждый месяц содержит ровно реальное число дней (по нормализованным дням).
      for (let month = 1; month <= 12; month += 1) {
        const monthDays = days.filter(day => day.month === month);
        check(
          violations,
          monthDays.length === referenceDaysInMonth(BUNDLED_YEAR, month),
          `${region}: месяц ${month} — ${monthDays.length} дней вместо ${referenceDaysInMonth(
            BUNDLED_YEAR,
            month,
          )}`,
        );
      }

      expectNoViolations(violations);
    });
  }
});

// ---------------------------------------------------------------------------
// 2. Агрегаты месяца/года и ISO-недели
// ---------------------------------------------------------------------------

describe('агрегаты месяца и года согласованы с днями', () => {
  for (const region of REGIONS) {
    test(`${region}: month detail, year summary, view cache, недели`, () => {
      const calendar = normalizedCalendar(region);
      const language = LANGUAGE_BY_REGION[region];
      const violations: string[] = [];

      let yearWorkHours = 0;
      let yearWorkdayCount = 0;
      let yearShortenedCount = 0;
      let yearNonWorkingCount = 0;

      const expectedDetailByMonth = new Map<number, ReturnType<typeof buildMonthDetail>>();

      for (let month = 1; month <= 12; month += 1) {
        const expectedLength = referenceDaysInMonth(calendar.year, month);
        const monthDays = getCalendarDaysForMonth(calendar, month);

        check(
          violations,
          monthDays.length === expectedLength,
          `${region}: getCalendarDaysForMonth(${month}) = ${monthDays.length}, ожидалось ${expectedLength}`,
        );

        for (let index = 0; index < monthDays.length; index += 1) {
          check(
            violations,
            monthDays[index].day === index + 1,
            `${region}: месяц ${month}, позиция ${index} = день ${monthDays[index].day}`,
          );
        }

        // --- Дни и суммы месяца ----------------------------------------------
        const detail = buildMonthDetail(calendar.year, month, monthDays, language);
        expectedDetailByMonth.set(month, detail);

        const workingDays = monthDays.filter(
          day => day.type === 'workday' || day.type === 'shortened',
        ).length;
        const workHours = monthDays.reduce((sum, day) => sum + day.workHours, 0);

        check(
          violations,
          detail.totalDays === monthDays.length,
          `${region}: месяц ${month} totalDays ${detail.totalDays} != ${monthDays.length}`,
        );
        check(
          violations,
          detail.workingDays === workingDays,
          `${region}: месяц ${month} workingDays ${detail.workingDays} != ${workingDays}`,
        );
        check(
          violations,
          detail.nonWorkingDays === monthDays.length - workingDays,
          `${region}: месяц ${month} nonWorkingDays ${detail.nonWorkingDays} != ${
            monthDays.length - workingDays
          }`,
        );
        check(
          violations,
          detail.workHours === workHours,
          `${region}: месяц ${month} workHours ${detail.workHours} != ${workHours}`,
        );
        check(
          violations,
          detail.label.length > 0 && detail.shortLabel.length > 0,
          `${region}: месяц ${month} без подписи`,
        );

        // --- Недели месяца ----------------------------------------------------
        compareWeeksWithReference(
          violations,
          `${region}: месяц ${month}`,
          monthDays,
        );
        check(
          violations,
          JSON.stringify(detail.weeks) ===
            JSON.stringify(buildMonthWeeks(monthDays)),
          `${region}: месяц ${month} detail.weeks != buildMonthWeeks(days)`,
        );

        yearWorkHours += workHours;
        yearWorkdayCount += monthDays.filter(day => day.type === 'workday').length;
        yearShortenedCount += monthDays.filter(
          day => day.type === 'shortened',
        ).length;
        yearNonWorkingCount += detail.nonWorkingDays;
      }

      // --- Year summary -------------------------------------------------------
      const summaries = buildYearMonthSummaries(calendar, language);
      check(
        violations,
        summaries.length === 12,
        `${region}: buildYearMonthSummaries вернул ${summaries.length} месяцев`,
      );

      for (const summary of summaries) {
        const detail = expectedDetailByMonth.get(summary.month);
        check(
          violations,
          detail !== undefined,
          `${region}: summary для месяца ${summary.month} без detail`,
        );
        if (!detail) {
          continue;
        }

        check(
          violations,
          summary.totalDays === detail.totalDays &&
            summary.workingDays === detail.workingDays &&
            summary.nonWorkingDays === detail.nonWorkingDays &&
            summary.workHours === detail.workHours,
          `${region}: summary месяца ${summary.month} не совпадает с detail`,
        );
        check(
          violations,
          summary.label === detail.label &&
            summary.shortLabel === detail.shortLabel,
          `${region}: подписи summary месяца ${summary.month} не совпадают с detail`,
        );
        check(
          violations,
          JSON.stringify(summary.weeks) === JSON.stringify(detail.weeks),
          `${region}: недели summary месяца ${summary.month} не совпадают с detail`,
        );
      }

      const totalDays = summaries.reduce((sum, item) => sum + item.totalDays, 0);
      const totalWorkingDays = summaries.reduce(
        (sum, item) => sum + item.workingDays,
        0,
      );
      const totalNonWorkingDays = summaries.reduce(
        (sum, item) => sum + item.nonWorkingDays,
        0,
      );
      const totalWorkHours = summaries.reduce(
        (sum, item) => sum + item.workHours,
        0,
      );

      check(
        violations,
        totalDays === referenceDaysInYear(calendar.year),
        `${region}: сумма totalDays ${totalDays} != ${referenceDaysInYear(
          calendar.year,
        )}`,
      );
      check(
        violations,
        totalWorkingDays === yearWorkdayCount + yearShortenedCount,
        `${region}: сумма workingDays ${totalWorkingDays} != ${
          yearWorkdayCount + yearShortenedCount
        }`,
      );
      check(
        violations,
        totalNonWorkingDays === yearNonWorkingCount,
        `${region}: сумма nonWorkingDays ${totalNonWorkingDays} != ${yearNonWorkingCount}`,
      );
      check(
        violations,
        totalWorkingDays + totalNonWorkingDays === totalDays,
        `${region}: workingDays + nonWorkingDays != totalDays`,
      );
      check(
        violations,
        totalWorkHours === yearWorkHours,
        `${region}: сумма workHours ${totalWorkHours} != ${yearWorkHours}`,
      );
      check(
        violations,
        yearWorkHours === yearWorkdayCount * 8 + yearShortenedCount * 7,
        `${region}: годовые часы ${yearWorkHours} != 8*${yearWorkdayCount} + 7*${yearShortenedCount}`,
      );

      // --- View cache ---------------------------------------------------------
      const cache = buildCalendarYearViewCache(calendar, language);
      check(
        violations,
        Object.keys(cache.monthDetails).length === 12,
        `${region}: cache.monthDetails содержит ${Object.keys(cache.monthDetails).length} месяцев`,
      );
      check(
        violations,
        cache.monthSummaries.length === 12,
        `${region}: cache.monthSummaries содержит ${cache.monthSummaries.length} месяцев`,
      );

      for (let month = 1; month <= 12; month += 1) {
        const detail = expectedDetailByMonth.get(month);
        check(
          violations,
          cache.monthDetails[month] !== undefined,
          `${region}: cache.monthDetails[${month}] отсутствует`,
        );
        if (detail) {
          check(
            violations,
            JSON.stringify(cache.monthDetails[month]) ===
              JSON.stringify(detail),
            `${region}: cache.monthDetails[${month}] != buildMonthDetail`,
          );
        }
      }
      check(
        violations,
        JSON.stringify(cache.monthSummaries) === JSON.stringify(summaries),
        `${region}: cache.monthSummaries != buildYearMonthSummaries`,
      );

      expectNoViolations(violations);
    });
  }
});

// ---------------------------------------------------------------------------
// 3. Границы: високосные годы, месяцы 1/12, пустые и невалидные данные
// ---------------------------------------------------------------------------

describe('граничные случаи календарной арифметики', () => {
  test('getUtcDaysInMonth совпадает с григорианским календарём (2000/2024/2100)', () => {
    const violations: string[] = [];
    const years = [1970, 1999, 2000, 2023, 2024, 2027, 2099, 2100, 2400, 9999];

    for (const year of years) {
      for (let month = 1; month <= 12; month += 1) {
        const actual = getUtcDaysInMonth(year, month);
        const expected = referenceDaysInMonth(year, month);
        check(
          violations,
          actual === expected,
          `getUtcDaysInMonth(${year}, ${month}) = ${actual}, ожидалось ${expected}`,
        );
      }
    }

    check(violations, getUtcDaysInMonth(2000, 2) === 29, '2000 — високосный');
    check(violations, getUtcDaysInMonth(2024, 2) === 29, '2024 — високосный');
    check(violations, getUtcDaysInMonth(2100, 2) === 28, '2100 — не високосный');
    check(violations, getUtcDaysInMonth(2027, 1) === 31, 'январь — 31 день');
    check(violations, getUtcDaysInMonth(2027, 12) === 31, 'декабрь — 31 день');
    check(violations, getUtcDaysInMonth(2027, 4) === 30, 'апрель — 30 дней');

    expectNoViolations(violations);
  });

  test('normalizeCalendarImport: високосные годы и границы допустимого диапазона', () => {
    const violations: string[] = [];
    const years = [1970, 1999, 2000, 2023, 2024, 2099, 2100, 2400, 9999];

    for (const year of years) {
      const calendar = parseValidateAndNormalizeCalendarImport({
        year,
        holidays: [],
        weekends: referenceWeekendDates(year),
        preholidays: [],
      });
      const expectedDays = referenceDaysInYear(year);
      const yearStart = `${year}-01-01`;

      check(
        violations,
        calendar.year === year,
        `normalize(${year}): year = ${calendar.year}`,
      );
      check(
        violations,
        calendar.days.length === expectedDays,
        `normalize(${year}): ${calendar.days.length} дней вместо ${expectedDays}`,
      );
      check(
        violations,
        calendar.days[0]?.date === yearStart,
        `normalize(${year}): первый день ${String(calendar.days[0]?.date)}`,
      );
      check(
        violations,
        calendar.days[calendar.days.length - 1]?.date === `${year}-12-31`,
        `normalize(${year}): последний день ${String(
          calendar.days[calendar.days.length - 1]?.date,
        )}`,
      );

      const hasLeapDay = calendar.days.some(day => day.date === `${year}-02-29`);
      check(
        violations,
        hasLeapDay === (expectedDays === 366),
        `normalize(${year}): наличие 29 февраля ${hasLeapDay} при ${expectedDays} днях`,
      );

      for (const day of calendar.days) {
        const expectedType =
          referenceWeekday(day.date) >= 6 ? 'weekend' : 'workday';
        check(
          violations,
          day.type === expectedType,
          `normalize(${year}): тип ${day.date} = ${day.type}`,
        );
        check(
          violations,
          day.weekday === referenceWeekday(day.date),
          `normalize(${year}): weekday ${day.date}`,
        );
        check(
          violations,
          day.workHours === (expectedType === 'weekend' ? 0 : 8),
          `normalize(${year}): часы ${day.date}`,
        );
        check(
          violations,
          day.isShortened === false,
          `normalize(${year}): isShortened ${day.date}`,
        );
      }
    }

    // Январь/февраль високосного года: 29 февраля — рабочий день високосного 2024, нет в 2100.
    const leap = parseValidateAndNormalizeCalendarImport({
      year: 2024,
      holidays: [],
      weekends: referenceWeekendDates(2024),
      preholidays: [],
    });
    expect(leap.days.find(day => day.date === '2024-02-29')?.type).toBe('workday');

    const nonLeap = parseValidateAndNormalizeCalendarImport({
      year: 2100,
      holidays: [],
      weekends: referenceWeekendDates(2100),
      preholidays: [],
    });
    expect(nonLeap.days.some(day => day.date === '2100-02-29')).toBe(false);

    expectNoViolations(violations);
  });

  test('getCalendarDaysForMonth: месяцы 1/12, високосный февраль и невалидный индекс', () => {
    const calendar = normalizedCalendar('ru');
    const violations: string[] = [];

    for (const month of [1, 2, 12]) {
      const days = getCalendarDaysForMonth(calendar, month);
      check(
        violations,
        days.length === referenceDaysInMonth(calendar.year, month),
        `месяц ${month}: ${days.length} дней`,
      );
      check(violations, days[0]?.day === 1, `месяц ${month}: первый день`);
      check(
        violations,
        days[days.length - 1]?.day === days.length,
        `месяц ${month}: последний день`,
      );
    }

    check(
      violations,
      getCalendarDaysForMonth(calendar, 0).length === 0,
      'месяц 0 должен вернуть []',
    );
    check(
      violations,
      getCalendarDaysForMonth(calendar, 13).length === 0,
      'месяц 13 должен вернуть []',
    );
    check(
      violations,
      getCalendarDaysForMonth(calendar, -1).length === 0,
      'месяц -1 должен вернуть []',
    );
    check(
      violations,
      getCalendarDaysForMonth({ year: calendar.year, days: [] }, 1).length === 0,
      'пустой календарь должен вернуть []',
    );

    const leapCalendar = parseValidateAndNormalizeCalendarImport({
      year: 2024,
      holidays: [],
      weekends: referenceWeekendDates(2024),
      preholidays: [],
    });
    check(
      violations,
      getCalendarDaysForMonth(leapCalendar, 2).length === 29,
      'февраль 2024 должен содержать 29 дней',
    );

    const centuryCalendar = parseValidateAndNormalizeCalendarImport({
      year: 2100,
      holidays: [],
      weekends: referenceWeekendDates(2100),
      preholidays: [],
    });
    check(
      violations,
      getCalendarDaysForMonth(centuryCalendar, 2).length === 28,
      'февраль 2100 должен содержать 28 дней',
    );

    // Неполный месяц не должен выдаваться за валидный.
    const januaryOnly: CalendarYear = {
      year: calendar.year,
      days: calendar.days.filter(day => day.month === 1),
    };
    check(
      violations,
      getCalendarDaysForMonth(januaryOnly, 1).length === 31,
      'полный январь должен вернуться',
    );
    check(
      violations,
      getCalendarDaysForMonth(januaryOnly, 2).length === 0,
      'отсутствующий февраль должен вернуть []',
    );

    expectNoViolations(violations);
  });

  test('пустые данные не ломают агрегаты', () => {
    expect(buildMonthWeeks([])).toEqual([]);

    const emptyDetail = buildMonthDetail(2027, 1, [], 'ru');
    expect(emptyDetail.totalDays).toBe(0);
    expect(emptyDetail.workingDays).toBe(0);
    expect(emptyDetail.nonWorkingDays).toBe(0);
    expect(emptyDetail.workHours).toBe(0);
    expect(emptyDetail.weeks).toEqual([]);
    expect(emptyDetail.days).toEqual([]);

    const summaries = buildYearMonthSummaries({ year: 2027, days: [] }, 'ru');
    expect(summaries).toHaveLength(12);
    for (const summary of summaries) {
      expect(summary.totalDays).toBe(0);
      expect(summary.workingDays).toBe(0);
      expect(summary.nonWorkingDays).toBe(0);
      expect(summary.workHours).toBe(0);
      expect(summary.weeks).toEqual([]);
    }

    const cache = buildCalendarYearViewCache({ year: 2027, days: [] }, 'ru');
    expect(cache.monthDetails).toEqual({});
    expect(cache.monthSummaries).toEqual([]);
  });

  test('buildMonthWeeks: все месяцы 1970..2100 — эталонная разбивка', () => {
    const violations: string[] = [];
    const years: number[] = [];
    for (let year = 1970; year <= 2100; year += 1) {
      years.push(year);
    }

    for (const year of years) {
      for (let month = 1; month <= 12; month += 1) {
        const days = makeSyntheticMonth(year, month);
        compareWeeksWithReference(
          violations,
          `buildMonthWeeks(${year}-${String(month).padStart(2, '0')})`,
          days,
        );

        const weeks = buildMonthWeeks(days);
        check(
          violations,
          weeks.length > 0,
          `buildMonthWeeks(${year}-${month}): пустой результат`,
        );
        // Первая неделя: пустые слоты только до первого дня; последняя — только после последнего.
        if (weeks.length > 0) {
          const firstFilled = weeks[0].days.findIndex(day => day !== null);
          check(
            violations,
            firstFilled === days[0].weekday - 1,
            `buildMonthWeeks(${year}-${month}): первый день не на своей позиции`,
          );
        }
      }
    }

    expectNoViolations(violations);
  });

  test('невалидные данные отклоняются валидацией, а не дают битые дни', () => {
    const allWeekends = referenceWeekendDates(2027);
    const validHoliday = {
      date: '2027-02-23',
      name_ru: 'День защитника Отечества',
      name_en: 'Defender of the Fatherland Day',
    };

    const cases: Array<{ payload: unknown; expectedCode: string; label: string }> = [
      {
        label: 'год ниже минимума',
        payload: {
          year: 1969,
          holidays: [],
          weekends: [],
          preholidays: [],
        },
        expectedCode: 'INVALID_YEAR',
      },
      {
        label: 'год выше максимума',
        payload: {
          year: 10000,
          holidays: [],
          weekends: [],
          preholidays: [],
        },
        expectedCode: 'INVALID_YEAR',
      },
      {
        label: 'дробный год',
        payload: {
          year: 2027.5,
          holidays: [],
          weekends: [],
          preholidays: [],
        },
        expectedCode: 'INVALID_YEAR',
      },
      {
        label: 'пропущен holidays',
        payload: { year: 2027, weekends: [], preholidays: [] },
        expectedCode: 'MISSING_FIELD',
      },
      {
        label: 'выходной не сб/вс',
        payload: {
          year: 2027,
          holidays: [],
          weekends: ['2027-02-19'],
          preholidays: [],
        },
        expectedCode: 'INCONSISTENT_DAY_TYPE',
      },
      {
        label: 'праздник из другого года',
        payload: {
          year: 2027,
          holidays: [{ ...validHoliday, date: '2028-02-23' }],
          weekends: allWeekends,
          preholidays: [],
        },
        expectedCode: 'YEAR_MISMATCH',
      },
      {
        label: 'дубликат праздника',
        payload: {
          year: 2027,
          holidays: [validHoliday, { ...validHoliday, name_ru: 'Дубль' }],
          weekends: allWeekends,
          preholidays: [],
        },
        expectedCode: 'DUPLICATE_DATE',
      },
      {
        label: 'несуществующая дата',
        payload: {
          year: 2027,
          holidays: [{ ...validHoliday, date: '2027-02-30' }],
          weekends: allWeekends,
          preholidays: [],
        },
        expectedCode: 'INVALID_DATE',
      },
      {
        label: '29 февраля в невисокосном 2100',
        payload: {
          year: 2100,
          holidays: [
            { date: '2100-02-29', name_ru: 'X', name_en: 'X' },
          ],
          weekends: referenceWeekendDates(2100),
          preholidays: [],
        },
        expectedCode: 'INVALID_DATE',
      },
      {
        label: 'пустое имя праздника',
        payload: {
          year: 2027,
          holidays: [{ ...validHoliday, name_ru: '   ' }],
          weekends: allWeekends,
          preholidays: [],
        },
        expectedCode: 'INVALID_TEXT',
      },
      {
        label: 'дубликат предпраздничного',
        payload: {
          year: 2027,
          holidays: [validHoliday],
          weekends: allWeekends,
          preholidays: ['2027-02-19', '2027-02-19'],
        },
        expectedCode: 'DUPLICATE_DATE',
      },
      {
        label: 'битый JSON',
        payload: '{"year": 2027,',
        expectedCode: 'INVALID_JSON',
      },
    ];

    const violations: string[] = [];
    for (const { payload, expectedCode, label } of cases) {
      const run =
        typeof payload === 'string'
          ? () => parseCalendarImportJson(payload)
          : () => validateCalendarImportData(payload);
      const error = expectValidationFailure(run);
      check(
        violations,
        error.issues.some(issue => issue.code === expectedCode),
        `${label}: нет кода ${expectedCode}, коды: ${error.issues
          .map(issue => issue.code)
          .join(', ')}`,
      );
    }

    expectNoViolations(violations);
  });

  test('validateCalendarImportData вычищает пересечения preholidays и нормализует приоритет', () => {
    const weekends = referenceWeekendDates(2027);
    const validated = validateCalendarImportData({
      year: 2027,
      holidays: [
        { date: '2027-02-23', name_ru: 'Праздник', name_en: 'Holiday' },
      ],
      weekends,
      preholidays: ['2027-02-23', '2027-02-19'],
    });

    expect(validated.preholidays).toEqual(['2027-02-19']);

    const calendar = normalizeCalendarImport(validated);
    expect(calendar.days.find(day => day.date === '2027-02-23')).toMatchObject({
      type: 'holiday',
      isShortened: false,
      workHours: 0,
    });
    expect(calendar.days.find(day => day.date === '2027-02-19')).toMatchObject({
      type: 'shortened',
      isShortened: true,
      workHours: 7,
    });
  });
});

// ---------------------------------------------------------------------------
// 4. getLocalIsoDate: локальная дата устройства, а не UTC
// ---------------------------------------------------------------------------

describe('getLocalIsoDate использует локальную таймзону', () => {
  test('явная локальная дата форматируется с ведущими нулями', () => {
    expect(getLocalIsoDate(new Date(2027, 0, 5, 12, 0, 0))).toBe('2027-01-05');
    expect(getLocalIsoDate(new Date(2027, 11, 31, 23, 59, 59))).toBe(
      '2027-12-31',
    );
  });

  test('в UTC+3 (Europe/Moscow) возвращает локальную дату, а не UTC', () => {
    // Прямое переключение process.env.TZ внутри Jest/V8 не инвалидирует кэш
    // таймзоны (проверено: Date продолжает жить в таймзоне запуска процесса),
    // поэтому: (а) сверяем с локальными геттерами самого Date (инвариант для
    // любой таймзоны устройства), (б) доказываем, что UTC-геттеры не
    // используются, (в) при запуске в Europe/Moscow фиксируем точные значения.
    const probes = [
      '2026-12-31T23:45:00.000Z',
      '2026-12-31T00:15:00.000Z',
      '2027-03-28T21:30:00.000Z',
    ];

    for (const probe of probes) {
      const date = new Date(probe);
      const expectedLocal = `${date.getFullYear()}-${String(
        date.getMonth() + 1,
      ).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      expect(getLocalIsoDate(date)).toBe(expectedLocal);
    }

    // Доказательство, что дата не UTC: при любом ненулевом сдвиге зоны один
    // из зондов пересекает локальную полночь и его локальная дата ≠ UTC-дата.
    if (new Date(probes[0]).getTimezoneOffset() !== 0) {
      const differsFromUtc = probes.some(probe => {
        const date = new Date(probe);
        return getLocalIsoDate(date) !== date.toISOString().slice(0, 10);
      });
      expect(differsFromUtc).toBe(true);
    }

    // Вызов не должен трогать UTC-геттеры даже на «чужом» объекте.
    const utcGetter = () => {
      throw new Error('getLocalIsoDate не должен использовать UTC-геттеры');
    };
    const fakeDate = {
      getFullYear: () => 2027,
      getMonth: () => 0,
      getDate: () => 1,
      getUTCFullYear: utcGetter,
      getUTCMonth: utcGetter,
      getUTCDate: utcGetter,
      toISOString: utcGetter,
    } as unknown as Date;
    expect(getLocalIsoDate(fakeDate)).toBe('2027-01-01');

    // Точные значения для UTC+3 (Москва) — таймзона рабочей машины/CI.
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Moscow') {
      // 22:30 UTC 31.12.2026 = 01:30 01.01.2027 по Москве.
      expect(getLocalIsoDate(new Date('2026-12-31T22:30:00.000Z'))).toBe(
        '2027-01-01',
      );
      expect(getLocalIsoDate(new Date('2027-01-01T00:30:00.000Z'))).toBe(
        '2027-01-01',
      );
      // 20:59 UTC = 23:59 по Москве — ещё тот же день.
      expect(getLocalIsoDate(new Date('2027-03-28T20:59:00.000Z'))).toBe(
        '2027-03-28',
      );
      // 21:00 UTC = 00:00 следующего дня по Москве.
      expect(getLocalIsoDate(new Date('2027-03-28T21:00:00.000Z'))).toBe(
        '2027-03-29',
      );
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Отпускная математика
// ---------------------------------------------------------------------------

type ReferenceVacationRange = {
  totalDays: number;
  workDays: number;
  vacationDays: number;
  preHolidayDates: string[];
};

function referenceVacationRange(
  startDate: string,
  endDate: string,
  calendarDays: CalendarDay[],
): ReferenceVacationRange {
  if (endDate < startDate) {
    return { totalDays: 0, workDays: 0, vacationDays: 0, preHolidayDates: [] };
  }

  const daysInRange = calendarDays.filter(
    day => day.date >= startDate && day.date <= endDate,
  );
  const holidayDatesInRange = new Set(
    daysInRange.filter(day => day.type === 'holiday').map(day => day.date),
  );

  return {
    totalDays: daysInRange.length,
    workDays: daysInRange.filter(
      day => day.type === 'workday' || day.type === 'shortened',
    ).length,
    vacationDays: daysInRange.filter(day => day.type !== 'holiday').length,
    preHolidayDates: daysInRange
      .filter(day => holidayDatesInRange.has(addIsoDays(day.date, 1)))
      .map(day => day.date),
  };
}

function referencePeriodOverlap(
  startDate: string,
  endDate: string,
  period: { startDate: string; endDate: string },
): boolean {
  // Пересечение замкнутых интервалов.
  return !(endDate < period.startDate || startDate > period.endDate);
}

type VacationPeriodLike = {
  id: number;
  startDate: string;
  endDate: string;
  color: string;
};

function referenceMaxVacationDays(
  startDate: string,
  year: number,
  periods: readonly VacationPeriodLike[],
): number {
  if (!startDate.startsWith(`${year}-`)) {
    return 0;
  }

  if (periods.some(period => referencePeriodOverlap(startDate, startDate, period))) {
    return 0;
  }

  let endExclusive = `${year + 1}-01-01`;
  for (const period of periods) {
    if (period.startDate > startDate && period.startDate < endExclusive) {
      endExclusive = period.startDate;
    }
  }

  let days = 0;
  let cursor = startDate;
  while (cursor < endExclusive) {
    days += 1;
    cursor = addIsoDays(cursor, 1);
  }

  return days;
}

function makePeriod(
  startDate: string,
  endDate: string,
  id = 1,
): VacationPeriodLike {
  return { id, startDate, endDate, color: '#3B82F6' };
}

describe('отпускная математика: рабочие дни в диапазоне', () => {
  for (const region of REGIONS) {
    test(`${region}: getVacationDaysInRange совпадает с эталоном`, () => {
      const calendar = normalizedCalendar(region);
      const raw = loadBundledCalendarJson(region);
      const violations: string[] = [];
      const yearStart = `${BUNDLED_YEAR}-01-01`;
      const yearEnd = `${BUNDLED_YEAR}-12-31`;

      const ranges: Array<[string, string]> = [
        [yearStart, yearEnd],
        [yearStart, yearStart],
        [yearEnd, yearEnd],
        [yearEnd, yearStart],
        ['2026-12-25', '2026-12-31'],
        ['2028-01-01', '2028-01-10'],
      ];

      for (let month = 1; month <= 12; month += 1) {
        const length = referenceDaysInMonth(BUNDLED_YEAR, month);
        const first = `${BUNDLED_YEAR}-${String(month).padStart(2, '0')}-01`;
        const last = addIsoDays(first, length - 1);
        ranges.push([first, last]);
        ranges.push([first, addIsoDays(first, 6)]);
        ranges.push([addIsoDays(last, -3), last]);
      }

      for (const holiday of raw.holidays) {
        ranges.push([holiday.date, holiday.date]);
        ranges.push([addIsoDays(holiday.date, -1), holiday.date]);
        ranges.push([holiday.date, addIsoDays(holiday.date, 1)]);
      }

      for (const preholiday of raw.preholidays) {
        ranges.push([preholiday, preholiday]);
        ranges.push([addIsoDays(preholiday, -2), addIsoDays(preholiday, 2)]);
      }

      const random = makeLcg(0x5eed + region.length);
      for (let index = 0; index < 40; index += 1) {
        const offset = Math.floor(random() * (referenceDaysInYear(BUNDLED_YEAR) - 1));
        const length = 1 + Math.floor(random() * 40);
        const start = addIsoDays(yearStart, offset);
        ranges.push([start, addIsoDays(start, length - 1)]);
      }

      for (const [start, end] of ranges) {
        const actual = getVacationDaysInRange(start, end, calendar.days);
        const expected = referenceVacationRange(start, end, calendar.days);
        check(
          violations,
          actual.totalDays === expected.totalDays,
          `${region}: totalDays(${start}..${end}) = ${actual.totalDays}, ожидалось ${expected.totalDays}`,
        );
        check(
          violations,
          actual.workDays === expected.workDays,
          `${region}: workDays(${start}..${end}) = ${actual.workDays}, ожидалось ${expected.workDays}`,
        );
        check(
          violations,
          actual.vacationDays === expected.vacationDays,
          `${region}: vacationDays(${start}..${end}) = ${actual.vacationDays}, ожидалось ${expected.vacationDays}`,
        );
        check(
          violations,
          actual.preHolidayDates.length === expected.preHolidayDates.length &&
            actual.preHolidayDates.every(
              (date, position) => date === expected.preHolidayDates[position],
            ),
          `${region}: preHolidayDates(${start}..${end}) не совпадают с эталоном`,
        );
      }

      // Обратный диапазон — всегда нули.
      expect(getVacationDaysInRange(yearEnd, yearStart, calendar.days)).toEqual({
        totalDays: 0,
        workDays: 0,
        vacationDays: 0,
        preHolidayDates: [],
      });

      // Пустой календарь — только пустой результат.
      expect(
        getVacationDaysInRange(yearStart, yearEnd, []),
      ).toEqual({
        totalDays: 0,
        workDays: 0,
        vacationDays: 0,
        preHolidayDates: [],
      });

      // Диапазон за пределами календаря не выдумывает дни.
      const outside = getVacationDaysInRange(
        '2030-01-01',
        '2030-01-31',
        calendar.days,
      );
      check(
        violations,
        outside.totalDays === 0 && outside.workDays === 0,
        `${region}: данные за пределами года дали дни`,
      );

      expectNoViolations(violations);
    });
  }

  test('границы диапазона включительные (1 день, первый/последний день года)', () => {
    const calendar = normalizedCalendar('ru');
    const single = getVacationDaysInRange(
      '2027-01-01',
      '2027-01-01',
      calendar.days,
    );
    expect(single.totalDays).toBe(1);
    expect(single.workDays).toBe(0); // 1 января — праздник
    expect(single.vacationDays).toBe(0);

    const firstWorkday = getVacationDaysInRange(
      '2027-01-11',
      '2027-01-11',
      calendar.days,
    );
    expect(firstWorkday.totalDays).toBe(1);
    expect(firstWorkday.workDays).toBe(1);
    expect(firstWorkday.vacationDays).toBe(1);

    const lastDay = getVacationDaysInRange(
      '2027-12-31',
      '2027-12-31',
      calendar.days,
    );
    expect(lastDay.totalDays).toBe(1);
    expect(lastDay.workDays).toBe(0); // 31 декабря 2027 — выходной (перенос)
  });

  test('сокращённый день считается рабочим, но не 8-часовым', () => {
    const calendar = normalizedCalendar('ru');
    const shortened = calendar.days.find(
      day => day.type === 'shortened' && day.date === '2027-04-30',
    );
    expect(shortened).toBeDefined();
    expect(shortened?.workHours).toBe(7);

    const range = getVacationDaysInRange(
      '2027-04-30',
      '2027-04-30',
      calendar.days,
    );
    expect(range.workDays).toBe(1);
    expect(range.vacationDays).toBe(1);
    expect(range.totalDays).toBe(1);
  });
});

describe('отпускная математика: пересечения и доступность периода', () => {
  const periods: VacationPeriodLike[] = [
    makePeriod('2028-02-10', '2028-02-14', 1),
    makePeriod('2028-02-20', '2028-02-25', 2),
  ];

  test('overlapsVacation: границы включительно и пересечение по интервалам', () => {
    const violations: string[] = [];
    const days = [
      '2028-02-01',
      '2028-02-05',
      '2028-02-09',
      '2028-02-10',
      '2028-02-11',
      '2028-02-14',
      '2028-02-15',
      '2028-02-19',
      '2028-02-20',
      '2028-02-25',
      '2028-02-26',
    ];

    for (let startIndex = 0; startIndex < days.length; startIndex += 1) {
      for (let endIndex = startIndex; endIndex < days.length; endIndex += 1) {
        const start = days[startIndex];
        const end = days[endIndex];
        const expected = periods.some(period =>
          referencePeriodOverlap(start, end, period),
        );
        check(
          violations,
          overlapsVacation(start, end, periods) === expected,
          `overlapsVacation(${start}..${end}) != ${expected}`,
        );
        check(
          violations,
          overlapsVacation(start, end, periods) ===
            overlapsVacation(start, end, [...periods].reverse()),
          `overlapsVacation(${start}..${end}) зависит от порядка периодов`,
        );
      }
    }

    check(violations, !overlapsVacation('2028-02-15', '2028-02-19', periods), 'зазор между периодами');
    check(violations, overlapsVacation('2028-02-14', '2028-02-15', periods), 'касание конца периода');
    check(violations, !overlapsVacation('2028-02-01', '2028-02-01', []), 'пустой список периодов');
    check(
      violations,
      overlapsVacation('2028-01-01', '2028-12-31', periods),
      'периоды внутри большого диапазона',
    );

    expectNoViolations(violations);
  });

  test('getMaxVacationDays: ограничение следующим отпуском и концом года', () => {
    expect(getMaxVacationDays('2028-02-01', 2028, periods)).toBe(9);
    expect(getMaxVacationDays('2028-02-15', 2028, periods)).toBe(5);
    expect(getMaxVacationDays('2028-02-10', 2028, periods)).toBe(0);
    expect(getMaxVacationDays('2028-02-14', 2028, periods)).toBe(0);
    expect(getMaxVacationDays('2028-02-19', 2028, periods)).toBe(1);
    expect(getMaxVacationDays('2028-02-26', 2028, periods)).toBe(
      referenceDaysInYear(2028) - 31 - 25,
    );
  });

  test('getMaxVacationDays: эталон на сетке стартовых дат и наборов периодов', () => {
    const violations: string[] = [];
    const years = [2000, 2024, 2027, 2100];

    for (const year of years) {
      const starts = [
        `${year}-01-01`,
        `${year}-01-31`,
        `${year}-02-28`,
        `${year}-03-01`,
        `${year}-03-10`,
        `${year}-03-11`,
        `${year}-06-15`,
        `${year}-07-01`,
        `${year}-12-30`,
        `${year}-12-31`,
      ];

      for (const start of starts) {
        const periodSets: VacationPeriodLike[][] = [
          [],
          [
            makePeriod(`${year}-03-10`, `${year}-03-14`, 1),
          ],
          [
            makePeriod(`${year}-03-10`, `${year}-03-14`, 1),
            makePeriod(`${year}-03-20`, `${year}-03-25`, 2),
          ],
          [
            makePeriod(`${year}-03-20`, `${year}-03-25`, 2),
            makePeriod(`${year}-03-10`, `${year}-03-14`, 1),
          ],
          [
            makePeriod(addIsoDays(start, 2), addIsoDays(start, 5), 1),
          ],
          [
            makePeriod(addIsoDays(start, -2), addIsoDays(start, 1), 1),
          ],
          [
            makePeriod(addIsoDays(start, 0), addIsoDays(start, 40), 1),
          ],
          [
            makePeriod(`${year + 1}-01-02`, `${year + 1}-01-05`, 1),
          ],
          [
            makePeriod(
              `${year - 1}-12-20`,
              `${year}-01-02`,
              1,
            ),
          ],
        ];

        for (const periodSet of periodSets) {
          const expected = referenceMaxVacationDays(start, year, periodSet);
          const actual = getMaxVacationDays(start, year, periodSet);
          check(
            violations,
            actual === expected,
            `getMaxVacationDays(${start}, ${year}, ${JSON.stringify(
              periodSet.map(period => [period.startDate, period.endDate]),
            )}) = ${actual}, ожидалось ${expected}`,
          );
        }
      }
    }

    // Високосные и невисокосные годы.
    expect(getMaxVacationDays('2000-01-01', 2000, [])).toBe(366);
    expect(getMaxVacationDays('2024-01-01', 2024, [])).toBe(366);
    expect(getMaxVacationDays('2024-12-31', 2024, [])).toBe(1);
    expect(getMaxVacationDays('2027-01-01', 2027, [])).toBe(365);
    expect(getMaxVacationDays('2100-01-01', 2100, [])).toBe(365);

    // Границы года: старт вне года недоступен.
    expect(getMaxVacationDays('2027-12-31', 2027, [])).toBe(1);
    expect(getMaxVacationDays('2028-01-01', 2027, [])).toBe(0);
    expect(getMaxVacationDays('2026-12-31', 2027, [])).toBe(0);

    expectNoViolations(violations);
  });

  test('findVacationPeriod / isDateOnVacation / getVacationColorForDate: границы включительно', () => {
    const colorPeriods = [
      { startDate: '2028-02-10', endDate: '2028-02-14', color: '#111111' },
      { startDate: '2028-02-20', endDate: '2028-02-25', color: '#222222' },
    ];

    expect(findVacationPeriod('2028-02-10', colorPeriods)?.color).toBe('#111111');
    expect(findVacationPeriod('2028-02-14', colorPeriods)?.color).toBe('#111111');
    expect(findVacationPeriod('2028-02-09', colorPeriods)).toBeUndefined();
    expect(findVacationPeriod('2028-02-15', colorPeriods)).toBeUndefined();
    expect(findVacationPeriod('2028-02-25', colorPeriods)?.color).toBe('#222222');

    expect(isDateOnVacation('2028-02-10', colorPeriods)).toBe(true);
    expect(isDateOnVacation('2028-02-19', colorPeriods)).toBe(false);
    expect(isDateOnVacation('2028-02-10', [])).toBe(false);

    expect(getVacationColorForDate('2028-02-14', colorPeriods)).toBe('#111111');
    expect(getVacationColorForDate('2028-02-15', colorPeriods)).toBeUndefined();

    // Пересекающиеся периоды: возвращается первый найденный (порядок задан вызывающим).
    const overlapping = [
      { startDate: '2028-02-01', endDate: '2028-02-28', color: '#aaaaaa' },
      { startDate: '2028-02-10', endDate: '2028-02-14', color: '#bbbbbb' },
    ];
    expect(findVacationPeriod('2028-02-12', overlapping)?.color).toBe('#aaaaaa');
  });

  test('vacationFormDates: включительный счёт дней и round-trip', () => {
    expect(daysBetweenDates('2024-01-01', '2024-01-01')).toBe(1);
    expect(daysBetweenDates('2024-01-01', '2024-12-31')).toBe(366);
    expect(daysBetweenDates('2027-01-01', '2027-12-31')).toBe(365);
    expect(daysBetweenDates('2024-02-28', '2024-03-01')).toBe(3);
    expect(addDaysToDate('2024-02-28', 2)).toBe('2024-02-29');
    expect(addDaysToDate('2024-02-28', 3)).toBe('2024-03-01');
    expect(addDaysToDate('2027-12-31', 1)).toBe('2027-12-31');
    expect(addDaysToDate('2027-12-31', 2)).toBe('2028-01-01');

    const violations: string[] = [];
    const starts = [
      '2024-01-01',
      '2024-01-31',
      '2024-02-28',
      '2024-02-29',
      '2024-03-31',
      '2024-12-31',
      '2027-01-01',
      '2027-04-30',
      '2027-12-31',
      '2100-02-28',
    ];
    const lengths = [1, 2, 3, 7, 28, 29, 30, 31, 32, 59, 60, 90, 365, 366];

    for (const start of starts) {
      for (const length of lengths) {
        const end = addDaysToDate(start, length);
        check(
          violations,
          daysBetweenDates(start, end) === length,
          `daysBetweenDates(${start}, addDaysToDate(${start}, ${length})) != ${length}`,
        );
        check(
          violations,
          addDaysToDate(start, daysBetweenDates(start, end)) === end,
          `addDaysToDate(${start}, daysBetweenDates(${start}, ${end})) != ${end}`,
        );
      }
    }

    expectNoViolations(violations);
  });
});

// ---------------------------------------------------------------------------
// 6. UI-метрики
// ---------------------------------------------------------------------------

const YEAR_GRID_WIDTHS = [
  0, 1, 200, 240, 280, 320, 340, 360, 375, 390, 412, 430, 480, 600, 768, 800,
  834, 900, 1024, 1080, 1200, 1440, 1600, 2560,
];
const YEAR_GRID_FONT_SCALES = [0, 0.85, 1, 1.15, 1.3, 1.5, 2, 3];
const YEAR_GRID_COLUMNS = [0, 1, 2, 3, 4, 5, 6, 7, 100];

describe('yearGridMetrics: числовые инварианты на экстремальных размерах', () => {
  test('все поля конечны, в задокументированных границах, без NaN/деления на 0', () => {
    const violations: string[] = [];

    for (const width of YEAR_GRID_WIDTHS) {
      for (const fontScale of YEAR_GRID_FONT_SCALES) {
        for (const columns of YEAR_GRID_COLUMNS) {
          const metrics = getYearGridMetrics(width, fontScale, columns);
          const label = `getYearGridMetrics(${width}, ${fontScale}, ${columns})`;
          const values: Array<[string, number]> = Object.entries(metrics) as Array<
            [string, number]
          >;

          for (const [key, value] of values) {
            check(
              violations,
              Number.isFinite(value),
              `${label}: ${key} = ${value} (не finite)`,
            );
          }

          check(
            violations,
            Number.isInteger(metrics.dayCellSize),
            `${label}: dayCellSize = ${metrics.dayCellSize} не целое`,
          );
          check(
            violations,
            metrics.dayCellSize >= 14 && metrics.dayCellSize <= 22,
            `${label}: dayCellSize = ${metrics.dayCellSize} вне [14, 22]`,
          );
          check(
            violations,
            metrics.dayFontSize >= 7 && metrics.dayFontSize <= 9,
            `${label}: dayFontSize = ${metrics.dayFontSize} вне [7, 9]`,
          );
          check(
            violations,
            metrics.weekdayFontSize >= 6.4 && metrics.weekdayFontSize <= 9,
            `${label}: weekdayFontSize = ${metrics.weekdayFontSize} вне [6.4, 9]`,
          );
          check(
            violations,
            metrics.weekNumberFontSize >= 7 && metrics.weekNumberFontSize <= 9,
            `${label}: weekNumberFontSize = ${metrics.weekNumberFontSize} вне [7, 9]`,
          );
          check(
            violations,
            metrics.monthTitleFontSize >= 14 && metrics.monthTitleFontSize <= 16,
            `${label}: monthTitleFontSize = ${metrics.monthTitleFontSize} вне [14, 16]`,
          );
          check(
            violations,
            metrics.monthMetaFontSize >= 10.5 && metrics.monthMetaFontSize <= 12,
            `${label}: monthMetaFontSize = ${metrics.monthMetaFontSize} вне [10.5, 12]`,
          );
          check(
            violations,
            metrics.summaryLabelFontSize >= 8.5 &&
              metrics.summaryLabelFontSize <= 10,
            `${label}: summaryLabelFontSize = ${metrics.summaryLabelFontSize} вне [8.5, 10]`,
          );
          check(
            violations,
            metrics.summaryValueFontSize >= 11.5 &&
              metrics.summaryValueFontSize <= 13,
            `${label}: summaryValueFontSize = ${metrics.summaryValueFontSize} вне [11.5, 13]`,
          );
          check(
            violations,
            metrics.minimumTextScale >= 0.68 && metrics.minimumTextScale <= 0.78,
            `${label}: minimumTextScale = ${metrics.minimumTextScale} вне [0.68, 0.78]`,
          );
          check(
            violations,
            metrics.maxFontSizeMultiplier === 1,
            `${label}: maxFontSizeMultiplier должен быть 1`,
          );

          // Иерархия размеров шрифта не инвертируется давлением ширины.
          check(
            violations,
            metrics.dayFontSize >= metrics.weekdayFontSize,
            `${label}: dayFontSize < weekdayFontSize`,
          );
          check(
            violations,
            metrics.weekNumberFontSize >= metrics.weekdayFontSize,
            `${label}: weekNumberFontSize < weekdayFontSize`,
          );
          check(
            violations,
            metrics.monthMetaFontSize >= metrics.summaryLabelFontSize,
            `${label}: monthMetaFontSize < summaryLabelFontSize`,
          );
          check(
            violations,
            metrics.summaryValueFontSize >= metrics.summaryLabelFontSize,
            `${label}: summaryValueFontSize < summaryLabelFontSize`,
          );
        }
      }
    }

    expectNoViolations(violations);
  });

  test('деградация шрифтов монотонна по ширине, fontScale и числу колонок', () => {
    const violations: string[] = [];
    const widthsAsc = [320, 340, 360, 375, 390, 412, 430, 480, 600, 768, 800, 900, 1024, 1200, 1600, 2560];

    for (const columns of [1, 2, 3, 4, 6]) {
      for (const fontScale of [1, 1.3, 2]) {
        let previousDayFontSize = -Infinity;
        let previousDayCellSize = -Infinity;
        for (const width of widthsAsc) {
          const metrics = getYearGridMetrics(width, fontScale, columns);
          check(
            violations,
            metrics.dayFontSize >= previousDayFontSize,
            `ширина ${width}, cols ${columns}, scale ${fontScale}: dayFontSize убывает`,
          );
          check(
            violations,
            metrics.dayCellSize >= previousDayCellSize,
            `ширина ${width}, cols ${columns}, scale ${fontScale}: dayCellSize убывает`,
          );
          previousDayFontSize = metrics.dayFontSize;
          previousDayCellSize = metrics.dayCellSize;
        }
      }
    }

    for (const width of [320, 360, 430, 800]) {
      for (const columns of [1, 2, 3, 4, 6]) {
        let previousDayFontSize = Infinity;
        let previousMinimumScale = Infinity;
        for (const fontScale of [1, 1.1, 1.2, 1.3, 1.5, 2, 3]) {
          const metrics = getYearGridMetrics(width, fontScale, columns);
          check(
            violations,
            metrics.dayFontSize <= previousDayFontSize,
            `ширина ${width}, cols ${columns}: dayFontSize растёт с fontScale ${fontScale}`,
          );
          check(
            violations,
            metrics.minimumTextScale <= previousMinimumScale,
            `ширина ${width}, cols ${columns}: minimumTextScale растёт с fontScale ${fontScale}`,
          );
          previousDayFontSize = metrics.dayFontSize;
          previousMinimumScale = metrics.minimumTextScale;
        }
      }
    }

    for (const width of [320, 430, 800, 1200]) {
      let previousDayCellSize = Infinity;
      for (const columns of [1, 2, 3, 4, 5, 6]) {
        const metrics = getYearGridMetrics(width, 1, columns);
        check(
          violations,
          metrics.dayCellSize <= previousDayCellSize,
          `ширина ${width}: dayCellSize растёт с числом колонок ${columns}`,
        );
        previousDayCellSize = metrics.dayCellSize;
      }
    }

    expectNoViolations(violations);
  });

  test('неположительные и отрицательные размеры не дают отрицательных/NaN метрик', () => {
    const baseline = getYearGridMetrics(320, 1, 2);
    for (const width of [0, -1, -320]) {
      expect(getYearGridMetrics(width, 1, 2)).toEqual(baseline);
    }
    for (const fontScale of [0, -1]) {
      expect(getYearGridMetrics(320, fontScale, 2)).toEqual(baseline);
    }

    const negativeColumns = getYearGridMetrics(320, 1, -5);
    expect(negativeColumns.dayCellSize).toBeGreaterThanOrEqual(14);
    expect(negativeColumns.dayCellSize).toBeLessThanOrEqual(22);
  });

  test('getYearGridTextStyle: размер, lineHeight и Android-метрики', () => {
    const style = getYearGridTextStyle(9, { fontWeight: '600' });
    expect(style.fontSize).toBe(9);
    expect(style.lineHeight).toBe(Math.ceil(9 * 1.15));
    expect(style.fontWeight).toBe('600');

    const customLineHeight = getYearGridTextStyle(12, { lineHeight: 20 });
    expect(customLineHeight.lineHeight).toBe(20);

    const originalPlatform = Platform.OS;
    try {
      Platform.OS = 'android';
      const androidStyle = getYearGridTextStyle(12);
      expect(androidStyle.includeFontPadding).toBe(false);
      expect(androidStyle.textAlignVertical).toBe('center');
      expect(androidStyle.fontFamily).toBe('sans-serif');
    } finally {
      Platform.OS = originalPlatform;
    }
  });
});

const MONTH_LAYOUT_SIZES: Array<[number, number]> = [
  [320, 640],
  [320, 480],
  [360, 640],
  [360, 800],
  [375, 667],
  [390, 844],
  [393, 852],
  [412, 915],
  [430, 932],
  [640, 320],
  [844, 390],
  [800, 340],
  [240, 320],
  [320, 240],
  [700, 1000],
  [1000, 700],
  [900, 1200],
  [1200, 900],
  [1080, 2400],
  [2400, 1080],
  [1600, 2560],
  [2560, 1600],
  [1280, 800],
  [800, 1280],
];

const MONTH_CONTENT_MIN_WIDTH = 280;

describe('monthDetailLayout: ширины, split/stack и округления', () => {
  test('экстремальные размеры: конечные положительные ширины, split не превышает контейнер', () => {
    const violations: string[] = [];
    const horizontalPadding = layout.screenPaddingH * 2;

    for (const [windowWidth, windowHeight] of MONTH_LAYOUT_SIZES) {
      const label = `getMonthDetailLayoutMetrics(${windowWidth}x${windowHeight})`;
      const fullContentWidth = windowWidth - horizontalPadding;
      const contentWidth = getMonthContentMaxWidth(windowWidth, windowHeight);
      const metrics = getMonthDetailLayoutMetrics(windowWidth, windowHeight);

      check(
        violations,
        Number.isFinite(contentWidth),
        `${label}: getMonthContentMaxWidth = ${contentWidth}`,
      );
      check(
        violations,
        contentWidth > 0,
        `${label}: getMonthContentMaxWidth = ${contentWidth} не положительна`,
      );
      check(
        violations,
        contentWidth <= fullContentWidth,
        `${label}: maxWidth ${contentWidth} превышает доступные ${fullContentWidth}`,
      );
      check(
        violations,
        contentWidth >= Math.min(MONTH_CONTENT_MIN_WIDTH, fullContentWidth),
        `${label}: maxWidth ${contentWidth} ниже минимума ${MONTH_CONTENT_MIN_WIDTH}`,
      );

      check(
        violations,
        Number.isFinite(metrics.calendarColumnWidth),
        `${label}: calendarColumnWidth = ${metrics.calendarColumnWidth}`,
      );
      check(
        violations,
        metrics.calendarColumnWidth > 0,
        `${label}: calendarColumnWidth = ${metrics.calendarColumnWidth}`,
      );

      if (metrics.layout === 'split') {
        check(
          violations,
          windowWidth > windowHeight,
          `${label}: split в портретной ориентации`,
        );
        check(
          violations,
          metrics.calendarColumnWidth >= 150,
          `${label}: split-календарь уже 150 (${metrics.calendarColumnWidth})`,
        );
        check(
          violations,
          metrics.sideColumnWidth >= 160,
          `${label}: split-боковая колонка уже 160 (${metrics.sideColumnWidth})`,
        );
        check(
          violations,
          metrics.columnGap === MONTH_SPLIT_COLUMNS_GAP,
          `${label}: columnGap = ${metrics.columnGap}`,
        );
        const totalWidth =
          metrics.calendarColumnWidth +
          metrics.columnGap +
          metrics.sideColumnWidth;
        check(
          violations,
          totalWidth === fullContentWidth,
          `${label}: сумма ширин split ${totalWidth} != ${fullContentWidth}`,
        );
        check(
          violations,
          metrics.calendarColumnWidth <= 440,
          `${label}: split-календарь шире 440`,
        );
        check(
          violations,
          Number.isFinite(metrics.sideColumnWidth),
          `${label}: sideColumnWidth не finite`,
        );
      } else {
        check(
          violations,
          metrics.calendarColumnWidth === contentWidth,
          `${label}: stack ширина ${metrics.calendarColumnWidth} != maxWidth ${contentWidth}`,
        );
        if (windowWidth <= windowHeight) {
          check(
            violations,
            metrics.layout === 'stack',
            `${label}: портрет должен быть stack`,
          );
        }
      }
    }

    expectNoViolations(violations);
  });

  test('телефон/планшет, портрет/альбом: контракт максимальной ширины', () => {
    const horizontalPadding = layout.screenPaddingH * 2;

    // Портретный телефон — вся доступная ширина.
    expect(getMonthContentMaxWidth(390, 844)).toBe(390 - horizontalPadding);
    expect(getMonthContentMaxWidth(360, 800)).toBe(360 - horizontalPadding);

    // Портретный планшет — потолок 440.
    expect(getMonthContentMaxWidth(900, 1200)).toBe(440);
    expect(getMonthContentMaxWidth(1080, 2400)).toBe(440);
    expect(getMonthContentMaxWidth(1600, 2560)).toBe(440);

    // Альбом: как в портрете для того же устройства (мин. сторона минус отступы).
    expect(getMonthContentMaxWidth(844, 390)).toBe(390 - horizontalPadding);
    expect(getMonthContentMaxWidth(1200, 900)).toBe(900 - horizontalPadding);

    // Портретный телефон и планшет — stack, альбом — split при достаточной ширине.
    expect(getMonthDetailLayoutMetrics(390, 844).layout).toBe('stack');
    expect(getMonthDetailLayoutMetrics(900, 1200).layout).toBe('stack');
    expect(getMonthDetailLayoutMetrics(844, 390).layout).toBe('split');
    expect(getMonthDetailLayoutMetrics(1200, 900).layout).toBe('split');
    expect(getMonthDetailLayoutMetrics(1080, 2400).layout).toBe('stack');
    expect(getMonthDetailLayoutMetrics(2400, 1080).layout).toBe('split');

    // Маленькое альбомное окно (split-screen) уходит в stack без переполнения:
    // доступно 288, максимум = max(min(288, 208), 280) = 280 (минимум для сетки).
    expect(getMonthDetailLayoutMetrics(320, 240).layout).toBe('stack');
    expect(getMonthDetailLayoutMetrics(320, 240).calendarColumnWidth).toBe(280);
    expect(getMonthDetailLayoutMetrics(320, 240).calendarColumnWidth).toBeLessThanOrEqual(
      320 - horizontalPadding,
    );
  });

  test('getMonthCalendarScale / getMonthSideScale: клампы и конечность', () => {
    const calendarWidths = [0, -100, 100, 200, 280, 300, 359, 360, 361, 400, 1000];
    for (const width of calendarWidths) {
      const scale = getMonthCalendarScale(width);
      expect(Number.isFinite(scale)).toBe(true);
      expect(scale).toBeGreaterThanOrEqual(0.78);
      expect(scale).toBeLessThanOrEqual(1);
    }
    expect(getMonthCalendarScale(360)).toBe(1);
    expect(getMonthCalendarScale(0)).toBe(0.78);
    expect(getMonthCalendarScale(-100)).toBe(0.78);
    // Монотонность: чем шире колонка, тем больше масштаб (до 1).
    expect(getMonthCalendarScale(280)).toBeLessThan(
      getMonthCalendarScale(320),
    );

    const sideWidths = [0, -100, 100, 216, 300, 301, 1000];
    for (const width of sideWidths) {
      const scale = getMonthSideScale(width);
      expect(Number.isFinite(scale)).toBe(true);
      expect(scale).toBeGreaterThanOrEqual(0.72);
      expect(scale).toBeLessThanOrEqual(1);
    }
    expect(getMonthSideScale(300)).toBe(1);
    expect(getMonthSideScale(0)).toBe(0.72);
    expect(getMonthSideScale(-100)).toBe(0.72);
    expect(getMonthSideScale(216)).toBe(0.72);
  });

  test('регрессия D1: узкое альбомное окно (freeform/split-screen) не шире контейнера', () => {
    // Регрессия по дефекту D1 из аудита релиза 14.0 (исправлен 2026-12-06):
    // до фикса getMonthContentMaxWidth() в альбомной ветке возвращал
    // Math.max(w, MONTH_CONTENT_MIN_WIDTH), из-за чего захардкоженный минимум
    // 280dp оказывался БОЛЬШЕ доступной ширины (windowWidth - 2*16) для окон
    // 221..311dp (минимальный размер окна Android freeform/multi-window ~220dp).
    // Календарь (width: 280) обрезался справа контейнером (overflow: hidden):
    // нарушался инвариант «сумма ширин не превышает контейнер».
    //
    // Фикс в src/pages/month/ui/monthDetailLayout.ts (альбомная ветка):
    //   const availableWidth = Math.min(fullContentWidth, minDimension - horizontalPadding);
    //   return Math.max(
    //     0,
    //     Math.min(Math.max(availableWidth, MONTH_CONTENT_MIN_WIDTH), fullContentWidth),
    //   );
    // Тест должен падать, если минимум снова начнёт «продавливать» контейнер.
    const violations: string[] = [];
    const horizontalPadding = layout.screenPaddingH * 2;

    for (let windowWidth = 220; windowWidth <= 320; windowWidth += 1) {
      for (let windowHeight = 220; windowHeight < windowWidth; windowHeight += 7) {
        const fullContentWidth = windowWidth - horizontalPadding;
        const contentWidth = getMonthContentMaxWidth(
          windowWidth,
          windowHeight,
        );
        const metrics = getMonthDetailLayoutMetrics(
          windowWidth,
          windowHeight,
        );
        check(
          violations,
          contentWidth <= fullContentWidth,
          `${windowWidth}x${windowHeight}: maxWidth ${contentWidth} > доступных ${fullContentWidth}`,
        );
        check(
          violations,
          metrics.calendarColumnWidth <= fullContentWidth,
          `${windowWidth}x${windowHeight}: ширина календаря ${metrics.calendarColumnWidth} > доступных ${fullContentWidth}`,
        );
      }
    }

    // Конкретный воспроизводимый случай из отчёта.
    expect(getMonthContentMaxWidth(300, 200)).toBeLessThanOrEqual(300 - 32);
    expect(getMonthDetailLayoutMetrics(280, 240).calendarColumnWidth).toBeLessThanOrEqual(
      280 - 32,
    );

    expectNoViolations(violations);
  });

  test('крайние размеры окна не дают исключений и NaN', () => {
    const sizes: Array<[number, number]> = [
      [0, 0],
      [1, 1],
      [-100, -100],
      [-100, 800],
      [800, -100],
      [10000, 10000],
    ];

    for (const [width, height] of sizes) {
      const metrics = getMonthDetailLayoutMetrics(width, height);
      expect(Number.isFinite(metrics.calendarColumnWidth)).toBe(true);
      if (metrics.layout === 'split') {
        expect(Number.isFinite(metrics.sideColumnWidth)).toBe(true);
      }
      expect(Number.isFinite(getMonthContentMaxWidth(width, height))).toBe(true);
    }
  });
});
