export interface PaymentFilters {
  branch: number | null;
  group: number | null;
  /** To'lov o'qituvchisi (`teacher_id` / `teacher.id`). */
  teacher: number | null;
  /** `payment_method` kaliti: `cash`, `card`, `click`, ... */
  method: string;
  /** To'lovni qabul qilgan xodim (`cashier.id` / `user_id`). */
  cashier: number | null;
  /** Sana oralig'i boshi (shu kun ham kiradi), `YYYY-MM-DD`. */
  dateFrom: string;
  /** Sana oralig'i oxiri (shu kun ham kiradi), `YYYY-MM-DD`. */
  dateTo: string;
}

export const EMPTY_PAYMENT_FILTERS: PaymentFilters = {
  branch: null,
  group: null,
  teacher: null,
  method: '',
  cashier: null,
  dateFrom: '',
  dateTo: '',
};

/**
 * `usePageState` da avvalgi versiyadan qolgan filtr (bitta `date` maydoni bilan) ham buzilmasin:
 * yetishmayotgan maydonlar bo'sh qiymat bilan to'ldiriladi, eski `date` esa bir kunlik oraliqqa aylanadi.
 */
export function normalizePaymentFilters(raw: Partial<PaymentFilters> & { date?: string }): PaymentFilters {
  const { date, ...rest } = raw ?? {};
  const next: PaymentFilters = { ...EMPTY_PAYMENT_FILTERS, ...rest };
  if (date && !next.dateFrom && !next.dateTo) {
    next.dateFrom = date;
    next.dateTo = date;
  }
  return next;
}

/**
 * `YYYY-MM-DD` ko'rinishidagi kun oraliqqa tushadimi (ikkala chegara ham kiradi).
 * Chegaralar teskari kiritilsa (dan > gacha) ham to'g'ri ishlaydi.
 */
export function isDateInRange(dateKey: string, from: string, to: string): boolean {
  if (!from && !to) return true;
  if (!dateKey) return false;
  const [lo, hi] = from && to && from > to ? [to, from] : [from, to];
  if (lo && dateKey < lo) return false;
  if (hi && dateKey > hi) return false;
  return true;
}

/**
 * Xodim filialda ishlaydimi: o'qituvchilarda faol shartnomasi bor filiallar (`contract_branch_ids`) hisobga olinadi,
 * ular kelmasa — `branch_id`. Filiali umuman kelmagan yozuv ro'yxatdan tushib qolmaydi.
 */
export function worksInBranch(
  item: { branch_id?: number | null; contract_branch_ids?: number[] },
  branch: number | null,
): boolean {
  if (!branch) return true;
  const ids = Array.isArray(item.contract_branch_ids) ? item.contract_branch_ids : [];
  if (ids.length) return ids.some((id) => Number(id) === branch);
  return item.branch_id == null || Number(item.branch_id) === branch;
}

export function countPaymentFilters(f: PaymentFilters): number {
  return (
    (f.branch ? 1 : 0) +
    (f.group ? 1 : 0) +
    (f.teacher ? 1 : 0) +
    (f.method ? 1 : 0) +
    (f.cashier ? 1 : 0) +
    (f.dateFrom || f.dateTo ? 1 : 0)
  );
}
