/**
 * Calendar-month helpers. A month is written "YYYY-MM"; a date is "YYYY-MM-DD".
 * All dates are calendar dates in America/New_York (SPEC §1), so no time-zone
 * arithmetic is needed here: everything works on plain calendar fields.
 */

export type Month = string; // "YYYY-MM"
export type DateStr = string; // "YYYY-MM-DD"

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function parseMonth(m: Month): { year: number; month: number } {
  const match = MONTH_RE.exec(m);
  if (!match) throw new Error(`Invalid month: ${m}`);
  return { year: Number(match[1]), month: Number(match[2]) };
}

export function formatMonth(year: number, month: number): Month {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/** Month index (months since year 0), for ordering and arithmetic. */
export function monthIndex(m: Month): number {
  const { year, month } = parseMonth(m);
  return year * 12 + (month - 1);
}

export function fromMonthIndex(i: number): Month {
  return formatMonth(Math.floor(i / 12), (i % 12) + 1);
}

export function addMonths(m: Month, n: number): Month {
  return fromMonthIndex(monthIndex(m) + n);
}

export function compareMonths(a: Month, b: Month): number {
  return monthIndex(a) - monthIndex(b);
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** D(M) in SPEC §1. */
export function daysInMonth(m: Month): number {
  const { year, month } = parseMonth(m);
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isValidDate(d: DateStr): boolean {
  const match = DATE_RE.exec(d);
  if (!match) return false;
  const day = Number(match[3]);
  return day <= daysInMonth(`${match[1]}-${match[2]}`);
}

export function dateOf(m: Month, day: number): DateStr {
  return `${m}-${String(day).padStart(2, "0")}`;
}

/** Cutoff(M) in SPEC §1: the 25th of month M−1 (end of that day, New York time). */
export function cutoffDate(m: Month): DateStr {
  return dateOf(addMonths(m, -1), 25);
}
