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
import { currentPeriod } from '@/utils/paymentPeriod';
import { dateToIso, formatDate } from '@/utils/date';
import { freezePeriodsOf, isFrozenOn } from '@/utils/studentFreeze';
import { membershipOf } from '@/api/groupStatus';
import '@/styles/preschool.css';
// «Muzlatilgan» belgisi (`sgs-badge`) uslubi — dev rejimida ham shu sahifada bo'lsin (1.9, guruhdagi holat).
import '@/components/StudentGroupStatus/studentGroupStatus.css';

/*
 * Maktabga tayyorlov guruhlarining davomat jurnali — Admin va User'da bir xil komponent.
 * Filtrlar: o'quv yili → filial → guruh → oy. Jadval: o'quvchi × oy kunlari, oylik hisob (kelgan/kelmagan/…)
 * va shu oy uchun to'lov holati (to'langan / qisman / to'lanmagan). Davomat balansdan pul yechmaydi.
 *
 * Belgilash — katakni bosib (bitta o'quvchi, bitta kun). «Tahrirlash» ruxsati bor xodim (admin) o'tgan sanalarga ham
 * belgi qo'yadi va mavjud belgini o'zgartiradi; faqat «qo'shish» ruxsati bo'lsa — faqat bugun. Butun guruhni bir
 * oynada belgilaydigan «Kunlik belgilash» tugmasi 1.8 da olib tashlandi.
 *
 * Guruhda muzlatilgan bola (`membership_status === 'frozen'`) — `status_date` dan boshlab kataklar bloklanadi (qor
 * belgisi; avval qo'yilgan belgi faqat ko'rinadi), ism ostida «Muzlatilgan · dd.mm». Backend ham muzlatilgan bolaga
 * davomatni 422 bilan rad etadi. Oylik to'lov holati muzlatishga qaramaydi (1.9, guruhdagi holat).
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

  return (
    <>
      <div className="pj-filters">
        <div className="pj-filter">
          <label>{t('preschool.attendance.year')}</label>
          <select
            value={effectiveYearId}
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
          <label>{t('preschool.attendance.branch')}</label>
          <select
            value={branchId}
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
          <label>{t('preschool.attendance.group')}</label>
          <select value={effectiveGroupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">{t('preschool.attendance.selectGroup')}</option>
            {(groups ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </div>

        <div className="pj-filter">
          <label>{t('preschool.attendance.month')}</label>
          <input
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value || currentPeriod())}
          />
        </div>
      </div>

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
            <span className="pj-legend">
              {ATTENDANCE_STATUSES.map((s) => (
                <span key={s}>
                  <StatusDot status={s} /> {t(`preschool.attendance.status.${s}`)}
                </span>
              ))}
            </span>
          </div>

          {journal.students.length === 0 ? (
            <div className="pj-empty">{t('preschool.attendance.noStudents')}</div>
          ) : (
            <div className="pj-wrap">
              <table className="pj-table">
                <thead>
                  <tr>
                    <th className="pj-name">
                      <span className="pj-num pj-num--head">№</span>
                      {t('preschool.attendance.student')}
                    </th>
                    {days.map((d) => (
                      <th
                        key={d.date}
                        className={`pj-day${d.weekday === 0 || d.weekday === 6 ? ' pj-day--weekend' : ''}${d.date === today ? ' pj-day--today' : ''}`}
                      >
                        {d.day}
                        <small>{weekdayLabel(d.weekday)}</small>
                      </th>
                    ))}
                    {ATTENDANCE_STATUSES.map((s) => (
                      <th key={s} className="pj-sum" title={t(`preschool.attendance.status.${s}`)}>
                        <StatusDot status={s} />
                      </th>
                    ))}
                    <th className="pj-pay">{t('preschool.attendance.payment')}</th>
                  </tr>
                </thead>
                <tbody>
                  {journal.students.map((student, index) => {
                    const byDate = new Map(student.attendances.map((a) => [a.date, a]));
                    const pay = student.payment;
                    // Shu guruhda muzlatilganmi (`membership_status` + `status_date`) (1.9, guruhdagi holat).
                    const freezePeriods = freezePeriodsOf(student as unknown as Record<string, unknown>);
                    const membership = membershipOf(student);
                    return (
                      <tr key={student.id}>
                        <td className={`pj-name${student.left_at ? ' pj-name--left' : ''}`}>
                          <div className="pj-student">
                            <span className="pj-num">{index + 1}</span>
                            <span className="pj-student-text">
                              <b>{student.full_name}</b>
                              <small>{student.student_code ?? ''}</small>
                              {membership.status === 'frozen' && (
                                <span className="sgs-badge sgs-badge--frozen" style={{ alignSelf: 'flex-start' }}>
                                  {t('groupStatus.status.frozen')}
                                  {membership.date && (
                                    <span className="sgs-badge__date">&nbsp;· {formatDate(membership.date).slice(0, 5)}</span>
                                  )}
                                </span>
                              )}
                            </span>
                          </div>
                        </td>
                        {days.map((d) => {
                          const mark = byDate.get(d.date) ?? null;
                          const member = isMemberOn(student, d.date);
                          // Muzlatilgan kun — belgilab bo'lmaydi; belgi bo'lsa faqat ko'rinadi (1.9, guruhdagi holat).
                          const frozen = member && isFrozenOn(freezePeriods, d.date, today);
                          const clickable = !frozen && !d.future && (member || !!mark) && canMark(mark, d.date);
                          const hint = d.future ? '' : lockedHint(mark, d.date);
                          return (
                            <td
                              key={d.date}
                              className={d.weekday === 0 || d.weekday === 6 ? 'pj-day--weekend' : ''}
                            >
                              <button
                                type="button"
                                className={`pj-cell${mark ? ` pj-cell--${mark.status}` : ''}${hint || frozen ? ' pj-cell--locked' : ''}`}
                                disabled={!clickable}
                                title={
                                  frozen
                                    ? [mark ? t(`preschool.attendance.status.${mark.status}`) : '', t('studentFreeze.cell')]
                                        .filter(Boolean)
                                        .join(' — ')
                                    : mark
                                      ? [t(`preschool.attendance.status.${mark.status}`), mark.comment, hint]
                                          .filter(Boolean)
                                          .join(' — ')
                                      : !member
                                        ? t('preschool.attendance.notMember')
                                        : hint
                                }
                                aria-label={`${student.full_name} ${d.date}`}
                                onClick={() => setMarkTarget({ student, date: d.date, mark })}
                              >
                                {mark ? (
                                  <i className={`fa-solid ${STATUS_ICON[mark.status]}`} />
                                ) : frozen ? (
                                  <i className="fa-solid fa-snowflake" aria-hidden="true" />
                                ) : (
                                  ''
                                )}
                              </button>
                            </td>
                          );
                        })}
                        {ATTENDANCE_STATUSES.map((s) => (
                          <td key={s} className="pj-sum">
                            {student.summary[s]}
                          </td>
                        ))}
                        <td className="pj-pay">
                          <span className={`pj-badge pj-badge--${pay.status}`}>
                            {t(`preschool.attendance.pay.${pay.status}`)}
                          </span>
                          <small>
                            {pay.expected_amount != null
                              ? t('preschool.attendance.pay.of', {
                                  paid: money(pay.paid_amount),
                                  expected: money(pay.expected_amount),
                                })
                              : pay.paid_amount > 0
                                ? t('preschool.attendance.pay.paidOnly', { paid: money(pay.paid_amount) })
                                : ''}
                          </small>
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
    </>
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
