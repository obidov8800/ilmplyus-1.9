import { API } from './api';

export interface StudentGroup {
  id: number;
  name: string;
  branch_id: number;
  course_id: number;
  level_id: number;
  teacher_id: number;
  room_id: number;
  start_date: string;
  end_date: string | null;
  duration: number;
  is_active: number | boolean;
  start_time: string;
  end_time: string;
  max_students: number;
  created_at: string;
  updated_at: string;
  /**
   * O'quvchining SHU guruhdagi holati (`GET /students` → `groups[].pivot`): `membership_status` — active | frozen,
   * `status_date` — qaysi sanadan. O'qish — `membershipOf()` (`api/groupStatus.ts`) (1.9, guruhdagi holat).
   */
  pivot?: {
    joined_at?: string | null;
    membership_status?: string | null;
    status_date?: string | null;
  } | null;
}

/** Backend `Student` holatlari (STATUS_ACTIVE / FROZEN / DROPPED / GRADUATED). */
export const STUDENT_STATUSES = ['active', 'frozen', 'dropped', 'graduated'] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

export interface Student {
  id: number;
  /** active — aktiv, frozen — muzlatilgan, dropped — tashlab ketgan, graduated — bitirgan (eski yozuvlarda «Aktiv»/«Noaktiv»). */
  status?: string | null;
  student_code: string;
  balance: string;
  username: string;
  is_contract_confirmed: boolean;
  is_active: boolean;
  birth_date: string;
  branch_id: number;
  district_id: number | null;
  father_name: string | null;
  first_name: string;
  last_name: string;
  full_name: string;
  gender: string | null;
  groups: StudentGroup[];
  lid_id: number | null;
  phone: string;
  region_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface StudentPayload {
  first_name: string;
  last_name: string;
  username: string;
  password?: string;
  birth_date?: string;
  phone?: string;
  branch_id?: number;
  gender?: string;
  father_name?: string;
  is_active?: boolean;
  is_contract_confirmed?: boolean;
  status?: StudentStatus | '';
}

/**
 * `/student-records` guruh yozuvi (backend formati): `{ group_id }` — shu guruhda bo'ladi (yangi bo'lsa qo'shiladi),
 * `{ group_id, from_group_id }` — `from_group_id` guruhidan shu guruhga O'TKAZILADI.
 */
export interface StudentRecordGroup {
  group_id: number;
  from_group_id?: number;
  /** Guruhga qo'shilgan sana (`YYYY-MM-DD`) — faqat bugundan boshqa kun tanlansa; natija `checkJoinDates` da tekshiriladi. */
  joined_at?: string;
}

/**
 * `/student-records` uchun: o'quvchi maydonlari + guruhlari. `groups` — o'quvchining TO'LIQ yangi guruhlar ro'yxati
 * (ro'yxatda yo'q eski guruhdan chiqariladi). Guruh o'zgarmasa `groups` yuborilmaydi.
 * Javobda backend nima qilganini qaytaradi: `groups: { joined: [], left: [], transfers: [] }`.
 */
export interface StudentRecordPayload extends Partial<StudentPayload> {
  groups?: StudentRecordGroup[];
  // `status_date` (o'quvchini muzlatish sanasi) olib tashlandi: muzlatish endi faqat guruh bo'yicha —
  // `POST /students/{id}/group-status` (`api/groupStatus.ts`). Guruhi bor o'quvchida umumiy `status` yuborilmaydi
  // (2+ guruhda 422, profil saqlanmaydi); guruh bilan qo'shishda — faqat `active` (1.9, guruhdagi holat).
}

export interface StudentsQueryParams {
  page: number;
  per_page: number;
}

export interface PaginatedStudents {
  data: Student[];
  meta: {
    current_page: number;
    per_page: number;
    total: number;
    last_page: number;
  };
}

export const studentAPI = {
  getAll: async (params: StudentsQueryParams): Promise<PaginatedStudents> => {
    const { data } = await API.get('/students', { params });

    if (Array.isArray(data)) {
      return {
        data,
        meta: {
          current_page: 1,
          per_page: data.length,
          total: data.length,
          last_page: 1,
        },
      };
    }

    const list: Student[] = data?.data ?? [];
    // Backend paginatsiya meta'ni yo `meta` obyektida, yo javob ildizida qaytaradi.
    const meta = data?.meta ?? data ?? {};

    return {
      data: list,
      meta: {
        current_page: meta.current_page ?? params.page,
        per_page: meta.per_page ?? params.per_page,
        total: meta.total ?? list.length,
        last_page: meta.last_page ?? 1,
      },
    };
  },

  /*
   * Yozish amallari — `/student-records` (shartnomasiz qo'shish/tahrirlash, guruhlar bilan birga; tahrirlashda
   * joriy shartnoma backendda o'zi moslanadi). Ruxsatlar: create — `students.create`, update — `students.edit`,
   * delete/restore — `students.delete`. Filial cheklovi: o'quvchi, guruhlar va yangi filial foydalanuvchiga ruxsat
   * etilgan bo'lishi kerak, aks holda 403 (xabari umumiy toastda chiqadi). Ro'yxat hozircha `/students` dan.
   */
  create: async (payload: StudentRecordPayload): Promise<Student> => {
    const { data } = await API.post('/student-records', payload);
    return data;
  },

  /** JSON, qisman: faqat yuborilgan maydonlar o'zgaradi (tahrirlash oynasi faqat o'zgarganini yuboradi). */
  update: async (id: number, payload: StudentRecordPayload): Promise<Student> => {
    const { data } = await API.put(`/student-records/${id}`, payload);
    return data;
  },

  /** Yumshoq o'chirish — `restore` bilan qaytariladi. */
  delete: async (id: number): Promise<void> => {
    await API.delete(`/student-records/${id}`);
  },

  restore: async (id: number): Promise<void> => {
    await API.post(`/student-records/${id}/restore`);
  },
};
