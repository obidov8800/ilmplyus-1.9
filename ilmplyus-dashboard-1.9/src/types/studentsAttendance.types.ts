/**
 * Backend yangi enum: active/frozen/dropped/graduated. Eski 'Aktiv'/'Noaktiv' ham kelishi mumkin. Jurnalda
 * (`GET /groups/{id}/students-attendance`) — o'quvchining SHU GURUHDAGI holati; oy ichida chiqib ketganlar uchun
 * tizim holatlari `transferred` (ko'chirilgan) / `left` (guruhdan chiqarilgan) ham keladi (1.9, guruhdagi holat).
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
  middle_name?: string;
  phone: string;
  /** Jurnalda — shu guruhdagi holat (avval o'quvchining umumiy holati edi) (1.9, guruhdagi holat). */
  status: StudentStatus;
  /** Shu guruhdagi holat nomi (backend tarjimasi, masalan «Muzlatilgan»). */
  status_label?: string | null;
  /** Holat qaysi sanadan (`YYYY-MM-DD`); muzlatilgan bo'lsa — shu kundan davomat belgilanmaydi. */
  status_date?: string | null;
  /** Guruhdan chiqqan sana (`YYYY-MM-DD`); hozirgi a'zolar uchun `null`. Shu kundan davomat belgilanmaydi. */
  left_at?: string | null;
  /** O'quvchining UMUMIY holati (boshqa guruhlarini ham hisobga oladi). */
  student_status?: StudentStatus | null;
  /** ⚠️ Endi `status === 'active'` (shu guruhda), o'quvchining umumiy holati emas — u `student_status`. */
  is_active?: boolean;
  balance: number;
  last_payment_date: string;
  groups?: { id: number }[];
}

export interface Attendance {
  id?: number;
  student_id: number;
  group_id: number;
  date: string;
  status: 'present' | 'absent' | 'late' | 'reason';
  /** Baho — 1–5 (eski yozuvlarda 100 ballik qiymat bo'lishi mumkin). `null` — baho yo'q (PUT'da bahoni o'chiradi). */
  score?: number | null;
  comment_uz?: string;
}

export interface PopoverState {
  id?: number;
  student_id: number;
  group_id: number;
  date: string;
  status?: 'present' | 'absent' | 'late' | 'reason';
  grade?: number | null;
  comment_uz?: string;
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
