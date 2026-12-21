import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useOptions } from '@/api/options';
import {
  ATTENDANCE_STATUSES,
  deleteMark,
  fetchJournal,
  formatSum,
  isMemberOn,
  monthDays,
  saveDay,
  updateMark,
  type AttendanceStatus,
  type JournalMark,
  type JournalStudent,
} from '@/api/preschool';
import { usePermission } from '@/hooks/usePermission';
import { currentPeriod, periodLabel, shiftPeriod } from '@/utils/paymentPeriod';
import { dateToIso, formatDate } from '@/utils/date';
import { freezePeriodsOf, isFrozenOn } from '@/utils/studentFreeze';
import { GridAvatar, GridDot } from '@/components/AttendanceGrid';
import MonthPicker from '@/components/MonthPicker';
import '@/styles/preschool.css';

/*
 * Maktabga tayyorlov guruhlarining davomat jurnali. User'da ko'rinishi XODIM DAVOMATI (`pages/attendance`) kabi: to'q ko'k panel
 * (oy almashtirish, filtrlar, belgilar izohi) + oq jadval kartasi. Admin'dagi nusxa eski ko'rinishda (Admin xodim davomati boshqa dizaynda).
 * Filtrlar: o'quv yili → filial → guruh → oy. Jadval: o'quvchi × oy kunlari va shu oy uchun to'lov holati
 * (to'langan / qisman / to'lanmagan). Davomat balansdan pul yechmaydi. Jadval ko'rinishi o'quvchi (kurs) davomati
 * bilan bir xil (`components/AttendanceGrid`, `styles/attendanceGrid.css`): FISH, kulrang doira kataklar, o'ngda to'lov.
 *
 * Belgilash — katakni bosib (bitta o'quvchi, bitta kun). «Tahrirlash» ruxsati bor xodim o'tgan sanalarga ham belgi qo'yadi
 * va mavjud belgini o'zgartiradi; faqat «qo'shish» ruxsati bo'lsa — faqat bugun. Butun guruhni bir oynada belgilaydigan
 * «Kunlik belgilash» tugmasi 1.8 da olib tashlandi.
 *
 * Guruhdagi holat (1.9, guruhdagi holat): `membership_status` = «frozen» bo'lgan bola — `status_date` dan boshlab
 * kataklar yopiq (qor belgisi, O'quvchi davomatidagi kabi; backend ham 422 qaytaradi), holat ustunida
 * «Muzlatilgan · dd.mm». Xato xabarlari (422) umumiy toastda chiqadi (`api.ts`).
 */

const STATUS_ICON: Record<AttendanceStatus, string> = {
  present: 'fa-check',
  absent: 'fa-xmark',
  late: 'fa-clock',
  reason: 'fa-notes-medical',
};

const StatusDot = ({ status }: { status: AttendanceStatus }) => (
  <span className={`pj-dot pj-dot--${status}`} aria-hidden="true">
    <i className={`fa-solid ${STATUS_ICON[status]}`} />
  </span>
);

/**
 * O'quvchi holati ustuni — O'quvchi davomatidagi bilan bir xil belgilar (`.ag-badge`). Backend holat bersa — o'sha;
 * bo'lmasa guruhdan chiqqan (`left_at` bugun yoki undan oldin) → «Guruhdan chiqqan», aks holda «Aktiv».
 */
const STATUS_META: Record<string, { key: string; cls: string }> = {
  active: { key: 'studentsAttendance.st_active', cls: 'aktiv' },
  aktiv: { key: 'studentsAttendance.st_active', cls: 'aktiv' },
  frozen: { key: 'studentsAttendance.st_frozen', cls: 'frozen' },
  dropped: { key: 'studentsAttendance.st_dropped', cls: 'dropped' },
  noaktiv: { key: 'studentsAttendance.st_dropped', cls: 'dropped' },
  graduated: { key: 'studentsAttendance.st_graduated', cls: 'graduated' },
};
// Avval bolaning shu guruhdagi holati (`membership_status`), bo'lmasa — `status` (1.9, guruhdagi holat).
const statusMetaOf = (student: JournalStudent, today: string) => {
  const known = STATUS_META[String(student.membership_status || student.status || '').trim().toLowerCase()];
  if (known) return known;
  const left = student.left_at?.slice(0, 10);
  if (left && left <= today) return { key: 'preschool.attendance.leftGroup', cls: 'left' };
  return STATUS_META.active;
};

interface MarkTarget {
  student: JournalStudent;
  date: string;
  mark: JournalMark | null;
}

export default function PreschoolJournal() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const canCreate = usePermission('preschool_attendances.create');
  const canEdit = usePermission('preschool_attendances.edit');
  const canDelete = usePermission('preschool_attendances.delete');
  const canSeePrices = usePermission('preschool_prices.view');
  // Faqat «qo'shish» ruxsati: faqat BUGUN va BIR MARTA (backend ham shunday majburlaydi). O'tgan sanalar va
  // saqlangan belgilarni o'zgartirish — faqat «tahrirlash» ruxsati bilan.
  const dailyOnly = canCreate && !canEdit;

  const today = dateToIso(new Date());

  const [yearId, setYearId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [period, setPeriod] = useState(currentPeriod);
  const [markTarget, setMarkTarget] = useState<MarkTarget | null>(null);

  const { data: years } = useOptions('academic_years');
  const { data: activeYears } = useOptions('academic_years', { status: 'active' });
  const { data: branches } = useOptions('branches', { type: 'preschool' });

  // Tanlanmagan bo'lsa — faol o'quv yili.
  const effectiveYearId = yearId || (activeYears?.[0] ? String(activeYears[0].id) : '');

  const { data: groups } = useOptions(
    'groups',
    { academic_year_id: effectiveYearId, branch_id: branchId },
    { enabled: !!effectiveYearId },
  );

  // Ro'yxatda yo'q (filtr almashgan) guruh tanlovi bekor bo'ladi; yagona guruh o'zi tanlanadi.
  const effectiveGroupId = (groups ?? []).some((g) => String(g.id) === groupId)
    ? groupId
    : groups?.length === 1
      ? String(groups[0].id)
      : '';

  const [yearNum, monthNum] = period.split('-').map(Number);

  const journalQuery = useQuery({
    queryKey: ['preschool-journal', effectiveGroupId, yearNum, monthNum],
    queryFn: () => fetchJournal(Number(effectiveGroupId), yearNum, monthNum),
    enabled: !!effectiveGroupId && !!yearNum && !!monthNum,
  });
  const journal = journalQuery.data;

  const days = monthDays(yearNum, monthNum, today);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['preschool-journal'] });

  const saveMark = useMutation({
    mutationFn: async (v: { target: MarkTarget; status: AttendanceStatus; comment: string }) => {
      const comment = v.comment.trim() || null;
      if (v.target.mark) return updateMark(v.target.mark.id, { status: v.status, comment });
      return saveDay(Number(effectiveGroupId), v.target.date, [
        { student_id: v.target.student.id, status: v.status, comment },
      ]);
    },
    onSuccess: () => {
      refresh();
      setMarkTarget(null);
    },
  });

  const removeMark = useMutation({
    mutationFn: (id: number) => deleteMark(id),
    onSuccess: () => {
      refresh();
      setMarkTarget(null);
    },
  });

  const weekdayLabel = (weekday: number) => t(`preschool.attendance.weekdays.${weekday}`);
  const money = (v: string | number | null | undefined) => formatSum(v);

  // Bo'sh katak: «qo'shish» kerak (faqat «qo'shish» bo'lsa — faqat bugun). Belgili katak: «tahrirlash» yoki «o'chirish».
  const canMark = (mark: JournalMark | null, date: string) =>
    mark ? canEdit || canDelete : canCreate && (!dailyOnly || date === today);

  // Katak nega bloklangani (faqat «qo'shish» ruxsati borlar uchun) — sichqoncha ustida ko'rinadi.
  const lockedHint = (mark: JournalMark | null, date: string) => {
    if (!dailyOnly) return '';
    if (mark) return t('preschool.attendance.limited.savedCell');
    return date !== today ? t('preschool.attendance.limited.pastCell') : '';
  };

  // Sahifa ildizi — boshqa sahifalar kabi tepada 50px (`.pp-page`), planshet/telefonda kamroq (`.list-page`).
  return (
    <div className="pp-page list-page">
      <div className="pj-board">
        {/* To'q ko'k panel — xodim davomatidagi kabi: oy almashtirish, filtrlar, belgilar izohi */}
        <div className="pj-top">
          <div className="pj-top-left">
            <button
              type="button"
              className="pj-nav-btn"
              aria-label={t('preschool.attendance.prevMonth')}
              onClick={() => setPeriod((p) => shiftPeriod(p, -1))}
            >
              <i className="fa-solid fa-chevron-left" />
            </button>
            {/* Oy tanlash oynasi — Xodim davomatidagi bilan bir xil (brauzerning oy oynasi emas). */}
            <MonthPicker
              year={Number(period.slice(0, 4))}
              month={Number(period.slice(5, 7))}
              onChange={(y, m) => setPeriod(`${y}-${String(m).padStart(2, '0')}`)}
              label={periodLabel(period, t)}
              buttonClassName="pj-month-label"
              ariaLabel={t('preschool.attendance.month')}
            />
            <button
              type="button"
              className="pj-nav-btn"
              aria-label={t('preschool.attendance.nextMonth')}
              onClick={() => setPeriod((p) => shiftPeriod(p, 1))}
            >
              <i className="fa-solid fa-chevron-right" />
            </button>

            <div className="pj-filter">
              <label className="pj-sr">{t('preschool.attendance.year')}</label>
              <select
                value={effectiveYearId}
                title={t('preschool.attendance.year')}
                onChange={(e) => {
                  setYearId(e.target.value);
                  setGroupId('');
                }}
              >
                {(years ?? []).map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="pj-filter">
              <label className="pj-sr">{t('preschool.attendance.branch')}</label>
              <select
                value={branchId}
                title={t('preschool.attendance.branch')}
                onChange={(e) => {
                  setBranchId(e.target.value);
                  setGroupId('');
                }}
              >
                <option value="">{t('preschool.attendance.allBranches')}</option>
                {(branches ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="pj-filter">
              <label className="pj-sr">{t('preschool.attendance.group')}</label>
              <select
                value={effectiveGroupId}
                title={t('preschool.attendance.group')}
                onChange={(e) => setGroupId(e.target.value)}
              >
                <option value="">{t('preschool.attendance.selectGroup')}</option>
                {(groups ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="pj-top-right">
            <div className="pj-legend">
              {ATTENDANCE_STATUSES.map((s) => (
                <div key={s} className="pj-legend-item">
                  <span className={`pj-legend-box pj-legend-box--${s}`} />
                  <h4>{t(`preschool.attendance.status.${s}`)}</h4>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="pj-content">
          {!effectiveGroupId ? (
            <div className="pj-empty">
              {groups && groups.length === 0 && effectiveYearId
                ? t('preschool.attendance.noGroups')
                : t('preschool.attendance.pickGroup')}
            </div>
          ) : journalQuery.isLoading ? (
            <div className="pj-empty">{t('preschool.attendance.loading')}</div>
          ) : !journal ? (
            <div className="pj-empty">{t('preschool.attendance.loadError')}</div>
          ) : (
            <>
              <div className="pj-info">
                <span>
                  <strong>{journal.group.name}</strong>
                  {journal.group.academic_year && ` · ${journal.group.academic_year.name}`}
                </span>
                <span>
                  {journal.group.price ? (
                    <>
                      {t('preschool.attendance.price')}:{' '}
                      <strong>
                        {money(journal.group.price.monthly_price)} {t('preschool.attendance.currency')}
                      </strong>
                    </>
                  ) : (
                    <>
                      {t('preschool.attendance.priceMissing')}
                      {canSeePrices && (
                        <>
                          {' · '}
                          <Link to="/preschool-prices">{t('preschool.attendance.priceAdd')}</Link>
                        </>
                      )}
                    </>
                  )}
                </span>
              </div>

              {journal.students.length === 0 ? (
                <div className="pj-empty">{t('preschool.attendance.noStudents')}</div>
              ) : (
                <div className="ag-wrap">
                  <table className="ag-table">
                    <thead>
                      <tr>
                        <th className="ag-name">{t('preschool.attendance.fullName')}</th>
                        <th className="ag-status">{t('studentsAttendance.statusCol')}</th>
                        {days.map((d) => (
                          <th
                            key={d.date}
                            className={`ag-day${d.weekday === 0 || d.weekday === 6 ? ' is-weekend' : ''}${d.date === today ? ' is-today' : ''}`}
                          >
                            <span className="ag-day__wd">{weekdayLabel(d.weekday)}</span>
                            <span className="ag-day__num">{d.day}</span>
                          </th>
                        ))}
                        <th className="ag-balance">{t('preschool.attendance.payment')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {journal.students.map((student) => {
                        const byDate = new Map(student.attendances.map((a) => [a.date, a]));
                        const pay = student.payment;
                        const payTone = pay.status === 'paid' ? 'ok' : pay.status === 'partial' ? 'warn' : 'debt';
                        const payAmount =
                          pay.expected_amount != null
                            ? t('preschool.attendance.pay.of', {
                                paid: money(pay.paid_amount),
                                expected: money(pay.expected_amount),
                              })
                            : pay.paid_amount > 0
                              ? t('preschool.attendance.pay.paidOnly', { paid: money(pay.paid_amount) })
                              : '';
                        // Shu guruhda muzlatilgan bo'lsa — `status_date` dan boshlab kataklar yopiq (1.9, guruhdagi holat).
                        const freezePeriods = freezePeriodsOf(student as unknown as Record<string, unknown>);
                        const frozenFrom = freezePeriods.find((p) => !p.until)?.from ?? null;
                        return (
                          <tr key={student.id}>
                            <td className={`ag-name${student.left_at ? ' ag-name--left' : ''}`}>
                              <div className="ag-student">
                                <GridAvatar name={student.full_name} />
                                <span className="ag-student__text">
                                  <span className="ag-student__name">{student.full_name}</span>
                                  {student.student_code && (
                                    <span className="ag-student__sub">{student.student_code}</span>
                                  )}
                                </span>
                              </div>
                            </td>
                            <td className="ag-status">
                              {(() => {
                                const meta = statusMetaOf(student, today);
                                // Muzlatilgan — qaysi sanadan: «Muzlatilgan · 15.12» (1.9, guruhdagi holat).
                                const since = meta.cls === 'frozen' ? frozenFrom : null;
                                return (
                                  <span
                                    className={`ag-badge ag-badge--${meta.cls}`}
                                    title={since ? t('studentFreeze.frozenSince', { date: formatDate(since) }) : undefined}
                                  >
                                    {t(meta.key)}
                                    {since && <span className="ag-badge__date">· {formatDate(since).slice(0, 5)}</span>}
                                  </span>
                                );
                              })()}
                            </td>
                            {days.map((d) => {
                              const mark = byDate.get(d.date) ?? null;
                              const member = isMemberOn(student, d.date);
                              // Muzlatilgan kun: belgilash yo'q — bo'sh katakda qor belgisi, oldin qo'yilgan belgi faqat
                              // ko'rinadi (1.9, guruhdagi holat).
                              const frozen = isFrozenOn(freezePeriods, d.date, today);
                              const clickable = !frozen && !d.future && (member || !!mark) && canMark(mark, d.date);
                              const hint = d.future || frozen ? '' : lockedHint(mark, d.date);
                              const cellClass = [d.date === today ? 'is-today' : '', frozen ? 'is-frozen' : '']
                                .filter(Boolean)
                                .join(' ');
                              return (
                                <td key={d.date} className={cellClass || undefined}>
                                  {frozen && !mark ? (
                                    <span
                                      className="ag-frozen"
                                      title={t('studentFreeze.cell')}
                                      aria-label={`${student.full_name} ${d.date} · ${t('studentFreeze.cell')}`}
                                    >
                                      <i className="fa-solid fa-snowflake" aria-hidden="true" />
                                    </span>
                                  ) : (
                                    <GridDot
                                      status={mark?.status}
                                      disabled={!clickable}
                                      locked={!!hint}
                                      label={`${student.full_name} ${d.date}`}
                                      title={
                                        mark
                                          ? [
                                              t(`preschool.attendance.status.${mark.status}`),
                                              mark.comment,
                                              frozen ? t('studentFreeze.cell') : hint,
                                            ]
                                              .filter(Boolean)
                                              .join(' — ')
                                          : !member
                                            ? t('preschool.attendance.notMember')
                                            : hint
                                      }
                                      onClick={() => setMarkTarget({ student, date: d.date, mark })}
                                    />
                                  )}
                                </td>
                              );
                            })}
                            <td className="ag-balance">
                              <span className="ag-bal__line ag-bal__id">
                                {t('studentsAttendance.id')}: {student.id}
                              </span>
                              <span className={`ag-bal__line ag-bal__sum ag-bal__sum--${payTone}`}>
                                {t(`preschool.attendance.pay.${pay.status}`)}
                              </span>
                              {payAmount && <span className="ag-bal__line ag-bal__muted">{payAmount}</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {markTarget && (
        <MarkModal
          target={markTarget}
          canSave={markTarget.mark ? canEdit : canCreate}
          canDelete={!!markTarget.mark && canDelete}
          busy={saveMark.isPending || removeMark.isPending}
          onSave={(status, comment) => saveMark.mutate({ target: markTarget, status, comment })}
          onDelete={() => markTarget.mark && removeMark.mutate(markTarget.mark.id)}
          onClose={() => setMarkTarget(null)}
        />
      )}
    </div>
  );
}

// ── Bitta belgini o'zgartirish ───────────────────────────────────────────────

interface MarkModalProps {
  target: MarkTarget;
  canSave: boolean;
  canDelete: boolean;
  busy: boolean;
  /** Faqat «qo'shish» ruxsati: saqlangach bu belgini o'zgartirib bo'lmaydi. */
  onSave: (status: AttendanceStatus, comment: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

function MarkModal({ target, canSave, canDelete, busy, onSave, onDelete, onClose }: MarkModalProps) {
  const { t } = useTranslation();
  const [comment, setComment] = useState(target.mark?.comment ?? '');

  return (
    <div className="pp-overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="pp-modal" role="dialog" aria-modal="true">
        <h3 className="pp-title">{t('preschool.attendance.markModal.title')}</h3>
        <p className="pp-sub">
          {target.student.full_name} · {target.date.split('-').reverse().join('.')}
        </p>
        <div className="pj-statuses">
          {ATTENDANCE_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className={`pj-status-btn${target.mark?.status === s ? ' pj-status-btn--on' : ''}`}
              disabled={busy || !canSave}
              onClick={() => onSave(s, comment)}
            >
              <StatusDot status={s} /> {t(`preschool.attendance.status.${s}`)}
            </button>
          ))}
        </div>

        <div className="pp-form" style={{ marginTop: 14 }}>
          <div className="pp-field">
            <label>{t('preschool.attendance.markModal.comment')}</label>
            <input
              type="text"
              maxLength={500}
              value={comment}
              placeholder={t('preschool.attendance.markModal.commentPlaceholder')}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
        </div>

        <div className="pp-actions">
          {canDelete && (
            <button type="button" className="pp-btn pp-btn--danger" disabled={busy} onClick={onDelete}>
              {t('preschool.attendance.markModal.delete')}
            </button>
          )}
          <button type="button" className="pp-btn pp-btn--cancel" disabled={busy} onClick={onClose}>
            {t('preschool.attendance.markModal.close')}
          </button>
        </div>
      </div>
    </div>
  );
}