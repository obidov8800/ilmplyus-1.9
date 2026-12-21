import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * `useState` bilan bir xil, lekin qiymat BRAUZER TARIXINING SHU QADAMIGA bog'lab saqlanadi.
 *
 * Muammo: ro'yxat sahifasida filtr/qidiruv/sahifa tanlab, biror yozuvni ochib, so'ng «Orqaga» bosilsa
 * sahifa qaytadan yaratilib, oddiy `useState` boshlang'ich qiymatga qaytardi — filtr yo'qolardi.
 *
 * Yechim: qiymat `sessionStorage` da `location.key` (router har bir tarix qadamiga beradigan noyob kalit)
 * + yo'l + nom bo'yicha saqlanadi:
 *  - «Orqaga»/«Oldinga» — o'sha qadamning kaliti qaytadi → filtr tiklanadi;
 *  - menyudan sahifaga YANGIDAN kirilsa — yangi kalit → toza (boshlang'ich) holat;
 *  - sahifa yangilansa (F5) — kalit `history.state` da qoladi → filtr ham qoladi.
 *
 * `name` — bitta yo'l (pathname) ichida noyob bo'lishi kerak (masalan `'payments.filters'`).
 * Qiymat JSON bo'lishi kerak; `Date` va `Set` ham qo'llab-quvvatlanadi.
 */

const PREFIX = 'pageState:';

const storageKey = (pathname: string, key: string, name: string) => `${PREFIX}${key}:${pathname}:${name}`;

function serialize(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, k, v) {
    const raw = this[k];
    if (raw instanceof Date) return { __date: raw.toISOString() };
    if (raw instanceof Set) return { __set: [...raw] };
    return v;
  });
}

function deserialize(text: string): unknown {
  return JSON.parse(text, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (typeof v.__date === 'string' && Object.keys(v).length === 1) return new Date(v.__date);
      if (Array.isArray(v.__set) && Object.keys(v).length === 1) return new Set(v.__set);
    }
    return v;
  });
}

const NOT_FOUND = Symbol('not-found');

function read(key: string): unknown {
  try {
    const text = sessionStorage.getItem(key);
    return text === null ? NOT_FOUND : deserialize(text);
  } catch {
    return NOT_FOUND;
  }
}

/** Joy tugasa — boshqa tarix qadamlarining eski yozuvlari tozalanib, qayta urinib ko'riladi. */
function write(key: string, value: unknown, currentEntryPrefix: string) {
  let text: string;
  try {
    text = serialize(value);
  } catch {
    return;
  }
  try {
    sessionStorage.setItem(key, text);
  } catch {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k?.startsWith(PREFIX) && !k.startsWith(currentEntryPrefix)) sessionStorage.removeItem(k);
      }
      sessionStorage.setItem(key, text);
    } catch {
      /* saqlab bo'lmadi — sahifa oddiy `useState` kabi ishlayveradi */
    }
  }
}

export function usePageState<T>(name: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const { pathname, key } = useLocation();

  const [value, setValue] = useState<T>(() => {
    const stored = read(storageKey(pathname, key, name));
    if (stored !== NOT_FOUND) return stored as T;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });

  // Har o'zgarishda (va sahifa ichida yangi tarix qadami ochilganda) joriy qadamga yozamiz.
  useEffect(() => {
    write(storageKey(pathname, key, name), value, `${PREFIX}${key}:`);
  }, [pathname, key, name, value]);

  return [value, setValue];
}
