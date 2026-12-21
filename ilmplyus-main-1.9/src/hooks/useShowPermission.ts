import { useQuery } from '@tanstack/react-query';
import { API } from '../api/api';
import { usePermission } from './usePermission';

/**
 * «Ko'rish» (show) ruxsati — bitta yozuvning to'liq ma'lumotini ochish (ko'z tugmasi, ism bosilganda oyna).
 *
 * B-23 qoidasi (1.9, audit 1): ba'zi bo'limlarning `<modul>.show` ruxsati bazada UMUMAN yo'q (moliya, ish haqi,
 * kassa, vazifalar…). Bunday bo'limda `show` talab qilinsa, tugma hech kimga chiqmay qolardi. Shuning uchun:
 *   - bazada `<modul>.show` bor bo'lsa — faqat u tekshiriladi;
 *   - bazada yo'q bo'lsa yoki ruxsatlar ro'yxati kelmasa — `<modul>.view` (avvalgi holat, hech kim yo'qotmaydi).
 * Backend `show` ni qo'shsa, kod o'zgartirilmasdan o'zi ishlab ketadi.
 *
 * Bazadagi ruxsat nomlari `/options/permissions` dan (tanlov ro'yxati, `lookups.view`) bir marta olinadi — faqat
 * `show` i yo'q, lekin `view` i bor foydalanuvchida (admin va `show` i borlarda so'rov ketmaydi).
 */
const fetchPermissionNames = async (): Promise<Set<string>> => {
  const { data } = await API.get('/options/permissions', { silentError: true, skip403Toast: true } as object);
  const rows: { label?: string; name?: string }[] = Array.isArray(data) ? data : (data?.data ?? []);
  return new Set(rows.map((row) => String(row.name ?? row.label ?? '')).filter(Boolean));
};

export interface ShowPermissionState {
  /** Bitta yozuvni ochish mumkinmi. */
  allowed: boolean;
  /** Bazadagi ruxsat nomlari hali kelmagan — marshrut guard'lari shu paytda kutadi (sahifa ochilib-yopilmasin). */
  pending: boolean;
}

/** `useShowPermission` ning to'liq holati — marshrut guard'lari uchun (`pending` da yo'naltirmasdan kutadi). */
export const useShowPermissionState = (module: string): ShowPermissionState => {
  const canShow = usePermission(`${module}.show`);
  const canView = usePermission(`${module}.view`);
  const needNames = !!module && !canShow && canView;
  const { data: names, isError } = useQuery({
    queryKey: ['permission-names'],
    queryFn: fetchPermissionNames,
    enabled: needNames,
    staleTime: 30 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    retry: false,
    meta: { noAutoSync: true },
  });
  if (!module || canShow) return { allowed: true, pending: false };
  if (!canView) return { allowed: false, pending: false };
  // Ro'yxat kelmaguncha yashiramiz: `show` i olib qo'yilgan odamga tugma bir lahza ko'rinib, yo'qolmasin.
  if (!names && !isError) return { allowed: false, pending: true };
  // `show` bazada bor (ro'yxatda bor) — demak bu foydalanuvchiga berilmagan. Ro'yxat kelmasa (xato) — `view`.
  if (names && names.has(`${module}.show`)) return { allowed: false, pending: false };
  return { allowed: true, pending: false };
};

export const useShowPermission = (module: string): boolean => useShowPermissionState(module).allowed;
