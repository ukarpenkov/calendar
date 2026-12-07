/** Число дней в календарном году (365 или 366) — високосность через 29 февраля. */
export function getExpectedDayCount(year: number): number {
  return new Date(Date.UTC(year, 1, 29)).getUTCDate() === 29 ? 366 : 365;
}
