import type { Attendance, MonthlyAttendanceResponse, Student } from '@/types/studentsAttendance.types';

/**
 * `GET /groups/{id}/students-attendance?month=&year=` javobi (GroupController::studentsWithAttendance):
 * `{ group_id, group_name, month, year, students: [{ ...o'quvchi, attendances: [{ id, date, status, score, comment }] }] }`.
 * Bitta so'rov — guruh o'quvchilari ham, tanlangan oy davomati ham.
 */
interface RawAttendance {
  id?: number;
  date: string;
  status: Attendance['status'];
  score?: number | null;
  comment?: string | null;
  comment_uz?: string | null;
}

type RawStudent = Omit<Student, 'groups'> & { attendances?: RawAttendance[] };

export interface GroupStudentsAttendance {
  students: Student[];
  /** `student_id` → shu oydagi yozuvlar (eski `/student_attendance/monthly` shakli bilan bir xil). */
  attendance: MonthlyAttendanceResponse;
}

export function parseGroupStudentsAttendance(body: unknown, groupId: number): GroupStudentsAttendance {
  const raw = (body as { students?: unknown; data?: { students?: unknown } } | null) ?? {};
  const list = raw.students ?? raw.data?.students ?? [];
  const rows = (Array.isArray(list) ? list : []) as RawStudent[];

  const students: Student[] = [];
  const attendance: MonthlyAttendanceResponse = {};
  for (const { attendances, ...student } of rows) {
    students.push(student as Student);
    attendance[String(student.id)] = (attendances ?? []).map((a) => ({
      id: a.id,
      student_id: student.id,
      group_id: groupId,
      date: a.date,
      status: a.status,
      score: a.score ?? null,
      comment_uz: a.comment_uz ?? a.comment ?? undefined,
    }));
  }
  return { students, attendance };
}
