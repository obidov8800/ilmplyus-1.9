import { fetchAllPages } from './fetchAllPages';

/**
 * Bir nechta sahifada ishlatiladigan og'ir ro'yxatlar — YAGONA kalit va so'rov (1.9, audit 2.3).
 *
 * Ilgari bir xil ro'yxat har sahifada boshqa nom bilan saqlanardi (`['lids','all']`, `['lids-simple']`,
 * `['dash-lids']`, `['payments','all']`, `['dash-payments']`…) — sahifadan sahifaga o'tganda o'sha ma'lumot
 * qayta-qayta yuklanardi. Endi hammasi shu kalitlardan foydalanadi: biri yuklagani boshqasiga keshdan beriladi.
 * Kalitlar `main.tsx` dagi `HEAVY_LIST_KEYS` da (5 daqiqalik kesh).
 *
 * Dashboard kabi boshqa shakl kerak bo'lgan joylar `queryClient.fetchQuery({ queryKey, queryFn, staleTime })`
 * bilan shu ro'yxatni olib, o'zi o'raydi (`{ list, total }`).
 */
export const SHARED_LIST_STALE = 5 * 60 * 1000;

/** Barcha lidlar (xom massiv). */
export const ALL_LIDS_KEY = ['lids', 'all'] as const;
export const fetchAllLidsList = <T = unknown>() => fetchAllPages<T>('/lids', { per_page: 500 });

/** Barcha to'lovlar (xom massiv). */
export const ALL_PAYMENTS_KEY = ['payments', 'all'] as const;
export const fetchAllPaymentsList = <T = unknown>() => fetchAllPages<T>('/payments', { per_page: 500 });

/** Barcha chiqimlar (xom massiv). `['expenses']` — Chiqimlar sahifasining mavjud kaliti (invalidatsiyalar shunga). */
export const ALL_EXPENSES_KEY = ['expenses'] as const;
export const fetchAllExpensesList = <T = unknown>() => fetchAllPages<T>('/expenses', { per_page: 500 });
