import { API, type SilentForbiddenConfig } from '@/api/api';
import { safeList, type RawList } from '@/api/normalize';
import { fetchAllPages } from '@/api/fetchAllPages';
import type { Group, Room, Employee, GroupStudent } from '@/types/group.types';
import type { Lid } from '@/types/lid.types';
import type { Student } from '@/types/studentsAttendance.types';
import type { Payment } from '@/types/payment.types';
import type { Expense } from '@/types/expense.types';
import { collapseCallLegs, type CallRecord } from '@/pages/ip-telephone/callRecord';
import { fetchAttendanceRange } from '@/pages/attendance/attendancePunches';
import { dateToIso, toTashkentDate } from '@/utils/date';
import { queryClient } from '@/main';
import {
  ALL_EXPENSES_KEY,
  ALL_LIDS_KEY,
  ALL_PAYMENTS_KEY,
  SHARED_LIST_STALE,
  fetchAllExpensesList,
  fetchAllLidsList,
  fetchAllPaymentsList,
} from '@/api/sharedLists';

/**
 * B-9 (dashboard ma'lumotini backend tayyorlab berishi) bajarilgunicha `false`. Mavjud
 * ma'lumotdan hisoblab bo'lmaydigan ko'rsatkichlar (masalan, «oxirgi 5 oy» ball
 * dinamikasi — panel faqat joriy oy davomatini oladi) soxta 0 o'rniga izoh bilan
 * yashiriladi. B-9 kelganda `true` qilinadi va o'sha bloklar yangi manbaga ulanadi
 * (1.9, audit 3.18).
 */
export const DASHBOARD_B9_READY = false;

// ── Dashboard settings ────────────────────────────────────────────────────
/** Panel "maqsadlar" (progress barlar) — admin sozlamalaridan. */
export interface DashboardGoals {
  /** Davr uchun shartnoma (o'quvchi) maqsadi. */
  shartnoma: number;
  /** Davr uchun tushum maqsadi, MLN so'mda. */
  tushum_mln: number;
  /** Maqbul retention (%) — pastida chiziq qizil bo'ladi. */
  retention: number;
}

export const DEFAULT_GOALS: DashboardGoals = {
  shartnoma: 400,
  tushum_mln: 500,
  retention: 90,
};

export interface DashboardSettings {
  tabNames: Record<string, string>;
  roleVisibility: Record<string, string[]>;
  features: string[];
  pagePermissions?: Record<string, string[]>;
  goals?: Partial<DashboardGoals>;
  /**
   * `rol -> ko'rsatiladigan vidjet id'lari`. Rol bu yerda yo'q bo'lsa — unga
   * barcha vidjetlar ochiq (sozlanmagan holat mavjud xatti-harakatni buzmasin).
   *
   * Vidjet ruxsatlari backenddagi `/permissions` jadvaliga qo'shilmaydi: u
   * ro'yxat migratsiya bilan seed qilingan va frontenddan yangi nom qo'shib
   * bo'lmaydi. Shu sabab ular `roleVisibility` va `pagePermissions` kabi shu
   * erkin hujjat ichida saqlanadi — backendga o'zgartirish kerak emas.
   */
  widgetVisibility?: Record<string, string[]>;
}

export async function fetchDashboardSettings(): Promise<DashboardSettings> {
  const { data } = await API.get<DashboardSettings>('/dashboard-settings');
  return {
    tabNames: data.tabNames ?? {},
    roleVisibility: data.roleVisibility ?? {},
    features: Array.isArray(data.features) ? data.features : [],
    pagePermissions: data.pagePermissions ?? {},
    goals: data.goals ?? {},
    widgetVisibility: data.widgetVisibility ?? {},
  };
}

export async function saveDashboardSettings(settings: DashboardSettings): Promise<void> {
  await API.put('/dashboard-settings', settings);
}

export interface AttendanceRecord {
  id?: number;
  employee_id?: number;
  user_id?: number;
  student_id?: number;
  date?: string;
  created_at?: string;
  /**
   * Xodim davomatida (`/attendances`) — har Face ID o'tishi alohida hodisa va status
   * MASSIV (`['late']`); o'quvchi davomatida — bitta satr. Ikkalasi ham shu yerda.
   */
  status?: string | string[] | null;
  score?: number | null;
}

/** Kunlik holat — xodim matritsasi va o'quvchi davomati uchun umumiy. */
export type AttendanceDayStatus = 'present' | 'late' | 'absent' | 'reason';

/** Bir kunda bir nechta status uchrasa — eng «og'iri» olinadi (davomat sahifasidagi tartib). */
const DAY_STATUS_PRIORITY: AttendanceDayStatus[] = ['absent', 'reason', 'late', 'present'];

/**
 * Yozuv(lar) statusini kunlik holatga keltiradi. Ilgari `status === 'present'` deb
 * solishtirilardi, `/attendances` esa massiv (`['present']`) va «sababli»ni `excused`
 * deb qaytaradi — shu sabab xodim davomati doim 0% chiqardi (1.9, audit 3.18).
 */
export function attendanceDayStatus(
  statuses: (string | string[] | null | undefined)[],
): AttendanceDayStatus | null {
  let best: AttendanceDayStatus | null = null;
  for (const raw of statuses) {
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      const status = value === 'excused' ? 'reason' : value;
      const idx = DAY_STATUS_PRIORITY.indexOf(status as AttendanceDayStatus);
      if (idx === -1) continue;
      if (best === null || idx < DAY_STATUS_PRIORITY.indexOf(best)) best = DAY_STATUS_PRIORITY[idx];
    }
  }
  return best;
}

/** Yozuvning kuni (`YYYY-MM-DD`, Toshkent vaqtida). */
export function attendanceRecordDate(record: AttendanceRecord): string {
  return toTashkentDate(record.date ?? record.created_at);
}

/** To'lov / xarajat sanasi — «Moliya» tabidagi bilan bir xil maydonlar (1.9, audit 3.18). */
export function paymentDateOf(p: Payment): string | undefined {
  return p.paid_at || p.payment_date || p.created_at;
}
export function expenseDateOf(e: Expense): string | undefined {
  return (e as Expense & { expense_date?: string | null }).expense_date || e.created_at;
}

// ── Students ──────────────────────────────────────────────────────────────────
// TO'LIQ ma'lumot: ilgari `per_page: 500` bilan kesilardi — 500+ o'quvchida
// analitika xato bo'lardi. `fetchAllPages` barcha sahifani yig'adi (cheklovsiz,
// ichki himoya: ~25 000 qator).
export async function fetchStudentsData() {
  const list = await fetchAllPages<Student>('/students', { per_page: 500 });
  return { list, total: list.length };
}

// ── Groups ────────────────────────────────────────────────────────────────────
// `/groups` javobi `{ data }` — sahifalash meta'siz, ya'ni `fetchAllPages` faqat
// 1-sahifani oladi. Shuning uchun `limit`/`per_page` yuqori qo'yiladi — endpoint
// hammasini bitta javobda qaytaradi (yoki cheklovni e'tiborsiz qoldiradi).
export async function fetchGroupsData() {
  const list = await fetchAllPages<Group>('/groups', { per_page: 5000, limit: 5000 });
  return { list, total: list.length };
}

// ── Group students ─────────────────────────────────────────────────────────────
/**
 * «O'quvchilar» tabi har guruh uchun alohida so'rov yuboradi (120 tagacha). Ilgari hammasi BIR VAQTDA ketardi —
 * brauzer ulanishlari band bo'lib, boshqa so'rovlar ham kutib qolardi. Endi bir vaqtda ko'pi bilan shuncha
 * (qolganlari navbatda turadi) (1.9, audit 2.1).
 */
const GROUP_STUDENTS_CONCURRENCY = 4;
let groupStudentsActive = 0;
const groupStudentsWaiting: (() => void)[] = [];

async function withGroupStudentsSlot<T>(task: () => Promise<T>): Promise<T> {
  // Bo'sh joy bo'lsa — darhol; aks holda tugagan so'rov joyini shu navbatdagiga o'zi beradi (hisob o'zgarmaydi).
  if (groupStudentsActive < GROUP_STUDENTS_CONCURRENCY) groupStudentsActive += 1;
  else await new Promise<void>((resolve) => groupStudentsWaiting.push(resolve));
  try {
    return await task();
  } finally {
    const next = groupStudentsWaiting.shift();
    if (next) next();
    else groupStudentsActive -= 1;
  }
}

// Endpoint `{ group, students: [...] }` qaytaradi (`groups.service.ts` dagi bilan bir xil). Ilgari faqat
// `data` o'qilardi — ro'yxat doim bo'sh bo'lib, «o'rtacha ball» 0% va «top o'quvchilar» bo'sh chiqardi
// (1.9, audit 3.18).
export async function fetchGroupStudents(groupId: number): Promise<GroupStudent[]> {
  const { data } = await withGroupStudentsSlot(() =>
    API.get<{ students?: GroupStudent[] } | RawList<GroupStudent>>(`/groups/${groupId}/students`),
  );
  const list = (data as { students?: GroupStudent[] } | null)?.students;
  return Array.isArray(list) ? list : safeList<GroupStudent>(data as RawList<GroupStudent>);
}

// ── Rooms ─────────────────────────────────────────────────────────────────────
export async function fetchRoomsData(): Promise<Room[]> {
  const { data } = await API.get<RawList<Room>>('/rooms');
  return safeList<Room>(data);
}

// ── Employees ─────────────────────────────────────────────────────────────────
export async function fetchEmployeesData(): Promise<Employee[]> {
  const { data } = await API.get<RawList<Employee>>('/employees');
  return safeList<Employee>(data);
}

// ── Payments ──────────────────────────────────────────────────────────────────
// To'lovlar, chiqimlar va lidlar — sahifalar bilan UMUMIY keshdan (`api/sharedLists`): ilgari panel ularni
// o'z kalitlari bilan (`['dash-payments']`...) qayta yuklardi. Ro'yxat keshda yangi bo'lsa so'rov ketmaydi;
// panel faqat uni `{ list, total }` ga o'raydi (1.9, audit 2.3).
export async function fetchPaymentsData() {
  const list = await queryClient.fetchQuery({
    queryKey: ALL_PAYMENTS_KEY,
    queryFn: () => fetchAllPaymentsList<Payment>(),
    staleTime: SHARED_LIST_STALE,
  });
  return { list, total: list.length };
}

// ── Expenses ──────────────────────────────────────────────────────────────────
export async function fetchExpensesData() {
  const list = await queryClient.fetchQuery({
    queryKey: ALL_EXPENSES_KEY,
    queryFn: () => fetchAllExpensesList<Expense>(),
    staleTime: SHARED_LIST_STALE,
  });
  return { list, total: list.length };
}

// ── Lids ──────────────────────────────────────────────────────────────────────
export async function fetchLidsData() {
  const list = await queryClient.fetchQuery({
    queryKey: ALL_LIDS_KEY,
    queryFn: () => fetchAllLidsList<Lid>(),
    staleTime: SHARED_LIST_STALE,
  });
  /*
   * BACKEND BUG (aniqlangan 2026-09-22, `pages/lid/lid.service.ts`da
   * tuzatilgan): `GET /lids` `status`ni RAQAM emas, MATN qaytaradi (`"1"`,
   * TS tipi `LidStatus` esa raqam union'i deb e'lon qiladi) — natijada har
   * qanday `l.status === LID_STATUS.X` qattiq taqqoslash jimgina hech qachon
   * mos kelmaydi. Bu funksiya `lid.service.ts`dan EMAS, `fetchAllPages`dan
   * TO'G'RIDAN-TO'G'RI o'qigani uchun o'sha tuzatish bu yerga tegmaydi —
   * shu sabab shu yerda ALOHIDA qo'llanadi. Ta'sirlangan joylar:
   * `widgets/SotuvMetrics.tsx` (dashboard "Sotuv" tabining onlayn/oflayn/
   * kelmoqchi/keldi/... statistikasi — bu tuzatishgacha jimgina noto'g'ri
   * chiqardi) va `notifications/index.tsx` (yangi onlayn lid bildirishnomasi).
   */
  const normalized = list.map((l) =>
    typeof l.status === 'string' ? { ...l, status: Number(l.status) as Lid['status'] } : l,
  );
  return { list: normalized, total: normalized.length };
}

// ── IP telefon (tashqi PBX — `mainoffice.uz:8181`, asosiy backend EMAS) ───────
// Qo'ng'iroqlar tarixi asosiy API'dan emas, PBX'dan to'g'ridan-to'g'ri `fetch`
// bilan olinadi (auth header yo'q — `ip-telephone/index.tsx` ham shunday qiladi).
const PBX_BASE = 'https://mainoffice.uz:8181';

/**
 * PBX har bir qo'ng'iroq uchun bir nechta CDR qatorini (oyoqni) qaytaradi —
 * ularni birlashtirmay sanash qo'ng'iroqlar sonini ham, "javob berilgan"
 * ulushini ham buzardi. Shu sabab statistika `collapseCallLegs` natijasidan
 * (bitta qo'ng'iroq = bitta yozuv) hisoblanadi. `limit` — xom CDR qatorlari soni.
 */
export async function fetchCallHistory(limit = 1500): Promise<CallRecord[]> {
  try {
    const res = await fetch(`${PBX_BASE}/api/v1/history?limit=${limit}`);
    const json = (await res.json()) as { data?: CallRecord[] };
    return Array.isArray(json?.data) ? collapseCallLegs(json.data) : [];
  } catch {
    return [];
  }
}

export interface IpTelefonOperatorLite {
  id: number;
  login: string | number;
  name?: string | null;
  branch_id?: number | null;
  branch?: { id?: number | null } | null;
  /** Operator — endi `users` yozuvi (4 maydon: id, full_name, username, phone); xodim (`employee`) obyekti yo'q. */
  user?: { id?: number; full_name?: string } | null;
}

export async function fetchIpTelefonOperators(): Promise<IpTelefonOperatorLite[]> {
  try {
    const { data } = await API.get<unknown>('/ip-telefon-operators');
    if (Array.isArray(data)) return data as IpTelefonOperatorLite[];
    const inner = (data as { data?: unknown })?.data;
    return Array.isArray(inner) ? (inner as IpTelefonOperatorLite[]) : [];
  } catch {
    return [];
  }
}

// ── Student contracts ─────────────────────────────────────────────────────────
export async function fetchStudentContractsTotal(): Promise<number> {
  const { data } = await API.get<{ total?: number; data?: unknown[] }>('/student-contracts', {
    params: { page: 1, per_page: 1 },
  });
  if (typeof data?.total === 'number') return data.total;
  if (Array.isArray(data)) return (data as unknown[]).length;
  return 0;
}

// ── Employee attendances ──────────────────────────────────────────────────────
/**
 * Xodimlar tabi oralig'i: joriy oyning 1-kuni (yoki undan oldin bo'lsa — haftaning
 * dushanbasi) dan bugungacha. Ilgari `from`/`to`siz so'ralardi; davomat sahifasi esa
 * doim oraliq bilan so'raydi (1.9, audit 3.18).
 */
export function staffAttendanceRange(now = new Date()): { from: string; to: string } {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return { from: dateToIso(monday < monthStart ? monday : monthStart), to: dateToIso(now) };
}

export async function fetchAttendancesData(from: string, to: string): Promise<AttendanceRecord[]> {
  return fetchAttendanceRange<AttendanceRecord>(from, to);
}

// ── Student monthly attendance ─────────────────────────────────────────────────
export async function fetchMonthlyAttendance(): Promise<Record<string, AttendanceRecord[]>> {
  // Fon vidjeti so'rovi: «o'z guruhlari» qamrovidagi rolda (o'qituvchi) backend guruhsiz so'rovni 403 bilan rad
  // etadi («Bu guruh sizga biriktirilmagan.») — vidjet bo'sh qoladi, lekin «Ruxsat yo'q» bildirishnomasi chiqmaydi.
  const { data } = await API.get<Record<string, AttendanceRecord[]>>('/student_attendance/monthly', {
    skip403Toast: true,
  } as SilentForbiddenConfig);
  if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  return {};
}

// ── Aggregation helpers ───────────────────────────────────────────────────────

const MONTH_NAMES = [
  'Yan',
  'Fev',
  'Mar',
  'Apr',
  'May',
  'Iyun',
  'Iyul',
  'Avg',
  'Sen',
  'Okt',
  'Noy',
  'Dek',
];

interface MonthEntry {
  key: string;
  month: string;
  tushum: number;
  xarajat: number;
}

export function aggregateByMonth(
  payments: Payment[],
  expenses: Expense[],
): { month: string; tushum: number; xarajat: number }[] {
  const now = new Date();
  const months: MonthEntry[] = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${d.getMonth()}`,
      month: MONTH_NAMES[d.getMonth()] ?? '',
      tushum: 0,
      xarajat: 0,
    });
  }

  // Sana — «Moliya» tabidagi bilan bir xil (`expense_date`, `payment_date`): ilgari xarajat
  // `created_at` bo'yicha olinib, bir oyning xarajati ikki tabda har xil chiqardi (1.9, audit 3.18).
  payments.forEach((p) => {
    const d = new Date(paymentDateOf(p) || '');
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    const entry = months.find((r) => r.key === key);
    if (entry) entry.tushum += Number(p.amount) / 1_000_000;
  });

  expenses.forEach((e) => {
    const d = new Date(expenseDateOf(e) || '');
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    const entry = months.find((r) => r.key === key);
    if (entry) entry.xarajat += Number(e.amount) / 1_000_000;
  });

  return months.map(({ month, tushum, xarajat }) => ({
    month,
    tushum: parseFloat(tushum.toFixed(1)),
    xarajat: parseFloat(xarajat.toFixed(1)),
  }));
}

/**
 * `/student_attendance/monthly` kalitlari — SANA emas, `student_id` (`{ "12": [{ date, status }] }`).
 * Ilgari kalit sana deb olinib, hafta kunlari hech qachon topilmasdi va davomat doim 0 chiqardi.
 * Endi barcha yozuvlar o'z `date`i bo'yicha kunlarga yig'iladi; yozuvi yo'q kun — `null`
 * (soxta 0% emas) (1.9, audit 3.18).
 */
export function weeklyAttendanceByDay(
  monthlyData: Record<string, AttendanceRecord[]>,
): { day: string; pct: number | null }[] {
  const days = ['Dush', 'Sesh', 'Chor', 'Pay', 'Juma', 'Shan'];
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));

  const byDate = new Map<string, { present: number; total: number }>();
  Object.entries(monthlyData).forEach(([key, records]) => {
    // Eski shakl (kalit — sana) ham buzilmasin: yozuvda sana bo'lmasa kalit olinadi.
    const keyDate = /^\d{4}-\d{2}-\d{2}/.test(key) ? key : undefined;
    (Array.isArray(records) ? records : []).forEach((r) => {
      const status = attendanceDayStatus([r.status]);
      if (!status) return;
      const date = toTashkentDate(r.date ?? keyDate ?? r.created_at);
      if (!date) return;
      const agg = byDate.get(date) ?? { present: 0, total: 0 };
      agg.total += 1;
      if (status === 'present' || status === 'late') agg.present += 1;
      byDate.set(date, agg);
    });
  });

  return days.map((day, i) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + i);
    const agg = byDate.get(dateToIso(date));
    if (!agg || !agg.total) return { day, pct: null };
    return { day, pct: Math.round((agg.present / agg.total) * 100) };
  });
}
