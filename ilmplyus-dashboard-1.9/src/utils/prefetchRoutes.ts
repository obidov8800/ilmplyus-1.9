import { useEffect } from 'react';
import useAuthStore from '../store/useAuthStore';
import { hasPermissionBypass } from './fullAccess';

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
 * `permission` — `App.tsx` dagi o'sha marshrut ruxsati: ruxsati yo'q sahifa oldindan yuklanmaydi (ilgari hammaga
 * hammasi yuklanardi — keraksiz trafik) (1.9, audit 2.5).
 */
const ROUTES: Array<{ load: () => Promise<unknown>; permission: string }> = [
  { load: () => import('../pages/lid'), permission: 'lids.view' },
  { load: () => import('../pages/payments'), permission: 'payments.view' },
  { load: () => import('../pages/groups'), permission: 'groups.view' },
  { load: () => import('../pages/students-attendance'), permission: 'student_attendance.view' },
  { load: () => import('../pages/students-contract'), permission: 'student_contracts.view' },
  { load: () => import('../pages/lesson-schedule'), permission: 'lessons_schedules.view' },
  { load: () => import('../pages/tasks'), permission: 'tasks.view' },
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
  // To'liq ruxsatli foydalanuvchiga hammasi; boshqalarga — rolidagi ruxsat bo'yicha (`usePermission` bilan bir xil).
  const user = useAuthStore((state) => state.user);
  const ready = !!user;
  const bypass = hasPermissionBypass(user);
  const names = new Set((user?.roles ?? []).flatMap((role) => role.permissions?.map((p) => p.name) ?? []));
  const allowedKey = ROUTES.map((route, i) => (bypass || names.has(route.permission) ? i : -1))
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
