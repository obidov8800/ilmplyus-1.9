/**
 * Backend yangi enum: active/frozen/dropped/graduated. Eski 'Aktiv'/'Noaktiv' ham kelishi mumkin.
 * `transferred` (boshqa guruhga ko'chirilgan) va `left` (guruhlar ro'yxatidan olib tashlangan) — faqat tizim qo'yadi,
 * jurnalda oy ichida guruhdan chiqqanlar uchun keladi (1.9, guruhdagi holat).
 */
export type StudentStatus =
  | 'active'
  | 'frozen'
  | 'dropped'
  | 'graduated'
  | 'transferred'
  | 'left'
  | 'Aktiv'
  | 'Noaktiv';

export interface Student {
  id: number;
  first_name: string;
  last_name: string;
  father_name?: string;
  phone: string;
  /**
   * `GET /groups/{id}/students-attendance` da — o'quvchining SHU GURUHDAGI holati (2026-12-15 dan); umumiy holat —
   * `student_status` (1.9, guruhdagi holat).
   */
  status: StudentStatus;
  /** Shu guruhdagi holat nomi (backend tarjimasi). */
  status_label?: string | null;
  /** Holat qaysi sanadan (`YYYY-MM-DD`); muzlatilgan bo'lsa — muzlatilgan sana (shu kundan davomat belgilanmaydi). */
  status_date?: string | null;
  /** Guruhdan chiqqan sana (hozirgilar uchun `null`) — shu kundan boshlab davomat belgilanmaydi. */
  left_at?: string | null;
  /** O'quvchining UMUMIY holati (boshqa guruhlarini ham hisobga oladi). */
  student_status?: StudentStatus | null;
  balance: number | string;
  last_payment_date: string;
  /** Jurnalda — `status === 'active'` (shu guruhda), umumiy holat emas. */
  is_active?: boolean;
  groups?: Array<{ id: number; pivot?: { group_id: number } }>;
}

export type AttendanceStatus = 'present' | 'absent' | 'late' | 'reason';

export interface Attendance {
  id?: number;
  student_id: number;
  group_id: number;
  date: string;
  status: AttendanceStatus;
  /** Baho — 1–5 (eski yozuvlarda 100 ballik qiymat bo'lishi mumkin; ustun integer). `null` — baho yo'q. */
  score?: number | null;
  comment_uz?: string | null;
}

/** Davomat/baho oynasidan chiqadigan qiymat. */
export interface AttendanceMark {
  status: AttendanceStatus;
  grade: number | null;
  comment: string;
}

export type MonthlyAttendanceResponse = Record<string, Attendance[]>;

export interface StudentsResponse {
  data: Student[];
}

export interface GroupData {
  id: number;
  name: string;
  days: string[];
  [key: string]: unknown;
}
