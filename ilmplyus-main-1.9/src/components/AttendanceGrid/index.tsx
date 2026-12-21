import { memo } from 'react';
import '@/styles/attendanceGrid.css';

/*
 * O'quvchi (kurs) davomati va maktab davomati jadvali uchun umumiy bo'laklar — ikkala jadval bir xil ko'rinsin.
 * Stillar: `styles/attendanceGrid.css` (`ag-`).
 */

export type GridStatus = 'present' | 'absent' | 'late' | 'reason';

/** FISH dagi birinchi ikki so'zning bosh harflari — tashqi servisga so'rov yuborilmaydi. */
const initials = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase();

export const GridAvatar = ({ name }: { name: string }) => (
  <span className="ag-avatar" aria-hidden="true">
    {initials(name)}
  </span>
);

interface GridDotProps {
  status?: GridStatus | null;
  /** Doira ichida ko'rinadigan baho (bo'lsa). */
  grade?: number | null;
  /** Ruxsat yo'q — bosiladi (sababini aytish uchun), lekin `not-allowed` kursor bilan. */
  locked?: boolean;
  /** Umuman bosilmaydi (kelajak sana va h.k.). */
  disabled?: boolean;
  label: string;
  title?: string;
  onClick: () => void;
}

/** Davomat katagi: kulrang doira, belgilangani — holat rangida, ichida baho. */
export const GridDot = memo(({ status, grade, locked, disabled, label, title, onClick }: GridDotProps) => (
  <button
    type="button"
    className={`ag-dot ag-dot--${status ?? 'empty'}${locked ? ' is-locked' : ''}`}
    disabled={disabled}
    aria-disabled={locked || undefined}
    aria-label={label}
    title={title || undefined}
    onClick={onClick}
  >
    {grade !== undefined && grade !== null && grade}
  </button>
));
