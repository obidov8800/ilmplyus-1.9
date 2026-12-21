import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
// Ochiladigan ro'yxat ko'rinishi MultiPicker bilan bir xil (`mpk-*`); bu yerda faqat farqlari.
import '@/components/MultiPicker/multiPicker.css';
import './searchPicker.css';

export interface SearchPickerOption {
  value: number;
  label: string;
}

interface Props {
  options: SearchPickerOption[];
  onPick: (value: number) => void;
  placeholder: string;
  disabled?: boolean;
  /** Sariq ramka — tanlov mavjud guruh o'rniga qo'yiladi (o'tkazish). */
  highlight?: boolean;
}

const PANEL_MAX = 380;
const PANEL_MIN_WIDTH = 300;

/** Qidiruv uchun: kichik harf, har xil apostroflar (o‘ / oʻ / o') bir xil. */
const normalize = (value: string) => value.toLowerCase().replace(/[‘’ʻʼ`´]/g, "'");

/**
 * Qidiruvli BITTA tanlov: bosilsa ro'yxat qidiruv maydoni bilan ochiladi, tanlangach `onPick` chaqiriladi va yopiladi.
 * Tanlangan qiymatni o'zi saqlamaydi. Qidiruv so'zlar bo'yicha («bosh 14:00» — ikkalasi ham bor qatorlar).
 * Klaviatura: ↑ ↓ — yurish, Enter — tanlash, Esc — yopish.
 */
export default function SearchPicker({ options, onPick, placeholder, disabled, highlight }: Props) {
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const boxRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const filtered = useMemo(() => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    return words.length
      ? options.filter((o) => {
          const label = normalize(o.label);
          return words.every((w) => label.includes(w));
        })
      : options;
  }, [options, query]);
  const activeIndex = Math.min(active, Math.max(0, filtered.length - 1));

  const place = () => {
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const openUp = below < 260 && above > below;
    const maxHeight = Math.max(180, Math.min(PANEL_MAX, openUp ? above : below));
    const width = Math.min(Math.max(rect.width, PANEL_MIN_WIDTH), window.innerWidth - 16);
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - width - 8));
    setPanelStyle(
      openUp
        ? { left, width, bottom: window.innerHeight - rect.top + 4, maxHeight }
        : { left, width, top: rect.bottom + 4, maxHeight },
    );
  };

  const openPanel = () => {
    place();
    setQuery('');
    setActive(0);
    setOpen(true);
  };
  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) boxRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (boxRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const pick = (option: SearchPickerOption) => {
    onPick(option.value);
    close(true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.max(0, Math.min(filtered.length - 1, activeIndex + step)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[activeIndex]) pick(filtered[activeIndex]);
    } else if (e.key === 'Tab') {
      close(true);
    }
  };

  const isOpen = open && !disabled;

  return (
    <>
      <button
        ref={boxRef}
        type="button"
        className={`spk-box${isOpen ? ' spk-box--open' : ''}${highlight ? ' spk-box--highlight' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => (isOpen ? close() : openPanel())}
      >
        <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
        <span className="spk-placeholder">{placeholder}</span>
        <i className={`fa-solid fa-chevron-${isOpen ? 'up' : 'down'}`} aria-hidden="true" />
      </button>

      {isOpen &&
        createPortal(
          // Portal ichidagi bosish React bo'yicha ota oynaga ko'tarilmasin.
          <div ref={panelRef} className="mpk-panel" style={panelStyle} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
            <div className="mpk-toolbar">
              <input
                autoFocus
                className="mpk-search"
                type="search"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={filtered[activeIndex] ? `${listId}-${filtered[activeIndex].value}` : undefined}
                aria-label={t('multiPicker.search')}
                value={query}
                placeholder={t('multiPicker.search')}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
              />
            </div>
            <ul ref={listRef} id={listId} className="mpk-list" role="listbox">
              {filtered.length === 0 && <li className="mpk-empty">{t('multiPicker.noResults')}</li>}
              {filtered.map((o, i) => (
                <li
                  key={o.value}
                  id={`${listId}-${o.value}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={`mpk-item${i === activeIndex ? ' spk-item--active' : ''}`}
                  title={o.label}
                  onClick={() => pick(o)}
                >
                  <span className="mpk-item-label">{o.label}</span>
                </li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
