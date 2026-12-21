import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import FormModal from '@/components/FormModal';
import DateInput from '@/components/DateInput';
import LoadErrorState from '@/components/LoadErrorState';
import { usePermission } from '@/hooks/usePermission';
import { notifyError, notifySuccess, notifyWarning } from '@/utils/notify';
import { formatDate, formatDateTime, toTashkentDate } from '@/utils/date';
import { getApiErrorMessage, getFieldError } from '@/utils/apiError';
import {
  changeGroupStatus,
  fetchGroupStatus,
  groupStatusKey,
  isPlainMove,
  membershipTone,
  normalizeMembershipStatus,
  type GroupMembership,
  type GroupStatusOverview,
  type GroupStatusPayload,
  type MembershipStatus,
  type SettableStatus,
} from '@/api/groupStatus';
import './studentGroupStatus.css';

/*
 * O'quvchining guruhlardagi holati — oyna (ikkala ilovada BIR XIL fayl). Backend 2026-12-15 dan holatni har guruh
 * uchun alohida saqlaydi (`api/groupStatus.ts`):
 *  - hozirgi guruhlar: holat belgisi («Muzlatilgan · 15.12.2026»), `students.edit` bo'lsa — Muzlatish / Darsga
 *    qaytarish / Tashlab ketdi / Bitirdi;
 *  - avvalgi guruhlar: tashlab ketgan / bitirganini «Qayta tiklash» (xato bilan chiqarilganini tuzatish);
 *  - holat tarixi: sana, guruh, qaysi holatdan qaysiga, sabab, kim.
 * Amal tanlansa oyna ichida forma ochiladi: sana (standart bugun, kelajak sana yo'q) va sabab (ixtiyoriy).
 * «Tashlab ketdi» / «Bitirdi» — qizil tugma va ogohlantirish: o'quvchi guruhdan chiqadi, shartnoma bekor qilinadi /
 * yakunlanadi. Javobdagi `warnings` va o'zgargan shartnomalar xabar bo'lib chiqadi.
 */

type ActionKind = 'freeze' | 'unfreeze' | 'drop' | 'graduate' | 'restore';

const ACTION_STATUS: Record<ActionKind, SettableStatus> = {
  freeze: 'frozen',
  unfreeze: 'active',
  drop: 'dropped',
  graduate: 'graduated',
  restore: 'active',
};

const ACTION_ICON: Record<ActionKind, string> = {
  freeze: 'fa-snowflake',
  unfreeze: 'fa-play',
  drop: 'fa-user-xmark',
  graduate: 'fa-graduation-cap',
  restore: 'fa-rotate-left',
};

const DANGER: ReadonlySet<ActionKind> = new Set(['drop', 'graduate']);

/** Shu guruh qatorida qaysi amallar bor. */
const actionsFor = (m: GroupMembership): ActionKind[] => {
  if (m.is_current) {
    if (m.status === 'frozen') return ['unfreeze', 'drop', 'graduate'];
    if (m.status === 'active') return ['freeze', 'drop', 'graduate'];
    return [];
  }
  return m.status === 'dropped' || m.status === 'graduated' ? ['restore'] : [];
};

/** Tashqaridan berilgan holat (masalan shartnoma sahifasidagi «Muzlatish») → shu guruh uchun amal. */
const actionFromStatus = (m: GroupMembership, status: SettableStatus): ActionKind | null => {
  const kind: ActionKind =
    status === 'frozen' ? 'freeze' : status === 'dropped' ? 'drop' : status === 'graduated' ? 'graduate' : m.is_current ? 'unfreeze' : 'restore';
  return actionsFor(m).includes(kind) ? kind : null;
};

/** Sana shundan oldin bo'lishi mumkin emas (backend ham tekshiradi). */
const minDateOf = (m: GroupMembership, kind: ActionKind) =>
  (kind === 'restore' ? (m.left_at ?? m.status_date) : (m.status_date ?? m.joined_at)) ?? undefined;

interface ActionState {
  membership: GroupMembership;
  kind: ActionKind;
}

interface FieldErrors {
  date?: string;
  reason?: string;
  general?: string;
}

export interface StudentGroupStatusModalProps {
  studentId: number;
  studentName: string;
  onClose: () => void;
  /**
   * Oyna ochilishi bilan shu guruh uchun shu amal formasi (shartnoma sahifasidagi «Muzlatish» / «Tashlab ketgan»
   * tugmalari). Saqlangach oyna yopiladi. Guruh topilmasa yoki amal mumkin bo'lmasa — umumiy ko'rinish.
   */
  initialAction?: { groupId: number; status: SettableStatus } | null;
}

const statusOf = (value: unknown): MembershipStatus | '' => normalizeMembershipStatus(value);

export default function StudentGroupStatusModal({
  studentId,
  studentName,
  onClose,
  initialAction,
}: StudentGroupStatusModalProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canEdit = usePermission('students.edit');
  const today = useMemo(() => toTashkentDate(new Date()), []);

  const { data, isPending, isError, error, isFetching, refetch } = useQuery({
    queryKey: groupStatusKey(studentId),
    queryFn: () => fetchGroupStatus(studentId),
    retry: false,
  });
  const forbidden = (error as { response?: { status?: number } } | null)?.response?.status === 403;

  const [picked, setPicked] = useState<ActionState | null>(null);
  const [initialUsed, setInitialUsed] = useState(false);
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  // Tashqaridan so'ralgan amal — ma'lumot kelgach, foydalanuvchi o'zi boshqa amal tanlamaguncha.
  const initialState = useMemo<ActionState | null>(() => {
    if (!initialAction || initialUsed || !data) return null;
    const rows = data.memberships.filter((m) => m.group_id === initialAction.groupId);
    const membership = rows.find((m) => m.is_current) ?? rows[0];
    if (!membership) return null;
    const kind = actionFromStatus(membership, initialAction.status);
    return kind && canEdit ? { membership, kind } : null;
  }, [initialAction, initialUsed, data, canEdit]);
  const action = picked ?? initialState;
  const fromOutside = !!initialState && !picked;

  // Ma'lum holat — interfeys tilidagi tarjima (backend `status_label` faqat o'zbekcha); noma'lum holat — backend matni.
  // Oddiy o'tkazish («O'tdi») sana bilan ko'chirishdan («Ko'chirilgan») sababiga qarab ajratiladi (`isPlainMove`).
  const labelOf = (status: string | null | undefined, label?: string | null, reason?: string | null) => {
    if (isPlainMove(status, reason)) return t('groupStatus.status.moved');
    const s = statusOf(status);
    if (s) return t(`groupStatus.status.${s}`);
    return label || '—';
  };

  const badge = (status: MembershipStatus | '', label: string | null, since: string | null, why?: string | null) => (
    <span className={`sgs-badge sgs-badge--${membershipTone(status)}`}>
      {labelOf(status, label, why)}
      {since && <span className="sgs-badge__date"> · {formatDate(since)}</span>}
    </span>
  );

  const openAction = (membership: GroupMembership, kind: ActionKind) => {
    setPicked({ membership, kind });
    setDate(today);
    setReason('');
    setErrors({});
  };

  const backToOverview = () => {
    setPicked(null);
    setInitialUsed(true);
    setErrors({});
  };

  const contractStatusLabel = (value: string | null) =>
    value ? t(`groupStatus.contractStatus.${value}`, { defaultValue: value }) : '—';

  const saveMutation = useMutation({
    mutationFn: (payload: GroupStatusPayload) => changeGroupStatus(studentId, payload),
    onSuccess: (res) => {
      queryClient.setQueryData<GroupStatusOverview>(groupStatusKey(studentId), (prev) => {
        if (!prev) return prev;
        const changed = res.membership;
        const memberships = changed
          ? prev.memberships.some((m) => m.id === changed.id)
            ? prev.memberships.map((m) => (m.id === changed.id ? changed : m))
            : [...prev.memberships, changed]
          : prev.memberships;
        const history = res.log ? [res.log, ...prev.history.filter((h) => h.id !== res.log?.id)] : prev.history;
        return { student: res.student ?? prev.student, memberships, history };
      });
      void queryClient.invalidateQueries({ queryKey: groupStatusKey(studentId) });
      notifySuccess(res.message ?? t('groupStatus.saved'));
      res.contracts.forEach((c) =>
        notifyWarning(
          t('groupStatus.contractChanged', {
            number: c.contract_number ?? c.contract_id ?? '',
            from: contractStatusLabel(c.from),
            to: contractStatusLabel(c.to),
          }),
          t('groupStatus.contractTitle'),
        ),
      );
      res.warnings.forEach((w) => notifyWarning(w, t('groupStatus.warningTitle')));
      if (fromOutside) onClose();
      else backToOverview();
    },
    onError: (err) => {
      const next: FieldErrors = {
        date: getFieldError(err, 'date'),
        reason: getFieldError(err, 'reason'),
        general: getFieldError(err, 'status') ?? getFieldError(err, 'group_id'),
      };
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (!next.date && !next.reason && !next.general && status === 403) next.general = t('groupStatus.forbidden');
      if (next.date || next.reason || next.general) setErrors(next);
      else notifyError(getApiErrorMessage(err, t('groupStatus.saveFailed')));
    },
  });

  const submit = () => {
    if (!action) return;
    if (date && date > today) {
      setErrors({ date: t('groupStatus.futureDate') });
      return;
    }
    const payload: GroupStatusPayload = { group_id: action.membership.group_id, status: ACTION_STATUS[action.kind] };
    if (date) payload.date = date;
    if (reason.trim()) payload.reason = reason.trim();
    setErrors({});
    saveMutation.mutate(payload);
  };

  const busy = saveMutation.isPending;
  const overall = data?.student?.status ? statusOf(data.student.status) : '';

  const subtitle = (
    <span className="sgs-subtitle">
      {studentName}
      {overall && (
        <span className="sgs-subtitle__overall">
          {t('groupStatus.overall')}: {badge(overall, null, null)}
        </span>
      )}
    </span>
  );

  // ── Amal formasi ───────────────────────────────────────────────────────────
  if (action) {
    const { membership, kind } = action;
    const danger = DANGER.has(kind);
    const min = minDateOf(membership, kind);
    return (
      <FormModal
        open
        title={t(`groupStatus.actionTitle.${kind}`)}
        subtitle={subtitle}
        size="sm"
        busy={busy}
        onClose={onClose}
        onSubmit={submit}
        footer={
          <>
            <button
              className="fm-btn fm-btn--ghost"
              type="button"
              onClick={fromOutside ? onClose : backToOverview}
              disabled={busy}
            >
              {fromOutside ? t('groupStatus.cancel') : t('groupStatus.back')}
            </button>
            <button className={`fm-btn fm-btn--primary${danger ? ' sgs-submit--danger' : ''}`} type="submit" disabled={busy}>
              {busy ? t('groupStatus.saving') : t(`groupStatus.action.${kind}`)}
            </button>
          </>
        }
      >
        <div className="sgs-action-group">
          <span className="sgs-action-group__name">{membership.group_name}</span>
          {badge(membership.status, membership.status_label, membership.status_date)}
        </div>
        <p className={`sgs-note${danger ? ' sgs-note--danger' : ''}`}>{t(`groupStatus.hint.${kind}`)}</p>
        {errors.general && <p className="fm-error sgs-general-error">{errors.general}</p>}
        <label className="fm-field">
          <span className="fm-label">{t(kind === 'unfreeze' || kind === 'restore' ? 'groupStatus.returnDate' : 'groupStatus.date')}</span>
          <DateInput
            className={`fm-input${errors.date ? ' is-invalid' : ''}`}
            value={date}
            max={today}
            min={min && min <= today ? min : undefined}
            aria-invalid={!!errors.date}
            onChange={(e) => {
              setErrors((prev) => ({ ...prev, date: undefined, general: undefined }));
              setDate(e.target.value);
            }}
          />
          {errors.date ? (
            <span className="fm-error">{errors.date}</span>
          ) : (
            <span className="fm-hint">{t('groupStatus.dateHint')}</span>
          )}
        </label>
        <label className="fm-field">
          <span className="fm-label">
            {t('groupStatus.reason')} <span className="fm-label__note">({t('groupStatus.optional')})</span>
          </span>
          <textarea
            className={`fm-textarea${errors.reason ? ' is-invalid' : ''}`}
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(e) => {
              setErrors((prev) => ({ ...prev, reason: undefined }));
              setReason(e.target.value);
            }}
          />
          {errors.reason && <span className="fm-error">{errors.reason}</span>}
        </label>
      </FormModal>
    );
  }

  // ── Umumiy ko'rinish ───────────────────────────────────────────────────────
  const current = (data?.memberships ?? []).filter((m) => m.is_current);
  const previous = (data?.memberships ?? []).filter((m) => !m.is_current);

  const row = (m: GroupMembership) => {
    const actions = canEdit ? actionsFor(m) : [];
    return (
      <li key={m.id} className="sgs-row">
        <div className="sgs-row__main">
          <span className="sgs-row__name">{m.group_name}</span>
          {badge(m.status, m.status_label, m.status_date, m.status_reason)}
          <span className="sgs-row__meta">
            {m.joined_at && t('groupStatus.joinedOn', { date: formatDate(m.joined_at) })}
            {m.left_at && ` · ${t('groupStatus.leftOn', { date: formatDate(m.left_at) })}`}
          </span>
          {m.status_reason && (
            <span className="sgs-row__reason">
              {t('groupStatus.reason')}: {m.status_reason}
            </span>
          )}
        </div>
        {actions.length > 0 && (
          <div className="sgs-row__actions">
            {actions.map((kind) => (
              <button
                key={kind}
                type="button"
                className={`sgs-act sgs-act--${kind}`}
                onClick={() => openAction(m, kind)}
              >
                <i className={`fa-solid ${ACTION_ICON[kind]}`} aria-hidden="true" /> {t(`groupStatus.action.${kind}`)}
              </button>
            ))}
          </div>
        )}
      </li>
    );
  };

  return (
    <FormModal
      open
      title={t('groupStatus.title')}
      subtitle={subtitle}
      size="lg"
      onClose={onClose}
      footer={
        <button className="fm-btn fm-btn--ghost" type="button" onClick={onClose}>
          {t('groupStatus.close')}
        </button>
      }
    >
      {isPending ? (
        <p className="sgs-muted">{t('groupStatus.loading')}</p>
      ) : isError ? (
        <LoadErrorState
          message={forbidden ? t('groupStatus.noAccess') : undefined}
          onRetry={forbidden ? undefined : () => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <>
          <section className="sgs-section">
            <h3 className="sgs-heading">{t('groupStatus.currentGroups')}</h3>
            {current.length ? (
              <ul className="sgs-list">{current.map(row)}</ul>
            ) : (
              <p className="sgs-muted">{t('groupStatus.noCurrent')}</p>
            )}
          </section>

          {previous.length > 0 && (
            <section className="sgs-section">
              <h3 className="sgs-heading">{t('groupStatus.previousGroups')}</h3>
              <ul className="sgs-list">{previous.map(row)}</ul>
            </section>
          )}

          <section className="sgs-section">
            <h3 className="sgs-heading">{t('groupStatus.history')}</h3>
            {data.history.length ? (
              <ul className="sgs-list">
                {data.history.map((h) => (
                  <li key={h.id} className="sgs-log">
                    <div className="sgs-log__head">
                      <span className="sgs-log__date">{formatDate(h.effective_date)}</span>
                      <span className="sgs-log__group">{h.group_name}</span>
                    </div>
                    <div className="sgs-log__change">
                      {h.from_status ? labelOf(h.from_status, h.from_label) : t('groupStatus.addedToGroup')}
                      <i className="fa-solid fa-arrow-right" aria-hidden="true" />
                      {labelOf(h.to_status, h.to_label, h.reason)}
                    </div>
                    {h.reason && <div className="sgs-log__reason">{h.reason}</div>}
                    <div className="sgs-log__meta">
                      {h.changed_by ?? t('groupStatus.system')} · {formatDateTime(h.created_at)}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sgs-muted">{t('groupStatus.noHistory')}</p>
            )}
            <p className="sgs-footnote">{t('groupStatus.historyNote')}</p>
          </section>
        </>
      )}
    </FormModal>
  );
}
