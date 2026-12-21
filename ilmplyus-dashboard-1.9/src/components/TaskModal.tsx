import { useState, useMemo } from 'react';
import { API } from '@/api/api';
import { useTranslation } from 'react-i18next';
import { notifications } from '@mantine/notifications';
import { useCreateMutation, useUpdateMutation } from '@/hooks/useMutations';
import type {
  Task,
  TaskPriority as Priority,
  CreateTaskPayload,
  UpdateTaskPayload,
} from '@/types/tasks.types';
import type { Lid as LidResult } from '@/types/lid.types';
import useAuthStore from '@/store/useAuthStore';
import { useOptions } from '@/hooks/useOptions';
import { usePermission } from '@/hooks/usePermission';
import { useLidSearch } from '@/hooks/useLidSearch';
import LoadErrorState from '@/components/LoadErrorState';

interface TaskModalProps {
  onClose: () => void;
  editTask?: Task;
  initialLidId?: number;
  initialLidName?: string;
}

const PRIORITY_OPTIONS: { label: string; value: Priority }[] = [
  { label: 'Shoshilinch', value: 'shoshilinch' },
  { label: 'O‘rta', value: 'orta' },
  { label: 'Sekin', value: 'sekin' },
];

function deadlineToInputs(deadline: string): { date: string; time: string } {
  const d = new Date(deadline);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return { date: `${year}-${month}-${day}`, time: `${hours}:${minutes}` };
}

function buildDeadline(date: string, time: string): string {
  // ISO string generates zero-offset (UTC) time which causes issues when backend treats it blindly.
  // We send the specific time format as-is to preserve local GMT+5 hour value.
  return `${date} ${time}:00`;
}

function isValidTime(time: string): boolean {
  if (!time.includes(':')) return false;
  const [h, m] = time.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return false;
  if (h > 23 || m > 59) return false;
  return true;
}

function getShortName(full_name: string): string {
  const parts = full_name.trim().split(' ');
  return `${parts[0] ?? ''} ${parts[1] ?? ''}`.trim();
}

export default function TaskModal({
  onClose,
  editTask,
  initialLidId,
  initialLidName,
}: TaskModalProps) {
  const { t } = useTranslation();
  const isEdit = !!editTask;

  // Tahrirlashda maydon vazifaning O'Z tavsifi (`description_uz`, kartada "Rahbar izohi") bilan to'ldiriladi.
  // Ilgari operatorning birinchi izohi (`comments[0]`) qo'yilardi: vazifada izoh bo'lmasa maydon bo'sh chiqardi,
  // izoh bo'lsa — saqlaganda rahbarning asl tavsifi operator izohi bilan almashib ketardi.
  const [comment, setComment] = useState(isEdit ? (editTask?.description_uz ?? '') : '');

  const [lidSearch, setLidSearch] = useState(
    isEdit
      ? `${editTask.lid?.first_name ?? ''} ${editTask.lid?.last_name ?? ''}`.trim()
      : (initialLidName ?? ''),
  );

  const [selectedLidId, setSelectedLidId] = useState<number | null>(
    isEdit ? editTask.lid_id : (initialLidId ?? null),
  );

  const [showSuggestions, setShowSuggestions] = useState(false);
  const [priority, setPriority] = useState<Priority>(isEdit ? editTask.priority : 'orta');

  const defaultInputs = isEdit ? deadlineToInputs(editTask.deadline) : { date: '', time: '' };

  const [date, setDate] = useState(defaultInputs.date);
  const [time, setTime] = useState(defaultInputs.time);
  const [timeError, setTimeError] = useState(false);

  const [overrideOperatorId, setOverrideOperatorId] = useState<number | '' | null>(null);

  const user = useAuthStore((state) => state.user);

  const { data: operators = [] } = useOptions('users');
  const derivedOperatorId: number | '' = isEdit ? editTask.operator_id : (user?.id ?? '');

  const operatorId = overrideOperatorId ?? derivedOperatorId;
  const operatorOptions = useMemo(() => {
    if (!isEdit || operators.some((operator) => operator.id === editTask.operator_id)) return operators;
    return [{ id: editTask.operator_id, label: editTask.operator?.full_name ?? '' }, ...operators];
  }, [isEdit, operators, editTask]);

  // Lid tanlovi — faqat rolda «Lidlar» sahifasi bo'lsa (ruxsatsiz so'rov yuborilmaydi). Ilgari oyna ochilishi
  // bilan BARCHA lidlar `['lids']` kalitida yuklanardi; endi faqat tanlov ochilganda, umumiy `['lids', 'all']`
  // keshidan (`useLidSearch`; ism, familiya, telefon va ID bo'yicha — avvalgidek) (1.9, audit 2.1).
  const canViewLids = usePermission('lids.view');
  const {
    results: lidResults,
    isSearching: isLidsLoading,
    isError: lidsError,
    retry: retryLids,
  } = useLidSearch(lidSearch, !isEdit && canViewLids && showSuggestions);

  const createMutation = useCreateMutation<Task, Error, CreateTaskPayload>(
    async (payload) => {
      const res = await API.post('/tasks', payload);
      return res.data?.data ?? res.data;
    },
    [['tasks']],
  );

  const updateMutation = useUpdateMutation<Task, Error, UpdateTaskPayload>(
    async (payload) => {
      const res = await API.put(`/tasks/${editTask!.id}`, payload);
      return res.data?.data ?? res.data;
    },
    [['tasks']],
  );

  const handleTimeInput = (val: string) => {
    const digits = val.replace(/\D/g, '').slice(0, 4);
    let formatted = digits;

    if (digits.length > 2) {
      formatted = `${digits.slice(0, 2)}:${digits.slice(2)}`;
    }

    setTime(formatted);

    if (formatted.length === 5) {
      setTimeError(!isValidTime(formatted));
    } else {
      setTimeError(false);
    }
  };

  const handleSelectLid = (lid: LidResult) => {
    setSelectedLidId(lid.id);
    setLidSearch(`${lid.first_name} ${lid.last_name}`);
    setShowSuggestions(false);
  };

  const handleSubmit = () => {
    if (!date || !time || timeError) {
      notifications.show({
        title: 'Xatolik',
        message: t('Sana yoki vaqtni t‘g‘ri kiriting'),
        color: 'red',
      });
      return;
    }
    if (!comment.trim()) {
      notifications.show({
        title: 'Xatolik',
        message: t('Izoh kiritish majburiy'),
        color: 'red',
      });
      return;
    }
    if (operatorId === '') {
      notifications.show({
        title: 'Xatolik',
        message: t('Iltimos, operatorni tanlang'),
        color: 'red',
      });
      return;
    }

    const finalOperatorId = Number(operatorId);

    const deadline = buildDeadline(date, time);

    if (isEdit) {
      updateMutation.mutate(
        {
          priority,
          deadline,
          operator_id: finalOperatorId,
          description_uz: comment,
        },
        { onSuccess: onClose },
      );
      return;
    }

    if (!selectedLidId) {
      notifications.show({
        title: 'Xatolik',
        message: t('Iltimos, Lidni tanlang'),
        color: 'red',
      });
      return;
    }

    createMutation.mutate(
      {
        lid_id: selectedLidId,
        operator_id: finalOperatorId,
        deadline,
        priority,
        description_uz: comment,
      },
      { onSuccess: onClose },
    );
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="modal-overlay">
      <div className="modal">
        <div className="modal__title">
          {isEdit ? t('taskModal.editTitle') : t('taskModal.createTitle')}
        </div>

        {!isEdit && (
          <div className="modal__field">
            <label className="modal__label">{t('taskModal.selectLid')}</label>

            <div className="modal__search-wrap">
              <input
                className="modal__input"
                placeholder={t('taskModal.lidPlaceholder')}
                value={lidSearch}
                onChange={(e) => {
                  setLidSearch(e.target.value);
                  setSelectedLidId(null);
                  setShowSuggestions(true);
                }}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              />

              <span className="modal__search-icon">🔍</span>

              {showSuggestions && (
                <div className="modal__suggestions">
                  {isLidsLoading ? (
                    <div
                      className="modal__suggestion-item"
                      style={{ color: '#888', cursor: 'default' }}
                    >
                      Yuklanmoqda...
                    </div>
                  ) : lidsError ? (
                    // Lidlar yuklanmasa «Ma'lumot mavjud emas» emas — «Qayta urinish» (1.9, audit 2.6).
                    // `onMouseDown` — input `onBlur` ro'yxatni yopib qo'ymasin.
                    <div onMouseDown={(e) => e.preventDefault()}>
                      <LoadErrorState onRetry={retryLids} />
                    </div>
                  ) : lidResults.length > 0 ? (
                    lidResults.map((lid) => (
                      <div
                        key={lid.id}
                        className="modal__suggestion-item"
                        onMouseDown={() => handleSelectLid(lid)}
                      >
                        {lid.first_name} {lid.last_name} — ID: {lid.id}
                      </div>
                    ))
                  ) : (
                    <div
                      className="modal__suggestion-item"
                      style={{ color: '#888', cursor: 'default' }}
                    >
                      Ma'lumot mavjud emas
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="modal__field">
          <label className="modal__label">{t('taskModal.priority')}</label>

          <div className="modal__priority-group">
            {PRIORITY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                className={`modal__priority-btn${priority === opt.value ? ' active' : ''}`}
                onClick={() => setPriority(opt.value)}
                type="button"
              >
                {t(`taskModal.priorityOptions.${opt.value}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="modal__row">
          <div className="modal__field">
            <label className="modal__label">{t('taskModal.date')}</label>

            <input
              type="date"
              className="modal__input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>

          <div className="modal__field">
            <label className="modal__label">{t('taskModal.time')}</label>

            <input
              className={`modal__input${timeError ? ' modal__input--error' : ''}`}
              placeholder="10:00"
              value={time}
              onChange={(e) => handleTimeInput(e.target.value)}
              maxLength={5}
            />
          </div>
        </div>

        <div className="modal__field">
          <label className="modal__label">{t('taskModal.operator')}</label>

          <select
            className="modal__select"
            value={operatorId}
            onChange={(e) =>
              setOverrideOperatorId(e.target.value === '' ? '' : Number(e.target.value))
            }
          >
            <option value="">{t('taskModal.selectOperator')}</option>

            {operatorOptions.map((operator) => (
              <option key={operator.id} value={operator.id}>
                {getShortName(operator.label)}
              </option>
            ))}
          </select>
        </div>

        <div className="modal__field">
          <label className="modal__label">{t('taskModal.comment')}</label>

          <textarea
            className="modal__textarea"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 20, justifyContent: 'center' }}>
          <button className="modal__save-btn" onClick={handleSubmit} disabled={isSaving}>
            {isSaving ? t('taskModal.saving') : t('taskModal.saveBtn')}
          </button>

          <button className="modal__close" onClick={onClose}>
            Bekor qilish
          </button>
        </div>
      </div>
    </div>
  );
}
