import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import FormModal from '@/components/FormModal';
import DateInput from '@/components/DateInput';
import SearchPicker, { type SearchPickerOption } from '@/components/SearchPicker';
import { notifyError, notifySuccess, notifyWarning } from '@/utils/notify';
import { formatDate, toTashkentDate } from '@/utils/date';
import { getApiErrorMessage, getFieldError } from '@/utils/apiError';
import { transferGroup, type GroupTransferPayload } from '@/api/groupStatus';
import '@/components/StudentGroupStatus/studentGroupStatus.css';

/*
 * KO'CHIRISH — o'quvchini guruhdan guruhga SANA bilan ko'chirish (ikkala ilovada BIR XIL fayl).
 * Eski davomat eski guruhda qoladi; tanlangan sanadan o'quvchi yangi guruhda. `POST /students/{id}/transfer-group`
 * darhol yuboriladi (tahrirlash formasining «Saqlash» tugmasini kutmaydi). Oddiy O'TKAZISH (sanasiz) — tahrirlash
 * formasidagi guruh almashtirish (`PUT /student-records/{id}`), bu yerga aloqasi yo'q.
 */

export interface TransferSource {
  id: number;
  name: string;
  /** Guruhga qo'shilgan sana — ko'chirish undan oldin bo'lmaydi. */
  joinedAt?: string | null;
}

interface Props {
  studentId: number;
  studentName: string;
  /** O'quvchining hozirgi guruhlari. */
  sources: TransferSource[];
  initialSourceId?: number | null;
  /** Ko'chirish mumkin bo'lgan guruhlar (o'quvchi a'zo bo'lmaganlari). */
  options: SearchPickerOption[];
  onClose: () => void;
  onTransferred: (fromId: number, toId: number) => void;
}

interface FieldErrors {
  from?: string;
  to?: string;
  date?: string;
  reason?: string;
  general?: string;
}

export default function GroupTransferModal({
  studentId,
  studentName,
  sources,
  initialSourceId,
  options,
  onClose,
  onTransferred,
}: Props) {
  const { t } = useTranslation();
  const today = useMemo(() => toTashkentDate(new Date()), []);
  const [fromId, setFromId] = useState<number | null>(initialSourceId ?? (sources.length === 1 ? sources[0].id : null));
  const [toId, setToId] = useState<number | null>(null);
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  const source = sources.find((s) => s.id === fromId);
  const target = options.find((o) => o.value === toId);
  const min = source?.joinedAt?.slice(0, 10);

  const clearError = (...keys: (keyof FieldErrors)[]) =>
    setErrors((prev) => ({ ...prev, general: undefined, ...Object.fromEntries(keys.map((k) => [k, undefined])) }));

  const mutation = useMutation({
    mutationFn: (payload: GroupTransferPayload) => transferGroup(studentId, payload),
    onSuccess: ({ warnings, check }, payload) => {
      const from = source?.name ?? `#${payload.from_group_id}`;
      const to = target?.label.split(' · ')[0] ?? `#${payload.to_group_id}`;
      // Server javobiga ishonib qolmaymiz: a'zoliklar qayta o'qiladi (xato sana — noto'g'ri davomat va pul).
      if (check.problem === 'notJoined') notifyWarning(t('groupTransfer.notJoined', { name: to }));
      else if (check.problem === 'notLeft') notifyWarning(t('groupTransfer.notLeft', { name: from }));
      else if (check.problem === 'date') {
        notifyWarning(
          t('groupTransfer.dateMismatch', { date: formatDate(payload.transfer_date), saved: formatDate(check.savedDate) }),
        );
      } else {
        notifySuccess(t('groupTransfer.done', { from, to, date: formatDate(payload.transfer_date) }));
        if (check.problem === 'unknown') notifyWarning(t('groupTransfer.notChecked'));
      }
      warnings.forEach((w) => notifyWarning(w, t('groupStatus.warningTitle')));
      // Yangi guruhda ko'rinmasa — formadagi guruh ham almashmaydi, faqat oyna yopiladi.
      if (check.problem === 'notJoined') onClose();
      else onTransferred(payload.from_group_id, payload.to_group_id);
    },
    onError: (err) => {
      const response = (err as { response?: { status?: number } })?.response;
      // Javob kelmadi (internet / vaqt tugadi) — ko'chgan bo'lishi ham mumkin, qayta bosishdan oldin tekshirilsin.
      if (!response) {
        setErrors({ general: t('groupTransfer.noResponse') });
        return;
      }
      const next: FieldErrors = {
        from: getFieldError(err, 'from_group_id'),
        to: getFieldError(err, 'to_group_id'),
        date: getFieldError(err, 'transfer_date'),
        reason: getFieldError(err, 'reason'),
      };
      if (!next.from && !next.to && !next.date && !next.reason) {
        next.general =
          response.status === 403 ? t('groupTransfer.forbidden') : getApiErrorMessage(err, t('groupTransfer.failed'));
        notifyError(next.general);
      }
      setErrors(next);
    },
  });
  const busy = mutation.isPending;

  const submit = () => {
    const next: FieldErrors = {};
    if (fromId == null) next.from = t('groupTransfer.chooseFrom');
    if (toId == null) next.to = t('groupTransfer.chooseTo');
    if (!date) next.date = t('groupTransfer.chooseDate');
    else if (date > today) next.date = t('groupStatus.futureDate');
    else if (min && date < min) next.date = t('groupTransfer.beforeJoined', { date: formatDate(min) });
    setErrors(next);
    if (fromId == null || toId == null || Object.keys(next).length) return;
    mutation.mutate({
      from_group_id: fromId,
      to_group_id: toId,
      transfer_date: date,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
  };

  return (
    <FormModal
      open
      title={t('groupTransfer.title')}
      subtitle={studentName}
      size="sm"
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button className="fm-btn fm-btn--ghost" type="button" onClick={onClose} disabled={busy}>
            {t('groupStatus.cancel')}
          </button>
          <button className="fm-btn fm-btn--primary" type="submit" disabled={busy}>
            {busy ? t('groupStatus.saving') : t('groupTransfer.submit')}
          </button>
        </>
      }
    >
      <p className="sgs-note">{t('groupTransfer.hint')}</p>
      {errors.general && (
        <p className="fm-error sgs-general-error" role="alert">
          {errors.general}
        </p>
      )}
      <label className="fm-field">
        <span className="fm-label">{t('groupTransfer.from')}</span>
        <select
          className={`fm-select${errors.from ? ' is-invalid' : ''}`}
          value={fromId ?? ''}
          disabled={busy || sources.length === 1}
          onChange={(e) => {
            clearError('from', 'date');
            setFromId(e.target.value ? Number(e.target.value) : null);
          }}
        >
          <option value="">{t('groupTransfer.chooseFrom')}</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        {errors.from && <span className="fm-error">{errors.from}</span>}
      </label>
      <div className="fm-field">
        <span className="fm-label">{t('groupTransfer.to')}</span>
        <SearchPicker
          options={options}
          onPick={(id) => {
            clearError('to');
            setToId(id);
          }}
          highlight={!!target}
          disabled={busy || !options.length}
          placeholder={target?.label ?? t(options.length ? 'groupTransfer.chooseTo' : 'groupTransfer.noGroups')}
        />
        {errors.to && <span className="fm-error">{errors.to}</span>}
      </div>
      <label className="fm-field">
        <span className="fm-label">{t('groupTransfer.date')}</span>
        <DateInput
          className={`fm-input${errors.date ? ' is-invalid' : ''}`}
          value={date}
          max={today}
          min={min && min <= today ? min : undefined}
          disabled={busy}
          aria-invalid={!!errors.date}
          onChange={(e) => {
            clearError('date');
            setDate(e.target.value);
          }}
        />
        {errors.date ? (
          <span className="fm-error">{errors.date}</span>
        ) : (
          <span className="fm-hint">{t('groupTransfer.dateHint')}</span>
        )}
      </label>
      <label className="fm-field">
        <span className="fm-label">
          {t('groupStatus.reason')} <span className="fm-label__note">({t('groupStatus.optional')})</span>
        </span>
        <textarea
          className={`fm-textarea${errors.reason ? ' is-invalid' : ''}`}
          rows={2}
          maxLength={1000}
          value={reason}
          disabled={busy}
          onChange={(e) => {
            clearError('reason');
            setReason(e.target.value);
          }}
        />
        {errors.reason && <span className="fm-error">{errors.reason}</span>}
      </label>
    </FormModal>
  );
}
