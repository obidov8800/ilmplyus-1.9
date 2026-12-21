import type { QueryClient } from '@tanstack/react-query';
import { API } from '@/api/api';
import { fetchAllPages } from '@/api/fetchAllPages';
import { groupStatusKey, leftDateOf, membershipOf, type GroupStatusOverview } from '@/api/groupStatus';
import { toTashkentDate } from '@/utils/date';

/*
 * «O'quvchilar» sahifasi (xodim ilovasi) — admin paneldagi O'quvchilar sahifasining xodim varianti.
 * Ro'yxat — `GET /students` (`students.view`), tahrirlash — `PUT /student-records/{id}` (`students.edit`):
 * shartnoma qayta tuzilmaydi; guruh o'zgarsa joriy shartnoma backendda moslanadi. Xodim ilovasida faqat F.I.Sh,
 * telefon, holat va guruhlar o'zgartiriladi (qo'shish/o'chirish — admin panelda).
 * Holat 2026-12-15 dan har GURUH uchun alohida (`api/groupStatus.ts`, «Guruhdagi holat» oynasi); umumiy `status` ni
 * backend o'zi hisoblaydi — formadan faqat guruhi yo'q o'quvchiga yuboriladi (1.9, guruhdagi holat).
 */

/** Backend `Student` holatlari (STATUS_ACTIVE / FROZEN / DROPPED / GRADUATED) — o'quvchining UMUMIY holati. */
export const STUDENT_STATUSES = ['active', 'frozen', 'dropped', 'graduated'] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export interface StudentGroup {
  id: number;
  name: string;
  branch_id?: number | null;
  course_id?: number | null;
  level_id?: number | null;
  teacher_id?: number | null;
  room_id?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  duration?: number | null;
  max_students?: number | null;
  is_active?: number | boolean | null;
  /** O'quvchining SHU guruhdagi holati — `membershipOf(g)` bilan o'qiladi (1.9, guruhdagi holat). */
  pivot?: { joined_at?: string | null; membership_status?: string | null; status_date?: string | null } | null;
}

export interface Student {
  id: number;
  student_code?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  father_name?: string | null;
  phone?: string | null;
  username?: string | null;
  balance?: string | number | null;
  birth_date?: string | null;
  gender?: string | null;
  branch_id?: number | null;
  /** active / frozen / dropped / graduated (eski yozuvlarda «Aktiv»/«Noaktiv»). */
  status?: string | null;
  is_active?: boolean | number | null;
  is_contract_confirmed?: boolean | number | string | null;
  lid_id?: number | null;
  groups?: StudentGroup[];
  created_at?: string | null;
  updated_at?: string | null;
}

/** `/student-records` guruh yozuvi: `{ group_id }` — shu guruhda bo'ladi; `+ from_group_id` — o'sha guruhdan o'tkaziladi. */
export interface StudentRecordGroup {
  group_id: number;
  from_group_id?: number;
  /** Guruhga qo'shilgan sana (`YYYY-MM-DD`) — faqat bugundan boshqa kun tanlansa; natija `checkJoinDates` da tekshiriladi. */
  joined_at?: string;
}

/** Xodim ilovasida o'zgartiriladigan maydonlar — faqat O'ZGARGANLARI yuboriladi. */
export interface StudentEditPayload {
  first_name?: string;
  last_name?: string;
  father_name?: string;
  phone?: string;
  /**
   * Umumiy holat — FAQAT guruhi yo'q o'quvchiga (`active` / `dropped` / `graduated`). Guruhdagi o'quvchida backend
   * 2+ guruhda 422 qaytaradi va profilni saqlamaydi: holat «Guruhdagi holat» oynasida o'zgartiriladi. Muzlatish
   * sanasi (`status_date`) endi bu yerdan yuborilmaydi (1.9, guruhdagi holat).
   */
  status?: StudentStatus;
  /** O'quvchining TO'LIQ yangi guruhlar ro'yxati; guruh o'zgarmasa yuborilmaydi. */
  groups?: StudentRecordGroup[];
}

export const STUDENTS_QUERY_KEY = ['students', 'staff-list'] as const;

/**
 * Faqat HOZIRGI guruhlar: ko'chirilgan / chiqarilgan / tashlab ketgan / bitirgan a'zolik (`pivot.membership_status`
 * yoki o'tgan `left_at`) javobda kelsa ham hisobga olinmaydi — aks holda o'tkazilgan o'quvchi ikki guruhda ko'rinardi.
 */
const isCurrentGroup = (group: unknown): boolean => {
  const { status } = membershipOf(group);
  if (status && status !== 'active' && status !== 'frozen') return false;
  const left = leftDateOf((group as { pivot?: unknown } | null)?.pivot);
  return !left || left > toTashkentDate(new Date());
};

export const fetchStudents = async () =>
  (await fetchAllPages<Student>('/students', { per_page: 100 })).map((s) =>
    s.groups?.some((g) => !isCurrentGroup(g)) ? { ...s, groups: s.groups.filter(isCurrentGroup) } : s,
  );

export const updateStudentRecord = async (id: number, payload: StudentEditPayload): Promise<RecordResponse> => {
  const { data } = await API.put(`/student-records/${id}`, payload);
  return data;
};

export const isEnabledFlag = (value: unknown) => value === true || value === 1 || value === '1' || value === 'true';

/**
 * O'quvchi holati backend qiymatiga keltiriladi: eski «Aktiv» → active, «Noaktiv» → dropped. Holat kelmasa va
 * `is_active` = true bo'lsa — active; nofaol bo'lsa noma'lum (muzlatilganmi yoki tashlab ketganmi — aniq emas).
 */
export const studentStatusOf = (student: Pick<Student, 'status' | 'is_active'>): StudentStatus | '' => {
  const raw = String(student.status ?? '').trim().toLowerCase();
  if ((STUDENT_STATUSES as readonly string[]).includes(raw)) return raw as StudentStatus;
  if (raw === 'aktiv') return 'active';
  if (raw === 'noaktiv') return 'dropped';
  if (!raw && isEnabledFlag(student.is_active)) return 'active';
  return '';
};

/* ── Backend javobini o'qish ── */

export type RecordResponse =
  | {
      id?: unknown;
      status?: unknown;
      groups?: unknown;
      warnings?: unknown;
      /** Holat o'zgargan bo'lsa — `group-status` javobi (`membership`, `contracts`, `warnings` …), aks holda `null`. */
      status_change?: { warnings?: unknown } | null;
      data?: RecordResponse;
      student?: RecordResponse;
    }
  | undefined;

export const recordOf = (res: RecordResponse) => res?.data ?? res?.student ?? res;

/** Javobdagi o'quvchining HOZIRGI guruhlari (`data.groups`, id ro'yxati); bo'lmasa — `null` (noma'lum). */
export const groupIdsOf = (res: RecordResponse): number[] | null => {
  const list = recordOf(res)?.groups;
  if (!Array.isArray(list)) return null;
  return list
    .filter(isCurrentGroup)
    .map((g) => Number(g && typeof g === 'object' ? (g as { id?: unknown }).id : g))
    .filter((n) => Number.isFinite(n));
};

export const statusOf = (res: RecordResponse): string | undefined => {
  const st = recordOf(res)?.status;
  return typeof st === 'string' ? st : undefined;
};

/** `warnings` ro'yxati — satr yoki `{ message }`. */
const warningList = (list: unknown): string[] =>
  (Array.isArray(list) ? list : [])
    .map((w) =>
      typeof w === 'string' ? w : w && typeof w === 'object' ? String((w as { message?: unknown }).message ?? '') : '',
    )
    .map((w) => w.trim())
    .filter(Boolean);

/**
 * `warnings` — saqlangan, lekin e'tibor kerak (masalan: yangi guruhda narx yo'q). Satr yoki `{ message }`.
 * Holat o'zgargan bo'lsa — `status_change.warnings` ham, takrorlanmasdan (1.9, guruhdagi holat).
 */
export const warningsOf = (res: RecordResponse): string[] => {
  const statusChange = res?.status_change ?? res?.data?.status_change;
  return [...new Set([...warningList(res?.warnings), ...warningList(statusChange?.warnings)])];
};

/**
 * «Guruhdagi holat» oynasi yopilganda: oynadagi (keshdagi) hozirgi guruhlar va umumiy holat ro'yxat qatoridagidan
 * farq qiladimi. Farq qilsa — ro'yxat (va shartnomalar) qayta olinadi; oyna faqat ko'rilgan bo'lsa so'rov ketmaydi.
 * Oyna ma'lumoti kelmagan bo'lsa — `false` (1.9, guruhdagi holat).
 */
export const groupStatusChanged = (
  queryClient: QueryClient,
  student: Pick<Student, 'id' | 'status' | 'is_active' | 'groups'>,
): boolean => {
  const overview = queryClient.getQueryData<GroupStatusOverview>(groupStatusKey(student.id));
  if (!overview) return false;
  const overall = overview.student?.status;
  if (overall && overall !== studentStatusOf(student)) return true;
  const current = overview.memberships.filter((m) => m.is_current);
  const groups = student.groups ?? [];
  if (current.length !== groups.length) return true;
  return current.some((m) => {
    const g = groups.find((x) => Number(x.id) === m.group_id);
    if (!g) return true;
    const { status, date } = membershipOf(g);
    return status !== m.status || (date ?? null) !== (m.status_date ?? null);
  });
};

/**
 * Guruhdagi holat o'zgargandan keyin yangilanadigan keshlar: o'quvchilar (ro'yxat, filtr id lari), shartnomalar
 * (tashlab ketgan → bekor qilingan, bitirgan → yakunlangan) va davomat jurnallari (1.9, guruhdagi holat).
 */
export const invalidateAfterGroupStatus = (queryClient: QueryClient) => {
  void queryClient.invalidateQueries({ queryKey: ['students'] });
  void queryClient.invalidateQueries({ queryKey: ['students-confirmed-contracts'] });
  void queryClient.invalidateQueries({ queryKey: ['student-contract'] });
  void queryClient.invalidateQueries({ queryKey: ['student-contracts'] });
  void queryClient.invalidateQueries({ queryKey: ['student_attendance'] });
  void queryClient.invalidateQueries({ queryKey: ['preschool-journal'] });
};

/** 422 guruh xatolari: `errors["group_ids.N"]` (N — yuborilgan ro'yxatdagi tartib) yoki `errors.group_ids|groups…`. */
export const groupErrorsOf = (error: unknown): { index: number | null; message: string }[] => {
  const errors = (error as { response?: { data?: { errors?: Record<string, unknown> } } })?.response?.data?.errors;
  if (!errors || typeof errors !== 'object') return [];
  return Object.entries(errors).flatMap(([key, value]) => {
    const match = /^group(?:_ids|s)(?:\.(\d+))?/.exec(key);
    if (!match) return [];
    const messages = (Array.isArray(value) ? value : [value]).filter((m): m is string => typeof m === 'string');
    return messages.map((message) => ({ index: match[1] != null ? Number(match[1]) : null, message }));
  });
};

/** Ikki id ro'yxati bir xilmi (tartib ahamiyatsiz). */
export const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));
