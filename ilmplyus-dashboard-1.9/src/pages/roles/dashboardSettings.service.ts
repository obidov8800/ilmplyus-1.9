import { API } from '@/api/api';

/**
 * `/dashboard-settings` — rollar bo'yicha erkin sozlamalar hujjati (backendda bitta JSON).
 *
 * Admin panelda dashboard sahifasi YO'Q (olib tashlangan), lekin shu hujjat hanuz ishlatiladi:
 *  • `pagePermissions` / `features` — backend `/permissions` jadvaliga qo'shib bo'lmaydigan "virtual"
 *    sahifa ruxsatlari (masalan IP-telefoniya): yon panel (`Aside`) va marshrutlar (`usePermission`)
 *    shu yerdan o'qiydi;
 *  • `roleVisibility` / `tabNames` / `widgetVisibility` — foydalanuvchi (staff) ilovasidagi dashboard
 *    bo'limlari va vidjetlarining rollar bo'yicha ko'rinishi: ularni «Rollar» sahifasi boshqaradi.
 */

/** Foydalanuvchi (staff) ilovasi dashboardining bo'limlari — Rollar sahifasida ko'rinish sozlanadi. */
export type MainTab = 'umumiy' | 'sotuv' | 'oquvchi' | 'oqituvchi' | 'moliya';

export const ALL_TABS: MainTab[] = ['umumiy', 'sotuv', 'oquvchi', 'oqituvchi', 'moliya'];

export interface DashboardSettings {
  tabNames: Record<string, string>;
  roleVisibility: Record<string, string[]>;
  pagePermissions: Record<string, string[]>;
  features?: string[];
  /**
   * `rol -> ko'rsatiladigan vidjet id'lari`. Rol bu yerda yo'q bo'lsa — o'sha rolga barcha vidjetlar
   * ochiq. Vidjet ruxsatlari backenddagi `/permissions` jadvaliga qo'shilmaydi (u ro'yxat migratsiya
   * bilan seed qilingan), shu sabab ular shu erkin hujjat ichida saqlanadi.
   */
  widgetVisibility?: Record<string, string[]>;
}

function normalizeDashboardSettings(data: Partial<DashboardSettings> | null | undefined): DashboardSettings {
  return {
    tabNames: data?.tabNames ?? {},
    roleVisibility: data?.roleVisibility ?? {},
    pagePermissions: data?.pagePermissions ?? {},
    features: Array.isArray(data?.features) ? data.features : [],
    widgetVisibility: data?.widgetVisibility ?? {},
  };
}

export async function fetchDashboardSettings(): Promise<DashboardSettings> {
  const { data } = await API.get<DashboardSettings>('/dashboard-settings');
  return normalizeDashboardSettings(data);
}

/**
 * Hujjatning FAQAT berilgan qismlarini yangilaydi (1.9, audit 3.2). Backend hujjatni butunligicha almashtiradi
 * (PUT), shuning uchun avval serverdagi to'liq hujjat o'qiladi va qolgan qismlari (vidjetlar ko'rinishi,
 * dashboard maqsadlari, `features` va hokazo — shu jumladan bu yerda ta'riflanmaganlari ham) o'zgarmay
 * qaytariladi. Ilgari istalgan rol saqlansa vidjet sozlamalari, rol nomi o'zgarsa IP-telefoniya (`features`)
 * hammada o'chib ketardi. Qaytaradi: saqlangan hujjat (keshga yozish uchun).
 */
export async function saveDashboardSettings(patch: Partial<DashboardSettings>): Promise<DashboardSettings> {
  const { data: current } = await API.get<Record<string, unknown>>('/dashboard-settings');
  const merged = { ...(current && typeof current === 'object' ? current : {}), ...patch };
  await API.put('/dashboard-settings', merged);
  return normalizeDashboardSettings(merged as Partial<DashboardSettings>);
}
