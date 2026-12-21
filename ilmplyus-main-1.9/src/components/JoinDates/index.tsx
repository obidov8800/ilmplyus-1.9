import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DateInput from '@/components/DateInput';
import { toTashkentDate } from '@/utils/date';
import { notifyWarning } from '@/utils/notify';
import './joinDates.css';

/*
 * Guruhga QO'SHILGAN SANA — o'quvchi formasida yangi qo'shilayotgan har guruh uchun. Ikkala ilovada BIR XIL fayl.
 * Standart — bugun; jurnalda davomat shu kundan belgilanadi.
 */
interface Props {
  groups: { id: number; name: string }[];
  /** Tanlangan sanalar (`group_id` → `YYYY-MM-DD`); yo'q bo'lsa — bugun. */
  value: Record<number, string>;
  disabled?: boolean;
  onChange: (groupId: number, date: string) => void;
}

export default function JoinDates({ groups, value, disabled, onChange }: Props) {
  const { t } = useTranslation();
  const today = useMemo(() => toTashkentDate(new Date()), []);
  // Qabul qilinmagan sana (kelajak / bo'sh) o'rniga bugun qo'yilganda maydon qayta chiziladi — aks holda yozilgan matn
  // ekranda qolib, serverga boshqa sana ketardi.
  const [resets, setResets] = useState(0);
  const change = (groupId: number, date: string) => {
    if (date && date <= today) {
      onChange(groupId, date);
      return;
    }
    if (date) notifyWarning(t('groupStatus.futureDate'));
    onChange(groupId, today);
    setResets((n) => n + 1);
  };
  if (!groups.length) return null;
  return (
    <div className="join-dates">
      {groups.map((g) => (
        <label key={g.id} className="join-dates__row">
          <span>
            {t('students.groupField.joinDate')} — <b>{g.name}</b>
          </span>
          <DateInput
            key={resets}
            className="join-dates__input"
            value={value[g.id] ?? today}
            max={today}
            disabled={disabled}
            onChange={(e) => change(g.id, e.target.value)}
          />
        </label>
      ))}
      <small className="join-dates__hint">{t('students.groupField.joinDateHint')}</small>
    </div>
  );
}
