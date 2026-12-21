import { useEffect } from 'react';
import useAuthStore from '../store/useAuthStore';
import { STUDENT_ATTENDANCE_VIEW } from './financePermissions';

/**
 * Ko'p ochiladigan sahifalarni brauzer bo'sh turgan paytda oldindan yuklaydi.
 *
 * Sahifalar `lazy` bo'lgani uchun menyudan birinchi marta bosilganda bo'lak
 * (chunk) yuklanishi kerak. Bu yerda ular fon rejimida, foydalanuvchi hali
 * bosmasidan oldin olib qo'yiladi — bosilganda kutish qolmaydi.
 *
 * Import yo'llari `App.tsx` dagilar bilan bir xil faylga ishora qiladi, shuning
 * uchun bir xil bo'lak ishlatiladi va so'rov takrorlanmaydi.
 */
/**
 * `anyOf` — `App.tsx` dagi o'sha marshrut ruxsati: ruxsati yo'q sahifa oldindan yuklanmaydi (ilgari hammaga
 * hammasi yuklanardi — keraksiz trafik) (1.9, audit 2.5).
 */
const ROUTES: Array<{ load: () => Promise<unknown>; anyOf: readonly string[] }> = [
  { load: () => import('../pages/lid'), anyOf: ['lids.view'] },
  { load: () => import('../pages/payments'), anyOf: ['payments.view'] },
  { load: () => import('../pages/students-attendance'), anyOf: STUDENT_ATTENDANCE_VIEW },
  { load: () => import('../pages/students-contract'), anyOf: ['student_contracts.view'] },
  { load: () => import('../pages/lessons'), anyOf: ['lessons.view'] },
  { load: () => import('../pages/tasks'), anyOf: ['tasks.view'] },
];

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
}

/** Tejamkor rejim yoki sekin tarmoqda oldindan yuklash o'chiriladi. */
function shouldPrefetch(): boolean {
  const conn = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  return conn.effectiveType !== 'slow-2g' && conn.effectiveType !== '2g';
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

export function usePrefetchRoutes(enabled: boolean): void {
  // `PermissionRoute` bilan bir xil tekshiruv: ruxsatlar kelgach, faqat ochiladigan sahifalar.
  const permissions = useAuthStore((state) => state.permissions);
  const ready = useAuthStore((state) => state.permissionsLoaded);
  const allowedKey = ROUTES.map((route, i) => (route.anyOf.some((p) => permissions.includes(p)) ? i : -1))
    .filter((i) => i >= 0)
    .join(',');

  useEffect(() => {
    if (!enabled || !ready || !shouldPrefetch()) return;
    const allowed = allowedKey ? allowedKey.split(',').map(Number) : [];

    let cancelled = false;
    const idleWindow = window as IdleWindow;
    const handles: number[] = [];
    const timers: number[] = [];

    // Bittalab yuklanadi — sahifaning o'z so'rovlari bilan tarmoq uchun
    // bellashmasin.
    const runNext = (index: number) => {
      if (cancelled || index >= allowed.length) return;

      const schedule = (cb: () => void) => {
        if (idleWindow.requestIdleCallback) {
          handles.push(idleWindow.requestIdleCallback(cb, { timeout: 4000 }));
        } else {
          timers.push(window.setTimeout(cb, 300));
        }
      };

      schedule(() => {
        if (cancelled) return;
        // Bo'lak yuklanmasa hech narsa buzilmaydi — sahifa ochilganda odatdagidek
        // yuklanadi. Shuning uchun xato jim yutiladi.
        ROUTES[allowed[index]].load()
          .catch(() => {})
          .finally(() => runNext(index + 1));
      });
    };

    // Dastlabki so'rovlar ketib bo'lguncha biroz kutamiz.
    const startTimer = window.setTimeout(() => runNext(0), 1500);
    timers.push(startTimer);

    return () => {
      cancelled = true;
      timers.forEach((id) => window.clearTimeout(id));
      if (idleWindow.cancelIdleCallback) {
        handles.forEach((h) => idleWindow.cancelIdleCallback?.(h));
      }
    };
  }, [enabled, ready, allowedKey]);
}
