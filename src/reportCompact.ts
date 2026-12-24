import { STATUS_META, STATUS_ORDER } from './constants';
import { buildReportData, type ReportStudentEntry } from './reportData';
import {
  missedHoursForRecords,
  pairHours,
  totalHoursForPairs,
} from './missedHours';
import type { Attendance, Group, Status, Student } from './types';
import {
  comparePairNumbers,
  formatDate,
  formatDateShort,
  monthLabel,
  plural,
  shortName,
  slotShortName,
  todayISO,
  weekdayShort,
} from './utils';

export type ReportView = 'pairs' | 'symbols' | 'hours';
export type CompactReportView = Exclude<ReportView, 'pairs'>;

export interface CompactDay {
  date: string;
  pairs: number[];
  /** Сколько всего часов в отмеченных парах этого дня. */
  hours: number;
}

export interface CompactPart {
  symbol: string;
  status: Status | null;
}

/** Обозначения для компактного вида: один символ на пару. */
export const COMPACT_SYMBOLS: Record<Status, string> = {
  present: '+',
  absent: '-',
  sick: 'Б',
  excused: 'У',
  late: 'О',
};

/** Одна колонка компактного отчёта — учебный день и его пары. */
export function buildCompactDays(
  columns: { date: string; pairNumber: number }[],
): CompactDay[] {
  const map = new Map<string, number[]>();
  for (const column of columns) {
    const pairs = map.get(column.date) ?? [];
    pairs.push(column.pairNumber);
    map.set(column.date, pairs);
  }
  return [...map.entries()].map(([date, pairs]) => {
    const sortedPairs = [...pairs].sort(comparePairNumbers);
    return {
      date,
      pairs: sortedPairs,
      hours: totalHoursForPairs(sortedPairs),
    };
  });
}

export function buildCompactParts(
  day: CompactDay,
  records: Map<string, Attendance>,
  studentId: string,
): CompactPart[] {
  const parts = day.pairs.map((pairNumber) => {
    const record = records.get(`${studentId}|${day.date}|${pairNumber}`);
    return record
      ? { symbol: COMPACT_SYMBOLS[record.status], status: record.status }
      : { symbol: '—', status: null };
  });

  const firstStatus = parts[0]?.status ?? null;
  const allMissing = parts.every((part) => part.status === null);
  if (allMissing) return [{ symbol: '—', status: null }];

  const allSame =
    firstStatus !== null && parts.every((part) => part.status === firstStatus);
  if (allSame) {
    return [{ symbol: COMPACT_SYMBOLS[firstStatus], status: firstStatus }];
  }
  return parts;
}

export function compactDayLabel(day: CompactDay, parts: CompactPart[]): string {
  const dateLabel = formatDate(day.date);
  const first = parts[0];
  if (!first) return dateLabel;

  if (parts.length === 1) {
    const statusLabel = first.status
      ? STATUS_META[first.status].label
      : 'нет отметки';
    return day.pairs.length > 1
      ? `${dateLabel}: все пары — ${statusLabel}`
      : `${dateLabel}: ${statusLabel}`;
  }

  return `${dateLabel}: ${parts
    .map((part, index) => {
      const pairLabel = slotShortName(day.pairs[index]);
      const statusLabel = part.status
        ? STATUS_META[part.status].label
        : 'нет отметки';
      return `${pairLabel} — ${statusLabel}`;
    })
    .join(', ')}`;
}

export interface HoursDayBreakdown {
  markedPairs: number;
  attendedPairs: number;
  latePairs: number;
  absentPairs: number;
  sickPairs: number;
  excusedPairs: number;
  /** Часы без уважительной причины. */
  unexcused: number;
  /** Часы по болезни или уважительной причине. */
  excused: number;
}

/** Разбор одного дня студента для вида «Часы». */
export function dayHoursBreakdown(
  day: CompactDay,
  records: Map<string, Attendance>,
  studentId: string,
): HoursDayBreakdown {
  const breakdown: HoursDayBreakdown = {
    markedPairs: 0,
    attendedPairs: 0,
    latePairs: 0,
    absentPairs: 0,
    sickPairs: 0,
    excusedPairs: 0,
    unexcused: 0,
    excused: 0,
  };
  for (const pairNumber of day.pairs) {
    const record = records.get(`${studentId}|${day.date}|${pairNumber}`);
    if (!record) continue;
    breakdown.markedPairs += 1;
    const hours = pairHours(pairNumber);
    if (record.status === 'present') {
      breakdown.attendedPairs += 1;
    } else if (record.status === 'late') {
      breakdown.attendedPairs += 1;
      breakdown.latePairs += 1;
    } else if (record.status === 'absent') {
      breakdown.absentPairs += 1;
      breakdown.unexcused += hours;
    } else if (record.status === 'sick') {
      breakdown.sickPairs += 1;
      breakdown.excused += hours;
    } else if (record.status === 'excused') {
      breakdown.excusedPairs += 1;
      breakdown.excused += hours;
    }
  }
  return breakdown;
}

/**
 * Ячейка дня в виде «Часы»: «+» — был, число без кружка — часы без
 * уважительной причины, число в кружке — часы по болезни/уважительной причине.
 */
export function buildHoursParts(
  day: CompactDay,
  records: Map<string, Attendance>,
  studentId: string,
): CompactPart[] {
  const breakdown = dayHoursBreakdown(day, records, studentId);
  if (breakdown.markedPairs === 0) return [{ symbol: '—', status: null }];

  const parts: CompactPart[] = [];
  if (breakdown.attendedPairs > 0) {
    parts.push({ symbol: '+', status: 'present' });
  }
  if (breakdown.unexcused > 0) {
    parts.push({ symbol: String(breakdown.unexcused), status: 'absent' });
  }
  if (breakdown.excused > 0) {
    parts.push({ symbol: String(breakdown.excused), status: 'excused' });
  }
  return parts;
}

/** Подробная подпись ячейки дня в виде «Часы». */
export function hoursDayLabel(
  day: CompactDay,
  records: Map<string, Attendance>,
  studentId: string,
): string {
  const dateLabel = formatDate(day.date);
  const breakdown = dayHoursBreakdown(day, records, studentId);
  if (breakdown.markedPairs === 0) return `${dateLabel}: нет отметки`;

  const details: string[] = [];
  if (breakdown.attendedPairs > 0) {
    const late =
      breakdown.latePairs > 0 ? `, в том числе опоздал: ${breakdown.latePairs}` : '';
    details.push(`посещено ${breakdown.attendedPairs} из ${day.pairs.length} пар${late}`);
  }
  if (breakdown.unexcused > 0) {
    details.push(`${breakdown.unexcused} ч пропущено без уважительной причины`);
  }
  if (breakdown.excused > 0) {
    details.push(
      `${breakdown.excused} ч пропущено по уважительной причине (болезнь или уваж.)`,
    );
  }
  const unmarked = day.pairs.length - breakdown.markedPairs;
  if (unmarked > 0) {
    details.push(`нет отметки: ${unmarked} ${plural(unmarked, 'пара', 'пары', 'пар')}`);
  }
  return `${dateLabel}: ${details.join('; ')}`;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

function percentClass(value: string): string {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return 'is-neutral';
  if (number >= 75) return 'is-good';
  if (number >= 50) return 'is-warn';
  return 'is-bad';
}

export interface CompactReportHtmlOptions {
  group: Group;
  /** Все студенты приложения: функция оставит только нужную группу. */
  students: Student[];
  /** Отметки только за выбранный месяц и только этой группы. */
  records: Attendance[];
  month: string;
  /** Вид таблицы: обычные символы или часы. По умолчанию — символы. */
  view?: CompactReportView;
}

function compactRowHtml(
  entry: ReportStudentEntry,
  days: CompactDay[],
  recordLookup: Map<string, Attendance>,
  view: CompactReportView,
): string {
  const number = entry.student.archived
    ? '<span class="num is-archived" title="Архив">А</span>'
    : `<span class="num">${escapeHtml(String(entry.number ?? ''))}</span>`;
  const archived = entry.student.archived
    ? '<span class="tag">архив</span>'
    : '';
  const hours = missedHoursForRecords(entry.records);
  const summary = `${entry.total} отм. · ${entry.missed} проп. · ${hours.total} ч (${hours.unexcused} неуваж., ${hours.excused} уваж.)`;

  const cells = days
    .map((day) => {
      const parts =
        view === 'hours'
          ? buildHoursParts(day, recordLookup, entry.student.id)
          : buildCompactParts(day, recordLookup, entry.student.id);
      const label =
        view === 'hours'
          ? hoursDayLabel(day, recordLookup, entry.student.id)
          : compactDayLabel(day, parts);
      const symbols = parts
        .map((part) => {
          const className =
            view === 'hours'
              ? `hours-token${part.status ? ` s-${part.status}` : ' is-empty'}`
              : `sym${part.status ? ` s-${part.status}` : ' is-empty'}`;
          const title =
            view === 'hours'
              ? part.status === 'excused'
                ? 'Уважительная причина / болезнь (часы)'
                : part.status === 'absent'
                  ? 'Без уважительной причины (часы)'
                  : part.status === 'present'
                    ? 'Был'
                    : 'Нет отметки'
              : part.status
                ? STATUS_META[part.status].label
                : 'Нет отметки';
          return `<span class="${className}" title="${escapeHtml(title)}">${escapeHtml(
            part.symbol,
          )}</span>`;
        })
        .join('');
      return `<td class="day-cell"><span class="seq${
        view === 'hours' ? ' seq-hours' : ''
      }" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(
        label,
      )}">${symbols}</span></td>`;
    })
    .join('');

  return `<tr>
  <th class="name-cell" scope="row">
    ${number}
    <span class="student-name" title="${escapeHtml(entry.student.fullName)}">${escapeHtml(
      shortName(entry.student.fullName),
    )}</span>${archived}
    <span class="row-summary">${escapeHtml(summary)}</span>
  </th>
  ${cells}
  <td class="total-col">${entry.total}</td>
  <td class="total-col">${entry.counts.present}</td>
  <td class="total-col">${entry.counts.absent}</td>
  <td class="total-col">${entry.counts.sick}</td>
  <td class="total-col">${entry.counts.excused}</td>
  <td class="total-col">${entry.counts.late}</td>
  <td class="total-col percent ${percentClass(entry.percent)}">${escapeHtml(
    entry.percent,
  )}</td>
  <td class="total-col hours-total${hours.unexcused > 0 ? ' is-unexcused' : ' is-zero'}">${hours.unexcused}</td>
  <td class="total-col hours-total${hours.excused > 0 ? ' is-excused' : ' is-zero'}">${hours.excused}</td>
</tr>`;
}

/**
 * Самостоятельный HTML-файл с таблицей посещаемости, как на экране отчётов:
 * студенты по строкам, дни по столбцам, итоги и легенда. Без карточек
 * студентов и внешних ресурсов — можно отправить в мессенджер, открыть
 * в браузере или распечатать.
 */
export function buildCompactReportHtml({
  group,
  students,
  records,
  month,
  view = 'symbols',
}: CompactReportHtmlOptions): string {
  const data = buildReportData({ group, students, records });
  const totalHours = missedHoursForRecords(data.records);

  const columns: { date: string; pairNumber: number }[] = [];
  const seen = new Set<string>();
  for (const record of data.records) {
    const key = `${record.date}|${record.pairNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    columns.push({ date: record.date, pairNumber: record.pairNumber });
  }
  const days = buildCompactDays(columns);

  const recordLookup = new Map<string, Attendance>();
  for (const record of data.records) {
    recordLookup.set(
      `${record.studentId}|${record.date}|${record.pairNumber}`,
      record,
    );
  }

  const headDays = days
    .map(
      (day) =>
        `<th class="day-head" title="${day.pairs.length} ${
          plural(day.pairs.length, 'пара', 'пары', 'пар')
        } · ${day.hours} ч"><span class="day-date">${escapeHtml(
          formatDateShort(day.date),
        )}</span><small>${escapeHtml(weekdayShort(day.date))}</small><em>${
          view === 'hours' ? `${day.hours} ч` : `${day.pairs.length} п.`
        }</em></th>`,
    )
    .join('');

  const rows = data.entries
    .map((entry) => compactRowHtml(entry, days, recordLookup, view))
    .join('');

  const empty = rows
    ? rows
    : `<tr><td class="empty" colspan="${days.length + 10}">За выбранный месяц нет отметок.</td></tr>`;

  const emptyLegend = '<span><b class="is-empty">—</b>нет отметки</span>';
  const legend =
    view === 'hours'
      ? `<span><b class="s-present">+</b>был</span>
      <span><b class="s-absent">2</b>неуваж. пропуск (часы)</span>
      <span><b class="hours-badge">2</b>уваж. причина / болезнь (часы)</span>
      ${emptyLegend}`
      : `${STATUS_ORDER.map(
          (status) =>
            `<span><b class="s-${status}">${escapeHtml(COMPACT_SYMBOLS[status])}</b>${escapeHtml(
              STATUS_META[status].short,
            )}</span>`,
        ).join('')}${emptyLegend}`;

  const title = `${group.name} — ${monthLabel(month)}`;
  const generated = formatDate(todayISO());
  const summary = `${data.activeStudents} ${plural(
    data.activeStudents,
    'студент',
    'студента',
    'студентов',
  )} · ${data.totalLessons} ${plural(
    data.totalLessons,
    'занятие',
    'занятия',
    'занятий',
  )} · посещаемость ${data.overallPercent} · пропусков: ${data.absences} · часов пропущено: ${totalHours.total} (неуваж. ${totalHours.unexcused} · уваж. ${totalHours.excused})`;

  return `${String.fromCharCode(0xfeff)}<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no, address=no, email=no, date=no">
<meta name="color-scheme" content="light">
<title>${escapeHtml(title)}</title>
<style>
:root {
  color-scheme: light;
  --ink: #0f172a;
  --muted: #64748b;
  --line: #dbe3ee;
  --soft: #f1f5f9;
  --accent: #4338ca;
  --green: #15803d;
  --red: #b91c1c;
  --amber: #b45309;
  --blue: #1d4ed8;
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  margin: 0;
  padding: 22px 14px 38px;
  background: #eef2f8;
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  word-break: break-word;
  overflow-wrap: break-word;
}
.page {
  max-width: 1120px;
  margin: 0 auto;
  padding: 22px;
  border-radius: 20px;
  background: #fff;
  box-shadow: 0 18px 50px rgba(15, 23, 42, 0.12);
}
.head { margin-bottom: 14px; }
.eyebrow {
  margin: 0 0 4px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}
h1 { margin: 0; font-size: 24px; line-height: 1.15; letter-spacing: -0.02em; }
.meta { margin: 5px 0 0; color: var(--muted); font-size: 12px; }
.summary {
  margin: 0 0 12px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--soft);
  color: #334155;
  font-size: 12px;
}
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 6px 5px; text-align: center; vertical-align: middle; }
tr:last-child th, tr:last-child td { border-bottom: 0; }
th:last-child, td:last-child { border-right: 0; }
thead th { background: var(--soft); color: #475569; font-size: 10px; font-weight: 700; vertical-align: bottom; }
.day-head span, .day-head small, .day-head em { display: block; font-style: normal; }
.day-head .day-date { color: #0f172a; font-size: 10.5px; font-weight: 800; }
.day-head small { color: var(--muted); font-size: 9px; }
.day-head em { color: var(--accent); font-size: 9px; font-weight: 700; }
.name-cell { min-width: 150px; padding: 7px 8px; text-align: left; font-weight: 500; line-height: 1.25; }
.num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  margin-right: 5px;
  border-radius: 6px;
  background: #eef2ff;
  color: #4338ca;
  font-size: 9.5px;
  font-weight: 800;
}
.num.is-archived { background: var(--soft); color: var(--muted); }
.student-name { overflow-wrap: anywhere; }
.tag {
  display: inline-block;
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 999px;
  background: #e2e8f0;
  color: #475569;
  font-size: 9px;
  font-weight: 700;
}
.row-summary { display: none; margin-top: 2px; color: var(--muted); font-size: 9.5px; font-weight: 600; line-height: 1.25; }
.day-cell { padding: 5px 3px; }
.seq {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 1px;
  min-height: 28px;
  padding: 0 4px;
  border-radius: 7px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.02em;
}
.seq-hours { gap: 3px; }
.sym { display: inline-block; }
.hours-token { display: inline-flex; align-items: center; justify-content: center; min-width: 12px; font-weight: 800; }
.s-present { color: var(--green); }
.s-absent { color: var(--red); }
.s-sick { color: var(--amber); }
.s-excused { color: var(--blue); }
.s-late { color: #c2410c; }
.hours-token.s-excused {
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1.4px solid currentColor;
  border-radius: 999px;
  font-size: 10.5px;
  line-height: 1;
}
.is-empty { color: #94a3b8; font-weight: 500; }
.total-col { min-width: 38px; background: #f8fafc; color: #334155; font-variant-numeric: tabular-nums; font-weight: 600; }
.total-col.hours-total { min-width: 42px; }
.hours-total.is-unexcused { color: var(--red); }
.hours-total.is-excused { color: var(--blue); }
.hours-total.is-zero { color: var(--muted); font-weight: 500; }
.percent { color: var(--accent); font-weight: 800; }
.percent.is-good { color: var(--green); }
.percent.is-warn { color: var(--amber); }
.percent.is-bad { color: var(--red); }
.legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 12px; color: #475569; font-size: 11px; }
.legend span { display: inline-flex; align-items: center; gap: 4px; }
.legend b { display: inline-flex; justify-content: center; min-width: 12px; font-family: inherit; font-size: 12px; }
.legend b.hours-badge {
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border: 1.4px solid var(--blue);
  border-radius: 999px;
  color: var(--blue);
  font-size: 10px;
}
.formula { margin: 6px 0 0; color: var(--muted); font-size: 10px; }
@media (max-width: 639px) {
  body { padding: 8px; }
  .page { padding: 14px; border-radius: 12px; }
  h1 { font-size: 20px; }
  .table-wrap { border-radius: 9px; }
  table { font-size: 11px; }
  .total-col { display: none; }
  .row-summary { display: block; }
}
@media print {
  @page { size: A4 landscape; margin: 8mm; }
  body { padding: 0; background: #fff; font-size: 10px; }
  .page { max-width: none; padding: 0; border-radius: 0; box-shadow: none; }
  .head { margin-bottom: 7px; }
  h1 { font-size: 16pt; }
  .summary { margin-bottom: 6px; padding: 5px 7px; font-size: 9px; }
  .table-wrap { overflow: visible; border-radius: 0; }
  table { width: 100%; table-layout: fixed; font-size: 8px; }
  th, td { padding: 2px 1.5px; }
  thead th { font-size: 6.4px; white-space: nowrap; }
  .name-head, .name-cell { width: 12%; }
  .total-col { width: 3.2%; }
  .total-col.hours-total { width: 3.8%; }
  .day-head, .day-cell { width: auto; white-space: normal; }
  .day-cell { padding: 1.5px 1px; }
  .day-head .day-date { font-size: 7.2px; }
  .day-head small, .day-head em { font-size: 6.5px; }
  .name-cell { min-width: 0; padding: 2px 3px; font-size: 7.2px; }
  .num { min-width: 0; height: auto; margin-right: 2px; padding: 0; background: transparent; font-size: 6.5px; }
  .seq { min-height: 0; padding: 0; font-size: 10px; }
  .seq-hours { gap: 1.5px; }
  .hours-token.s-excused {
    min-width: 9px;
    height: 9px;
    padding: 0 2px;
    border-width: 0.7px;
    font-size: 6px;
  }
  .total-col { display: table-cell; min-width: 0; font-size: 7px; }
  .row-summary { display: none; }
  .legend { margin-top: 5px; font-size: 8px; }
  .legend b { font-size: 9px; }
  .legend b.hours-badge {
    min-width: 9px;
    height: 9px;
    padding: 0 2px;
    border-width: 0.7px;
    font-size: 6px;
  }
  .formula { font-size: 7.5px; }
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
}
</style>
</head>
<body>
<div class="page">
  <header class="head">
    <p class="eyebrow">Ведомость посещаемости</p>
    <h1>${escapeHtml(group.name)}</h1>
    <p class="meta">${escapeHtml(monthLabel(month))} · сформировано ${escapeHtml(
      generated,
    )}</p>
  </header>
  <p class="summary">${escapeHtml(summary)}</p>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th class="name-head">№ / Студент</th>
          ${headDays}
          <th class="total-col" title="Всего отмечено">Всего</th>
          <th class="total-col">Есть</th>
          <th class="total-col">Нет</th>
          <th class="total-col">Болеет</th>
          <th class="total-col">Уваж.</th>
          <th class="total-col">Опоздал</th>
          <th class="total-col">%</th>
          <th class="total-col hours-total" title="Пропущено часов без уважительной причины">Неуваж., ч</th>
          <th class="total-col hours-total" title="Пропущено часов по болезни и уважительной причине">Уваж., ч</th>
        </tr>
      </thead>
      <tbody>
        ${empty}
      </tbody>
    </table>
  </div>
  <div class="legend">${legend}</div>
  <p class="formula">% = (Есть + Опоздал) / Всего отмечено × 100 · Пара = 2 ч, классный час = 1 ч · в кружке — уважительная причина (болезнь или уваж.)</p>
</div>
</body>
</html>`;
}
