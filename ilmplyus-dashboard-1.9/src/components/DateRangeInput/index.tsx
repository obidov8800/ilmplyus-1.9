import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import {
  DISPLAY_DATE_PLACEHOLDER,
  dateToIso,
  isoToDisplay,
  parseIsoDate,
  parseTypedDate,
  toIsoDate,
} from '../../utils/date';
import '../DateInput/dateInput.css';
import './dateRangeInput.css';

/** Sana oralig'i (`YYYY-MM-DD`, ikkala chegara ham kiradi). Bitta kun — `from === to`; bo'sh — `''`. */
export interface DateRange {
  from: string;
  to: string;
}

export interface DateRangeInputProps {
  from: string;
  to: string;
  onChange: (range: DateRange) => void;
  id?: string;
  /** Input elementiga beriladi — sahifa o'z uslubini qo'llashi uchun. */
  className?: string;
  placeholder?: string;
  title?: string;
  'aria-label'?: string;
}

const CALENDAR_WIDTH = 268;
const CALENDAR_HEIGHT = 350;
const VIEWPORT_GAP = 8;
const RANGE_SEPARATOR = ' - ';

/** Kalendar sarlavhasi tor — oy nomi shundan uzun bo'lmasligi kerak. */
const MONTH_LABEL_MAX = 4;

// prettier-ignore
const MONTH_KEYS = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
] as const;

/** Dushanbadan boshlanadi — kalendar setkasi ham shunday. */
const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function startOfMonthOffset(year: number, month: number): number {
  return (new Date(year, month - 1, 1).getDay() + 6) % 7;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** Kalendar qaysi oyni ko'rsatadi: berilgan sana oyi, bo'lmasa joriy oy. */
function monthOf(iso: string): { year: number; month: number } {
  const parts = parseIsoDate(iso);
  const now = new Date();
  return { year: parts?.year ?? now.getFullYear(), month: parts?.month ?? now.getMonth() + 1 };
}

function ordered(a: string, b: string): [string, string] {
  return a <= b ? [a, b] : [b, a];
}

/** `01.12.2026 - 31.12.2026`; bitta kun bo'lsa faqat `02.12.2026`. */
function formatDateRange(from: string, to: string): string {
  const a = isoToDisplay(from);
  const b = isoToDisplay(to);
  if (a && b) return a === b ? a : `${a}${RANGE_SEPARATOR}${b}`;
  if (a) return `${a}${RANGE_SEPARATOR}`.trimEnd();
  if (b) return `${RANGE_SEPARATOR}${b}`.trimStart();
  return '';
}

/** Yozilgan matn: bo'sh — tozalash, bitta sana — bitta kun, ikkita sana — oraliq. Xato bo'lsa `null`. */
function parseTypedRange(text: string): DateRange | null {
  const parts = text
    .split(/\s*[-–—]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return { from: '', to: '' };
  if (parts.length > 2) return null;
  const dates = parts.map((part) => parseTypedDate(part));
  if (dates.some((date) => !date)) return null;
  const [first, second = first] = dates as string[];
  const [from, to] = ordered(first, second);
  return { from, to };
}

/**
 * Bitta maydonli «sanadan — sanagacha» tanlovchi. Kalendarda birinchi bosilgan kun darhol bitta kun
 * sifatida qo'llanadi (shu bilan to'xtash mumkin); ikkinchi bosish oraliqni yakunlab kalendarni yopadi.
 * Qo'lda ham yozish mumkin: `01.12.2026 - 31.12.2026` yoki bitta sana.
 */
export default function DateRangeInput({
  from,
  to,
  onChange,
  id,
  className,
  placeholder = `${DISPLAY_DATE_PLACEHOLDER}${RANGE_SEPARATOR}${DISPLAY_DATE_PLACEHOLDER}`,
  title,
  'aria-label': ariaLabel,
}: DateRangeInputProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language || 'uz';

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [view, setView] = useState(() => monthOf(from || to));
  /** Shu ochilishda bosilgan birinchi kun; ikkinchi bosish oraliqni yopadi. */
  const [anchor, setAnchor] = useState<string | null>(null);
  /** Oraliqning oxiri tanlanayotganda sichqoncha ustidagi kun — oraliq oldindan ko'rinadi. */
  const [hovered, setHovered] = useState<string | null>(null);
  /** Foydalanuvchi yozayotgan matn; `null` — joriy qiymat ko'rsatiladi. */
  const [draft, setDraft] = useState<string | null>(null);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();

  const emit = (next: DateRange) => {
    if (next.from !== from || next.to !== to) onChange(next);
  };

  const openCalendar = () => {
    setView(monthOf(from || to));
    setAnchor(null);
    setHovered(null);
    setOpen(true);
  };

  const closeCalendar = () => {
    setOpen(false);
    setAnchor(null);
    setHovered(null);
  };

  /** Yozilgan matnni qo'llaydi; noto'g'ri bo'lsa avvalgi qiymat qaytadi. */
  const commitDraft = () => {
    if (draft === null) return;
    const parsed = parseTypedRange(draft);
    if (parsed) emit(parsed);
    setDraft(null);
  };

  // Jadval/modal `overflow` i kesib qo'ymasligi uchun kalendar `body` ga portal qilinadi.
  useLayoutEffect(() => {
    if (!open) return;

    const place = () => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return;
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow < CALENDAR_HEIGHT + VIEWPORT_GAP && rect.top > CALENDAR_HEIGHT + VIEWPORT_GAP
          ? rect.top - CALENDAR_HEIGHT - 4
          : rect.bottom + 4;
      const left = Math.min(
        Math.max(VIEWPORT_GAP, rect.left),
        window.innerWidth - CALENDAR_WIDTH - VIEWPORT_GAP,
      );
      setPosition({ top, left });
    };

    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const close = () => {
      setOpen(false);
      setAnchor(null);
      setHovered(null);
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target) || popupRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const pickDay = (dayIso: string) => {
    if (!anchor) {
      // Birinchi bosish — darhol shu bitta kun bo'yicha; kalendar ochiq qoladi, oraliq uchun ikkinchi kun bosiladi.
      setAnchor(dayIso);
      emit({ from: dayIso, to: dayIso });
      return;
    }
    const [start, end] = ordered(anchor, dayIso);
    emit({ from: start, to: end });
    closeCalendar();
  };

  const shiftMonth = (delta: number) => {
    setView((prev) => {
      const next = new Date(prev.year, prev.month - 1 + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() + 1 };
    });
  };

  // `Intl` ba'zi muhitlarda `uz` oy nomlarini bilmaydi — avval tarjimadan olinadi, `Intl` faqat zaxira.
  const monthNames = MONTH_KEYS.map((key, i) => {
    const translated = t(`dateInput.months.${key}`, { defaultValue: '' });
    if (translated) return translated;
    return new Intl.DateTimeFormat(lang, { month: 'long' })
      .format(new Date(2000, i, 1))
      .slice(0, MONTH_LABEL_MAX);
  });
  const weekdayNames = WEEKDAY_KEYS.map((key, i) => {
    const translated = t(`dateInput.weekdays.${key}`, { defaultValue: '' });
    if (translated) return translated;
    // 2024-01-01 — dushanba.
    return new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(new Date(2024, 0, 1 + i));
  });

  const today = new Date();
  const todayIso = dateToIso(today);
  // Ko'rilayotgan yil doim ro'yxatda bo'lishi kerak, aks holda `select` bo'sh qoladi.
  const minYear = Math.min(today.getFullYear() - 20, view.year);
  const maxYear = Math.max(today.getFullYear() + 5, view.year);
  const years = Array.from({ length: maxYear - minYear + 1 }, (_, i) => minYear + i);

  // Belgilanadigan oraliq: tanlash jarayonida — birinchi kun va sichqoncha ostidagi kun, aks holda joriy qiymat.
  let [rangeStart, rangeEnd] = ['', ''];
  if (anchor) {
    [rangeStart, rangeEnd] = ordered(anchor, hovered ?? anchor);
  } else if (from && to) {
    [rangeStart, rangeEnd] = ordered(from, to);
  } else if (from || to) {
    rangeStart = rangeEnd = from || to;
  }

  const offset = startOfMonthOffset(view.year, view.month);
  const total = daysInMonth(view.year, view.month);
  const display = formatDateRange(from, to);

  const calendar = open && position && (
    <div
      ref={popupRef}
      id={dialogId}
      role="dialog"
      aria-modal="false"
      aria-label={t('dateInput.openCalendar')}
      className="date-input__calendar date-range-picker__calendar"
      style={{ top: position.top, left: position.left, width: CALENDAR_WIDTH }}
      // Kun/tugma bosilganda fokus input'da qoladi (Safari tugmaga fokus bermaydi — aks holda `blur`
      // kalendarni bosish yetib kelmasidan yopib yuborardi). Oy/yil `select`lari esa odatdagidek ochiladi.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLSelectElement)) e.preventDefault();
      }}
    >
      <div className="date-input__calendar-header">
        <button
          type="button"
          className="date-input__nav"
          onClick={() => shiftMonth(-1)}
          aria-label={t('dateInput.previousMonth')}
        >
          ‹
        </button>
        <div className="date-input__selects">
          <select
            className="date-input__select"
            value={view.month}
            onChange={(e) => setView((prev) => ({ ...prev, month: Number(e.target.value) }))}
            aria-label={t('dateInput.month')}
          >
            {monthNames.map((label, index) => (
              <option key={MONTH_KEYS[index]} value={index + 1}>
                {label}
              </option>
            ))}
          </select>
          <select
            className="date-input__select"
            value={view.year}
            onChange={(e) => setView((prev) => ({ ...prev, year: Number(e.target.value) }))}
            aria-label={t('dateInput.year')}
          >
            {years.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="date-input__nav"
          onClick={() => shiftMonth(1)}
          aria-label={t('dateInput.nextMonth')}
        >
          ›
        </button>
      </div>

      <div className="date-input__weekdays">
        {weekdayNames.map((day, index) => (
          <span key={WEEKDAY_KEYS[index]} className="date-input__weekday">
            {day}
          </span>
        ))}
      </div>

      <div className="date-input__grid" onMouseLeave={() => setHovered(null)}>
        {Array.from({ length: offset }, (_, i) => (
          <span key={`pad-${i}`} className="date-input__day date-input__day--empty" />
        ))}
        {Array.from({ length: total }, (_, i) => {
          const day = i + 1;
          const dayIso = toIsoDate({ year: view.year, month: view.month, day });
          const isStart = dayIso === rangeStart;
          const isEnd = dayIso === rangeEnd;
          const isEdge = isStart || isEnd;
          const classes = ['date-input__day'];
          if (isEdge) classes.push('date-input__day--selected');
          if (isStart && rangeStart !== rangeEnd) classes.push('date-input__day--range-start');
          if (isEnd && rangeStart !== rangeEnd) classes.push('date-input__day--range-end');
          if (!isEdge && rangeStart && dayIso > rangeStart && dayIso < rangeEnd) {
            classes.push('date-input__day--in-range');
          }
          if (dayIso === todayIso) classes.push('date-input__day--today');

          return (
            <button
              key={day}
              type="button"
              className={classes.join(' ')}
              onClick={() => pickDay(dayIso)}
              onMouseEnter={() => {
                if (anchor) setHovered(dayIso);
              }}
              aria-current={dayIso === todayIso ? 'date' : undefined}
              aria-pressed={isEdge}
            >
              {day}
            </button>
          );
        })}
      </div>

      {anchor && <p className="date-range-picker__hint">{t('dateRangeInput.pickEnd')}</p>}

      <div className="date-input__calendar-footer">
        <button
          type="button"
          className="date-input__action"
          onClick={() => {
            emit({ from: todayIso, to: todayIso });
            closeCalendar();
          }}
        >
          {t('dateInput.today')}
        </button>
        <button
          type="button"
          className="date-input__action"
          onClick={() => {
            setDraft(null);
            emit({ from: '', to: '' });
            closeCalendar();
          }}
        >
          {t('dateInput.clear')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="date-input date-range-picker" ref={wrapperRef}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        autoComplete="off"
        className={`date-input__field${className ? ` ${className}` : ''}`}
        title={title ?? (display || undefined)}
        value={draft ?? display}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => {
          if (!open) openCalendar();
        }}
        onClick={() => {
          if (!open) openCalendar();
        }}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (popupRef.current?.contains(next) || wrapperRef.current?.contains(next)) return;
          commitDraft();
          closeCalendar();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitDraft();
            closeCalendar();
          } else if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            openCalendar();
          }
        }}
      />
      <button
        type="button"
        className="date-input__toggle"
        tabIndex={-1}
        aria-label={t('dateInput.openCalendar')}
        // Input fokusini olib qo'ymasin — aks holda `blur` kalendarni yopib, bosish uni qayta ochardi.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) {
            closeCalendar();
          } else {
            inputRef.current?.focus();
            openCalendar();
          }
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="2" />
          <path
            d="M3 10h18M8 3v4M16 3v4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      {calendar && createPortal(calendar, document.body)}
    </div>
  );
}
