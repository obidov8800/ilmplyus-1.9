/*
 * O'quvchini muzlatish davrlari. Ikkala ilovada BIR XIL fayl (xodim: O'quvchilar + O'quvchi davomati; admin: O'quvchilar).
 *
 * Bitta davr: `from` — muzlatilgan BIRINCHI kun (shu kundan davomat belgilanmaydi), `until` — muzlatishdan chiqarilgan,
 * ya'ni o'quvchi yana aktiv bo'lgan BIRINCHI kun (shu kundan davomat yana belgilanadi); `until = null` — hali muzlatilgan.
 *
 * 2026-12-15 dan backend holatni GURUH bo'yicha beradi: jurnal qatorida `status`/`membership_status` + `status_date`.
 *
 * Eski shakl (BACKEND-1.8.md, «O'quvchini muzlatish sanasi»): o'quvchi yozuvida `freezes: [{ frozen_from, active_from }]`
 * (tarix — o'tgan oylar ham to'g'ri chiqadi) yoki faqat oxirgi davr: `frozen_from` + `active_from`. Holat «frozen», lekin
 * sana kelmasa (backend hali yangilanmagan) — davr «bugundan» deb olinadi: o'tgan kunlar o'zgarmaydi, bugundan boshlab va
 * keyingi oylarda davomat belgilanmaydi.
 */

export interface FreezePeriod {
  /** Muzlatilgan birinchi kun (`YYYY-MM-DD`); `null` — sana noma'lum (bugundan deb hisoblanadi). */
  from: string | null;
  /** Yana aktiv bo'lgan birinchi kun (`YYYY-MM-DD`); `null` — hali muzlatilgan. */
  until: string | null;
}

type Loose = Record<string, unknown> | null | undefined;

/** Javobdagi shu kalitlardan biri bo'lsa — backend muzlatish sanasini biladi. */
export const FREEZE_KEYS = ['freezes', 'freeze_periods', 'frozen_periods', 'frozen_from', 'frozen_at', 'active_from', 'unfrozen_at'];

const dayOf = (value: unknown): string | null =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;

export const isFrozenStatus = (status: unknown) => String(status ?? '').trim().toLowerCase() === 'frozen';

export const hasFreezeInfo = (record: Loose) => !!record && FREEZE_KEYS.some((key) => key in record);

/** O'quvchi yozuvidan muzlatish davrlari (sana bo'yicha tartiblangan). */
export function freezePeriodsOf(student: Loose): FreezePeriod[] {
  if (!student) return [];
  const list = student.freezes ?? student.freeze_periods ?? student.frozen_periods;
  if (Array.isArray(list)) {
    const periods = list
      .map((item) => {
        const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const from = dayOf(o.frozen_from ?? o.from ?? o.start_date);
        const until = dayOf(o.active_from ?? o.until ?? o.unfrozen_at ?? o.end_date);
        return { from, until: from && until && until > from ? until : null };
      })
      .filter((p): p is { from: string; until: string | null } => !!p.from)
      .sort((a, b) => a.from.localeCompare(b.from));
    if (periods.length) return periods;
  }
  const from = dayOf(student.frozen_from ?? student.frozen_at);
  const until = dayOf(student.active_from ?? student.unfrozen_at);
  // `active_from` muzlatishdan OLDINGI sana bo'lsa — bu eski chiqarish, hozirgi muzlatish hali davom etmoqda.
  if (from) return [{ from, until: until && until > from ? until : null }];
  // Guruhdagi holat (backend 2026-12-15 dan, `api/groupStatus.ts`): jurnal qatorida `status` (oddiy guruh) yoki
  // `membership_status` (bog'cha) = «frozen» va `status_date` — shu guruhda qaysi sanadan muzlatilgan. Muddati yo'q
  // (qo'lda qaytariladi). Muzlatishdan qaytgan o'quvchida avvalgi davr sanasi kelmaydi — o'sha kunlarni backend
  // o'zi rad etadi (422).
  if (isFrozenStatus(student.membership_status ?? student.status)) {
    return [{ from: dayOf(student.status_date), until: null }];
  }
  return [];
}

const startOf = (p: FreezePeriod, today: string) => p.from ?? today;

/** Shu kuni o'quvchi muzlatilganmi. */
export const isFrozenOn = (periods: FreezePeriod[], date: string, today: string) =>
  periods.some((p) => startOf(p, today) <= date && (!p.until || date < p.until));

/** Butun oy (`monthStart`…`monthEnd`) muzlatilganmi — bunday oyda o'quvchi davomat ro'yxatida chiqmaydi. */
export const isRangeFrozen = (periods: FreezePeriod[], rangeStart: string, rangeEnd: string, today: string) =>
  periods.some((p) => startOf(p, today) <= rangeStart && (!p.until || p.until > rangeEnd));

/**
 * Bugungi holat: `frozen` — hozir muzlatilgan (davri bilan), `scheduled` — kelgusi sanadan muzlatiladi, `null` — yo'q.
 */
export function freezeStateOf(
  periods: FreezePeriod[],
  today: string,
): { state: 'frozen' | 'scheduled'; period: FreezePeriod } | null {
  const now = periods.find((p) => startOf(p, today) <= today && (!p.until || today < p.until));
  if (now) return { state: 'frozen', period: now };
  const next = periods.find((p) => p.from && p.from > today);
  return next ? { state: 'scheduled', period: next } : null;
}
