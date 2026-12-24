import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  absenceCsvFileName,
  buildAbsencesCsv,
  type AbsenceFilter,
} from '../absenceReport';
import { ABSENCE_STATUSES, STATUS_META, STATUS_ORDER } from '../constants';
import type { Attendance, Status, Student } from '../types';
import { useApp } from '../store';
import {
  comparePairNumbers,
  downloadTextFile,
  formatDate,
  formatDateShort,
  formatPercent,
  monthLabel,
  shareReportFile,
  shortName,
  slotName,
  slotShortName,
  statusCounts,
  todayISO,
  weekdayShort,
} from '../utils';
import { buildReportCsv, reportFileName } from '../reportCsv';
import { reportHtmlFileName } from '../reportHtml';
import {
  buildCompactDays,
  buildCompactParts,
  buildCompactReportHtml,
  buildHoursParts,
  compactDayLabel,
  hoursDayLabel,
  type ReportView,
} from '../reportCompact';
import { missedHoursForRecords, type MissedHoursSummary } from '../missedHours';
import { AttendanceEditModal } from '../components/AttendanceEditModal';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { PageHeader } from '../components/PageHeader';
import {
  GroupAbsencesModal,
  StudentAttendanceModal,
  type AbsenceEntry,
} from '../components/ReportAttendanceModal';
import { ReportStudentDetail } from '../components/ReportStudentDetail';
import { StatusChip } from '../components/StatusChip';

interface ReportsScreenProps {
  onMark: () => void;
  onGroups: () => void;
}

interface ReportColumn {
  key: string;
  date: string;
  pairNumber: number;
}

interface ReportRow {
  student: Student;
  number?: number;
  counts: Record<Status, number>;
  hours: MissedHoursSummary;
  total: number;
  missed: number;
  percent: string;
}

interface EditingCell {
  student: Student;
  record: Attendance;
}

export function ReportsScreen({ onMark, onGroups }: ReportsScreenProps) {
  const { data, activeGroup, notify } = useApp();
  const [groupId, setGroupId] = useState(
    () => activeGroup?.id ?? data.groups[0]?.id ?? '',
  );
  const [month, setMonth] = useState(() => todayISO().slice(0, 7));
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [detailStudentId, setDetailStudentId] = useState<string | null>(null);
  const [absencesOpen, setAbsencesOpen] = useState(false);
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);
  const [reportView, setReportView] = useState<ReportView>('pairs');
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const groupPickerRef = useRef<HTMLDivElement | null>(null);
  const canSharePdf =
    typeof window !== 'undefined' && Boolean(window.AndroidApp?.sharePdf);
  const shareHint = canSharePdf
    ? '«Красивый отчёт» отправляет PDF — его принимают ВК, MAX и Telegram.'
    : '«Красивый отчёт» отправляет HTML; если мессенджер его не принимает, сохраните PDF через «Печать / PDF» → «Сохранить как PDF».';

  const group =
    data.groups.find((candidate) => candidate.id === groupId) ?? data.groups[0];

  useEffect(() => {
    setDetailStudentId(null);
    setAbsencesOpen(false);
    setExpandedStudentId(null);
  }, [group?.id, month]);

  useEffect(() => {
    if (!groupMenuOpen) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (
        groupPickerRef.current &&
        !groupPickerRef.current.contains(event.target as Node)
      ) {
        setGroupMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setGroupMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [groupMenuOpen]);

  const monthRecords = useMemo(() => {
    if (!group) return [];
    return data.attendance
      .filter(
        (record) => record.groupId === group.id && record.date.startsWith(month),
      )
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          comparePairNumbers(a.pairNumber, b.pairNumber),
      );
  }, [data.attendance, group, month]);

  const columns = useMemo<ReportColumn[]>(() => {
    const seen = new Set<string>();
    const result: ReportColumn[] = [];
    for (const record of monthRecords) {
      const key = `${record.date}|${record.pairNumber}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ key, date: record.date, pairNumber: record.pairNumber });
      }
    }
    return result;
  }, [monthRecords]);

  const days = useMemo(() => buildCompactDays(columns), [columns]);

  const recordLookup = useMemo(() => {
    const map = new Map<string, Attendance>();
    for (const record of monthRecords) {
      map.set(`${record.studentId}|${record.date}|${record.pairNumber}`, record);
    }
    return map;
  }, [monthRecords]);

  const recordsByStudent = useMemo(() => {
    const map = new Map<string, Attendance[]>();
    for (const record of monthRecords) {
      const list = map.get(record.studentId) ?? [];
      list.push(record);
      map.set(record.studentId, list);
    }
    return map;
  }, [monthRecords]);

  const rows = useMemo<ReportRow[]>(() => {
    if (!group) return [];
    const groupStudents = data.students
      .filter((student) => student.groupId === group.id)
      .sort((a, b) => a.order - b.order || a.fullName.localeCompare(b.fullName, 'ru'));
    const relevant = groupStudents.filter(
      (student) => !student.archived || (recordsByStudent.get(student.id)?.length ?? 0) > 0,
    );
    const result: ReportRow[] = [];
    let displayNumber = 0;
    for (const student of relevant) {
      const records = recordsByStudent.get(student.id) ?? [];
      const counts = statusCounts(records);
      const visited = counts.present + counts.late;
      if (!student.archived) displayNumber += 1;
      result.push({
        student,
        number: student.archived ? undefined : displayNumber,
        counts,
        hours: missedHoursForRecords(records),
        total: records.length,
        missed: counts.absent + counts.sick + counts.excused,
        percent: formatPercent(visited, records.length),
      });
    }
    return result;
  }, [data.students, group, recordsByStudent]);

  const totals = useMemo(() => {
    const counts = statusCounts(monthRecords);
    const absent = counts.absent + counts.sick + counts.excused;
    const visited = counts.present + counts.late;
    const percent = formatPercent(visited, monthRecords.length);
    return { counts, absent, percent, hours: missedHoursForRecords(monthRecords) };
  }, [monthRecords]);

  const absenceEntries = useMemo<AbsenceEntry[]>(() => {
    const students = new Map(data.students.map((student) => [student.id, student]));
    return monthRecords.flatMap((record) => {
      if (!ABSENCE_STATUSES.includes(record.status)) return [];
      const student = students.get(record.studentId);
      return student ? [{ record, student }] : [];
    });
  }, [data.students, monthRecords]);

  const detailRow = rows.find((row) => row.student.id === detailStudentId) ?? null;
  const dayView = reportView !== 'pairs';

  const handleExport = () => {
    if (!group || monthRecords.length === 0) {
      notify('За выбранный месяц пока нет данных для отчёта.', 'info');
      return;
    }

    downloadTextFile(
      reportFileName(group.name, month),
      buildReportCsv({
        group,
        students: data.students,
        records: monthRecords,
        periodLabel: monthLabel(month),
        periodCaption: 'Месяц',
      }),
      'text/csv;charset=utf-8',
    );
  };

  const handleExportAbsencesCsv = (entries: AbsenceEntry[], filter: AbsenceFilter) => {
    if (!group || entries.length === 0) {
      notify('Нет пропусков для выгрузки.', 'info');
      return;
    }
    downloadTextFile(
      absenceCsvFileName(group.name, month, filter),
      buildAbsencesCsv({
        groupName: group.name,
        month,
        filter,
        entries,
      }),
      'text/csv;charset=utf-8',
    );
  };

  const handleShareHtml = async () => {
    if (!group || monthRecords.length === 0) {
      notify('За выбранный месяц пока нет данных для отчёта.', 'info');
      return;
    }
    try {
      if (canSharePdf) {
        notify('Готовлю PDF для отправки…', 'info');
      }
      const result = await shareReportFile(
        reportHtmlFileName(group.name, month),
        buildCompactReportHtml({
          group,
          students: data.students,
          records: monthRecords,
          month,
          view: reportView === 'hours' ? 'hours' : 'symbols',
        }),
        `Отчёт за ${monthLabel(month)}`,
        true,
      );
      if (result === 'downloaded') {
        notify('Файл сохранён в «Загрузки».', 'success');
      }
    } catch {
      notify('Не удалось отправить отчёт. Попробуйте ещё раз.', 'error');
    }
  };

  const handlePrintReport = () => {
    if (monthRecords.length === 0) {
      notify('За выбранный месяц пока нет данных для печати.', 'info');
      return;
    }
    window.setTimeout(() => {
      if (window.AndroidApp?.printPage) window.AndroidApp.printPage();
      else window.print();
    }, 120);
  };

  if (!group) {
    return (
      <div className="screen">
        <PageHeader title="Отчёты" />
        <EmptyState
          icon="users"
          title="Нет группы"
          text="Создайте группу и добавьте студентов, чтобы строить отчёты."
          action={
            <button type="button" className="btn btn-primary" onClick={onGroups}>
              Перейти к группам
            </button>
          }
        />
      </div>
    );
  }

  return (
    <div className="screen reports-screen">
      <PageHeader
        title="Отчёты"
        subtitle="Ведомость за месяц"
        actions={
          <button type="button" className="icon-button" onClick={onGroups} aria-label="Сменить группу">
            <Icon name="users" />
          </button>
        }
      />

      <section className="card report-filters no-print">
        <div className="report-filter-grid">
          <div className="field">
            <span>Группа</span>
            <div className="report-group-picker" ref={groupPickerRef}>
              <button
                type="button"
                className="report-group-trigger"
                onClick={() => setGroupMenuOpen((open) => !open)}
                aria-haspopup="listbox"
                aria-expanded={groupMenuOpen}
                aria-controls="report-group-menu"
                aria-label={`Группа: ${group.name}. ${groupMenuOpen ? 'Свернуть список' : 'Развернуть список'}`}
              >
                <span className="report-group-trigger-name">{group.name}</span>
                <Icon name="chevron-down" size={18} />
              </button>
              {groupMenuOpen && (
                <div
                  className="report-group-menu"
                  id="report-group-menu"
                  role="listbox"
                  aria-label="Выберите группу"
                >
                  {data.groups.map((candidate) => {
                    const isSelected = candidate.id === group.id;
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        className={`report-group-option${isSelected ? ' is-selected' : ''}`}
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          setGroupId(candidate.id);
                          setGroupMenuOpen(false);
                        }}
                      >
                        <span>{candidate.name}</span>
                        {isSelected && <Icon name="check" size={16} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          <label className="field">
            <span>Месяц</span>
            <input
              type="month"
              className="input"
              value={month}
              onChange={(event) => setMonth(event.target.value || todayISO().slice(0, 7))}
            />
          </label>
        </div>
      </section>

      <div className="print-only report-print-head">
        <h1>Ведомость посещаемости студентов</h1>
        <p>
          {group.name} · {monthLabel(month)} · сформировано {formatDate(todayISO())}
        </p>
      </div>

      <div className="print-only report-print-summary">
        <span>
          Посещаемость: <strong>{totals.percent}</strong>
        </span>
        <span>
          Пропусков: <strong>{totals.absent}</strong>
        </span>
        <span>
          Занятий отмечено: <strong>{columns.length}</strong>
        </span>
        <span>
          Пропущено часов: <strong>{totals.hours.total} ч</strong> (неуваж.{' '}
          {totals.hours.unexcused} · уваж. {totals.hours.excused})
        </span>
      </div>

      {monthRecords.length === 0 ? (
        <EmptyState
          icon="chart"
          title="За этот месяц нет отметок"
          text="Выберите другой месяц или отметьте посещаемость на главном экране."
          action={
            <button type="button" className="btn btn-primary" onClick={onMark}>
              Перейти к отметке
            </button>
          }
        />
      ) : (
        <>
          <section className="report-stats no-print">
            <div className="report-stat">
              <span>Посещаемость</span>
              <strong>{totals.percent}</strong>
            </div>
            <button
              type="button"
              className="report-stat report-stat-action"
              onClick={() => setAbsencesOpen(true)}
              aria-label={`Открыть список пропусков: ${totals.absent}`}
            >
              <span>Пропусков</span>
              <strong>{totals.absent}</strong>
              <span className="report-stat-arrow" aria-hidden="true">
                <Icon name="chevron-right" size={15} />
              </span>
            </button>
            <div className="report-stat">
              <span>Занятий отмечено</span>
              <strong>{columns.length}</strong>
            </div>
          </section>

          <div className="report-caption">
            <strong>{group.name}</strong>
            <span>
              {monthLabel(month)} · {formatDate(todayISO())}
            </span>
          </div>

          <div className="report-view-bar no-print">
            <span className="report-view-label">Вид отчёта</span>
            <div className="report-view-switch" role="group" aria-label="Вид отчёта">
              {(
                [
                  ['pairs', 'По парам'],
                  ['symbols', 'Символы'],
                  ['hours', 'Часы'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={reportView === value ? 'is-active' : ''}
                  aria-pressed={reportView === value}
                  onClick={() => setReportView(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="report-table-wrap">
            <table
              className={`report-table${dayView ? ' report-table-compact' : ''}${
                reportView === 'hours' ? ' report-table-hours' : ''
              }`}
            >
              <thead>
                <tr>
                  <th className="report-name-col">№ / Студент</th>
                  {dayView
                    ? days.map((day) => (
                        <th
                          key={day.date}
                          className="report-date-col report-compact-col"
                          title={`${day.pairs.length} п. · ${day.hours} ч`}
                        >
                          <span>{formatDateShort(day.date)}</span>
                          <small>{weekdayShort(day.date)}</small>
                          <em>{reportView === 'hours' ? `${day.hours} ч` : `${day.pairs.length} п.`}</em>
                        </th>
                      ))
                    : columns.map((column) => (
                        <th key={column.key} className="report-date-col">
                          <span>{formatDateShort(column.date)}</span>
                          <small>{weekdayShort(column.date)}</small>
                          <em>{slotShortName(column.pairNumber)}</em>
                        </th>
                      ))}
                  <th className="report-total-col" title="Всего отмечено">Всего</th>
                  <th className="report-total-col">Есть</th>
                  <th className="report-total-col">Нет</th>
                  <th className="report-total-col">Болеет</th>
                  <th className="report-total-col">Уваж.</th>
                  <th className="report-total-col">Опоздал</th>
                  <th className="report-total-col">%</th>
                  <th
                    className="report-total-col report-hours-col"
                    title="Пропущено часов без уважительной причины («Не было»)"
                  >
                    Неуваж., ч
                  </th>
                  <th
                    className="report-total-col report-hours-col"
                    title="Пропущено часов по болезни и уважительной причине"
                  >
                    Уваж., ч
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const isExpanded = expandedStudentId === row.student.id;
                  const detailId = `report-student-detail-${row.student.id}`;
                  return (
                    <Fragment key={row.student.id}>
                      <tr
                        className={`report-row${index % 2 === 1 ? ' is-striped' : ''}${row.student.archived ? ' is-archived' : ''}`}
                      >
                        <th className="report-name-col" scope="row">
                          <span className="report-row-number">
                            {row.student.archived ? (
                              <Icon name="archive" size={14} />
                            ) : (
                              row.number
                            )}
                          </span>
                          <button
                            type="button"
                            className="report-student-button"
                            onClick={() =>
                              setExpandedStudentId(isExpanded ? null : row.student.id)
                            }
                            aria-expanded={isExpanded}
                            aria-controls={isExpanded ? detailId : undefined}
                            title={`${isExpanded ? 'Свернуть' : 'Развернуть'} пропуски: ${row.student.fullName}`}
                            aria-label={`${isExpanded ? 'Свернуть' : 'Развернуть'} посещаемость: ${row.student.fullName}`}
                          >
                            <span>{shortName(row.student.fullName)}</span>
                            <Icon name="chevron-right" size={14} />
                          </button>
                          {row.student.archived && <small>архив</small>}
                          {dayView && (
                            <span className="report-compact-summary">
                              {reportView === 'hours'
                                ? `${row.total} отм. · ${row.hours.total} ч (${row.hours.unexcused} неуваж., ${row.hours.excused} уваж.)`
                                : `${row.total} отм. · ${row.missed} проп.`}
                            </span>
                          )}
                        </th>
                        {dayView
                          ? days.map((day) => {
                              const parts =
                                reportView === 'hours'
                                  ? buildHoursParts(day, recordLookup, row.student.id)
                                  : buildCompactParts(day, recordLookup, row.student.id);
                              const label =
                                reportView === 'hours'
                                  ? hoursDayLabel(day, recordLookup, row.student.id)
                                  : compactDayLabel(day, parts);
                              return (
                                <td key={day.date} className="report-compact-cell">
                                  <span
                                    className={`report-compact-sequence${
                                      reportView === 'hours' ? ' report-hours-sequence' : ''
                                    }`}
                                    title={label}
                                    aria-label={label}
                                    role="img"
                                  >
                                    {parts.map((part, partIndex) =>
                                      reportView === 'hours' ? (
                                        <span
                                          key={`${day.date}-${partIndex}`}
                                          className={`report-hours-token${
                                            part.status
                                              ? ` cell-${part.status}`
                                              : ' is-empty'
                                          }`}
                                          title={
                                            part.status === 'excused'
                                              ? 'Уважительная причина / болезнь (часы)'
                                              : part.status === 'absent'
                                                ? 'Без уважительной причины (часы)'
                                                : part.status === 'present'
                                                  ? 'Был'
                                                  : 'Нет отметки'
                                          }
                                        >
                                          {part.symbol}
                                        </span>
                                      ) : (
                                        <span
                                          key={`${day.date}-${partIndex}`}
                                          className={`report-compact-char${
                                            part.status
                                              ? ` status-${part.status}`
                                              : ' is-empty'
                                          }`}
                                        >
                                          {part.symbol}
                                        </span>
                                      ),
                                    )}
                                  </span>
                                </td>
                              );
                            })
                          : columns.map((column) => {
                              const record = recordLookup.get(
                                `${row.student.id}|${column.date}|${column.pairNumber}`,
                              );
                              return (
                                <td key={column.key}>
                                  {record ? (
                                    <button
                                      type="button"
                                      className={`report-cell cell-${record.status}${record.comment || record.status === 'late' ? ' has-note' : ''}`}
                                      onClick={() => setEditing({ student: row.student, record })}
                                      title={`${STATUS_META[record.status].label}${record.comment ? `: ${record.comment}` : ''}`}
                                      aria-label={`${row.student.fullName}, ${formatDate(column.date)}, ${slotName(column.pairNumber)}: ${STATUS_META[record.status].label}`}
                                    >
                                      {STATUS_META[record.status].symbol}
                                    </button>
                                  ) : (
                                    <span className="report-cell cell-none">—</span>
                                  )}
                                </td>
                              );
                            })}
                        <td className="report-total-col">{row.total}</td>
                        <td className="report-total-col">{row.counts.present}</td>
                        <td className="report-total-col">{row.counts.absent}</td>
                        <td className="report-total-col">{row.counts.sick}</td>
                        <td className="report-total-col">{row.counts.excused}</td>
                        <td className="report-total-col">{row.counts.late}</td>
                        <td className="report-total-col report-percent">{row.percent}</td>
                        <td
                          className={`report-total-col report-hours-col${
                            row.hours.unexcused > 0
                              ? ' cell-absent is-unexcused'
                              : ' is-zero'
                          }`}
                        >
                          {row.hours.unexcused}
                        </td>
                        <td
                          className={`report-total-col report-hours-col${
                            row.hours.excused > 0
                              ? ' cell-excused is-excused'
                              : ' is-zero'
                          }`}
                        >
                          {row.hours.excused}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="report-detail-row">
                          <td colSpan={(dayView ? days.length : columns.length) + 10}>
                            <div className="report-detail-sticky" id={detailId}>
                              <ReportStudentDetail
                                student={row.student}
                                records={recordsByStudent.get(row.student.id) ?? []}
                                month={month}
                                onOpenAll={() => setDetailStudentId(row.student.id)}
                              />
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="report-under-actions no-print">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleShareHtml}
            >
              <Icon name="share" />
              Красивый отчёт
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleExport}
            >
              <Icon name="download" />
              CSV для Excel
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handlePrintReport}
            >
              <Icon name="print" />
              Печать / PDF
            </button>
          </div>

          {reportView === 'hours' ? (
            <div className="report-legend report-hours-legend">
              <span>
                <b className="cell-present">+</b> был
              </span>
              <span>
                <b className="cell-absent is-plain">2</b> неуваж. пропуск (часы)
              </span>
              <span>
                <b className="cell-excused is-circle">2</b> уваж. причина / болезнь (часы)
              </span>
              <span>
                <b>—</b> нет отметки
              </span>
              <span className="muted">Пара = 2 ч · классный час = 1 ч</span>
            </div>
          ) : reportView === 'symbols' ? (
            <div className="report-legend report-compact-legend">
              <span>
                <b>+</b> был
              </span>
              <span>
                <b>-</b> не был
              </span>
              <span>
                <b>Б</b> болел
              </span>
              <span>
                <b>У</b> уваж.
              </span>
              <span>
                <b>О</b> опоздал
              </span>
              <span>
                <b>—</b> нет отметки
              </span>
            </div>
          ) : (
            <div className="report-legend">
              {STATUS_ORDER.map((status) => (
                <span key={status}>
                  <StatusChip status={status} />
                  <b>{STATUS_META[status].symbol}</b>
                </span>
              ))}
              <span className="muted">— нет отметки</span>
              <span className="muted">
                % = (Есть + Опоздал) / Всего отмечено × 100
              </span>
            </div>
          )}

          <div className="report-hours-total no-print">
            <span>Пропущено часов за месяц</span>
            <strong>{totals.hours.total} ч</strong>
            <span className="report-hours-pill cell-absent is-unexcused">
              неуваж. {totals.hours.unexcused} ч
            </span>
            <span className="report-hours-pill cell-excused is-excused">
              уваж. {totals.hours.excused} ч
            </span>
            <span className="report-hours-note">
              пара = 2 ч · классный час = 1 ч
            </span>
          </div>

          <p className="field-hint no-print">
            {reportView === 'hours'
              ? 'В виде «Часы»: пара = 2 ч, классный час = 1 ч. Число без кружка — пропуск без уважительной причины, число в кружке — болезнь или уважительная причина; «+» — был. Справа — итоги часов за месяц: неуваж. и уваж.'
              : reportView === 'symbols'
                ? 'Один символ — одна пара. Если все пары дня совпадают, остаётся один символ: + был, - не был, Б болел, У уважительная причина, О опоздал. Справа — часы пропусков (неуваж. и уваж.). «Красивый отчёт», CSV и «Печать / PDF» — под таблицей.'
                : 'Нажмите на ФИО, чтобы развернуть итоги и пропуски студента; «Все отметки» в раскрытой строке — полный список; на «Пропусков» — пропуски всей группы. Справа — часы пропусков (неуваж. и уваж.). «Красивый отчёт», CSV и «Печать / PDF» — сразу под таблицей.'}{' '}
            {shareHint}
          </p>
        </>
      )}

      {detailRow && (
        <StudentAttendanceModal
          student={detailRow.student}
          records={recordsByStudent.get(detailRow.student.id) ?? []}
          month={month}
          onClose={() => setDetailStudentId(null)}
        />
      )}

      {absencesOpen && (
        <GroupAbsencesModal
          entries={absenceEntries}
          groupName={group.name}
          month={month}
          onClose={() => setAbsencesOpen(false)}
          onSelectStudent={(studentId) => {
            setAbsencesOpen(false);
            setDetailStudentId(studentId);
          }}
          onExportCsv={handleExportAbsencesCsv}
        />
      )}

      {editing && (
        <AttendanceEditModal
          open={Boolean(editing)}
          onClose={() => setEditing(null)}
          studentId={editing.student.id}
          studentName={editing.student.fullName}
          groupId={group.id}
          date={editing.record.date}
          pairNumber={editing.record.pairNumber}
          record={editing.record}
        />
      )}
    </div>
  );
}
