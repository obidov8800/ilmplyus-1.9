import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './monthPicker.css';

/*
 * Oy tanlagich — «Xodim davomati» (`pages/attendance/AttendanceTimeTable.tsx`) dagi oyna bilan bir xil ko'rinish:
 * yuqorida ‹ [yil] ›, ostida 3 ustunli oylar to'ri, tanlangan oy to'q ko'k. Brauzerning `type="month"` oynasi
 * (brauzer tilida, «Удалить / В этом месяце») o'rniga ishlatiladi.
 * Tugmaning ko'rinishini sahifa beradi (`buttonClassName`) — panel ichidagi «Dekabr 2026» yozuvi o'zgarmaydi.
 * Tashqarini bosish yoki Escape — yopadi.
 */

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sept', 'oct', 'nov', 'dec'] as const;
const YEAR_RANGE_START = 2020;

interface MonthPickerProps {
  year: number;
  /** 1–12 */
  month: number;
  onChange: (year: number, month: number) => void;
  /** Tugmadagi yozuv (odatda «Dekabr 2026»). */
  label: ReactNode;
  buttonClassName?: string;
  ariaLabel?: string;
}

export default function MonthPicker({ year, month, onChange, label, buttonClassName, ariaLabel }: MonthPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(year);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Yillar: 2020 dan joriy yil + 4 gacha (tanlangan yil oraliqdan tashqarida bo'lsa ham kiradi).
  const thisYear = new Date().getFullYear();
  const firstYear = Math.min(YEAR_RANGE_START, year);
  const lastYear = Math.max(thisYear + 4, year);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i);

  const toggle = () => {
    if (!open) setPickerYear(year);
    setOpen((v) => !v);
  };

  const pick = (m: number) => {
    setOpen(false);
    if (m !== month || pickerYear !== year) onChange(pickerYear, m);
  };

  return (
    <div className="mnp" ref={rootRef}>
      <button
        type="button"
        className={`${buttonClassName ?? ''}${open ? ' is-open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggle}
      >
        {label}
      </button>

      {open && (
        <div className="mnp-dropdown" role="dialog" aria-label={ariaLabel}>
          <div className="mnp-year-row">
            <button
              type="button"
              className="mnp-year-nav"
              aria-label={t('monthPicker.prevYear')}
              disabled={pickerYear <= firstYear}
              onClick={() => setPickerYear((y) => Math.max(firstYear, y - 1))}
            >
              ‹
            </button>
            <select
              className="mnp-year-select"
              aria-label={t('monthPicker.year')}
              value={pickerYear}
              onChange={(e) => setPickerYear(Number(e.target.value))}
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="mnp-year-nav"
              aria-label={t('monthPicker.nextYear')}
              disabled={pickerYear >= lastYear}
              onClick={() => setPickerYear((y) => Math.min(lastYear, y + 1))}
            >
              ›
            </button>
          </div>
          <div className="mnp-grid">
            {MONTH_KEYS.map((key, idx) => {
              const active = month === idx + 1 && year === pickerYear;
              return (
                <button
                  key={key}
                  type="button"
                  className={`mnp-month${active ? ' mnp-month--active' : ''}`}
                  aria-pressed={active}
                  onClick={() => pick(idx + 1)}
                >
                  {t(`studentsAttendance.months.${key}`)}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
