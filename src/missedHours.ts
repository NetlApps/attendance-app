import type { Attendance, Status } from './types';
import { isClassHour } from './utils';

/** Сколько часов длится обычная пара. */
export const REGULAR_PAIR_HOURS = 2;
/** Сколько часов длится классный час. */
export const CLASS_HOUR_HOURS = 1;

export interface MissedHoursSummary {
  /** Пропущено часов без уважительной причины («Не было»). */
  unexcused: number;
  /** Пропущено часов по болезни или уважительной причине. */
  excused: number;
  /** Всего пропущено часов. */
  total: number;
}

/** Учебные часы одного занятия: классный час — 1 ч, обычная пара — 2 ч. */
export function pairHours(pairNumber: number): number {
  return isClassHour(pairNumber) ? CLASS_HOUR_HOURS : REGULAR_PAIR_HOURS;
}

/** Суммирует пропущенные часы по отметкам студента. */
export function missedHoursForRecords(records: Attendance[]): MissedHoursSummary {
  let unexcused = 0;
  let excused = 0;
  for (const record of records) {
    const hours = pairHours(record.pairNumber);
    if (record.status === 'absent') unexcused += hours;
    else if (record.status === 'sick' || record.status === 'excused') excused += hours;
  }
  return { unexcused, excused, total: unexcused + excused };
}

/** Общая длительность отмеченных пар дня в часах. */
export function totalHoursForPairs(pairNumbers: Iterable<number>): number {
  let total = 0;
  for (const pairNumber of pairNumbers) total += pairHours(pairNumber);
  return total;
}

/** Пропуск по болезни или уважительной причине — уважительная причина. */
export function isExcusedAbsenceStatus(status: Status): boolean {
  return status === 'sick' || status === 'excused';
}
