import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { type Option } from '@/api/options';
import { usePermission } from '@/hooks/usePermission';
import { membershipOf, type MembershipStatus } from '@/api/groupStatus';
import { STUDENTS_QUERY_KEY, fetchStudents, studentStatusOf, type Student, type StudentStatus } from '@/pages/students/api';
import { freezePeriodsOf } from '@/utils/studentFreeze';

/*
 * Shartnomadagi o'quvchining HOZIRGI holati (Faol / Muzlatilgan / Tashlab ketgan / Bitirgan) — «O'quvchilar» sahifasi
 * va davomatdagi bilan bir xil manba: `GET /students` (`students.view`, o'sha sahifa bilan umumiy kesh). Shartnoma
 * yozuvi o'quvchiga `student_id` (bo'lmasa `lid_id`) orqali bog'lanadi. Ro'yxatga ruxsat bo'lmasa — shartnoma ichida
 * kelgan `student.status` / `student_status` yoki tanlov ro'yxatidagi (`/options/students`) holat ishlatiladi.
 * Guruh berilsa (shartnoma qatorining guruhi) — avval o'quvchining SHU guruhdagi holati (`groups[].pivot`, faol /
 * muzlatilgan + sana), bilinmasa umumiy holat (1.9, guruhdagi holat).
 */

export interface StudentStatusInfo {
  status: StudentStatus;
  /** Muzlatilgan bo'lsa — qaysi sanadan (backend sanani bersa). */
  frozenFrom: string | null;
}

/** Shartnoma ichidagi o'quvchi yozuvi — bog'lanish uchun kerakli maydonlar. */
export interface ContractStudentRef {
  student_id?: number | string | null;
  lid_id?: number | string | null;
  student_status?: string | null;
  student?: { id?: number | string | null; status?: string | null; is_active?: boolean | number | null } | null;
}

type StatusSource = Record<string, unknown> & Pick<Student, 'status' | 'is_active'>;

const infoOf = (source: StatusSource | null | undefined): StudentStatusInfo | null => {
  if (!source) return null;
  const status = studentStatusOf(source);
  if (!status) return null;
  const frozenFrom = status === 'frozen' ? (freezePeriodsOf(source).find((p) => p.from && !p.until)?.from ?? null) : null;
  return { status, frozenFrom };
};

export function useStudentStatusLookup(options?: { enabled?: boolean; fallback?: Option[] }) {
  const canViewStudents = usePermission('students.view');
  const enabled = options?.enabled ?? true;
  const fallback = options?.fallback;

  const { data: students = [] } = useQuery<Student[]>({
    queryKey: STUDENTS_QUERY_KEY,
    queryFn: fetchStudents,
    enabled: enabled && canViewStudents,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  return useMemo(() => {
    const byId = new Map<number, StatusSource>();
    const byLid = new Map<number, StatusSource>();
    const add = (record: StatusSource, id: unknown, lid: unknown) => {
      const idNum = Number(id);
      const lidNum = Number(lid);
      if (id != null && Number.isFinite(idNum) && !byId.has(idNum)) byId.set(idNum, record);
      if (lid != null && Number.isFinite(lidNum) && !byLid.has(lidNum)) byLid.set(lidNum, record);
    };
    // `/students` ro'yxatidagi yozuvlar (guruhlari bilan) — tanlov ro'yxatidagilardan farqlash uchun.
    const listed = new Set<StatusSource>();
    for (const s of students) {
      const record = s as unknown as StatusSource;
      listed.add(record);
      add(record, s.id, s.lid_id);
    }
    // Tanlov ro'yxati — faqat to'liq ro'yxatda yo'q o'quvchilar uchun (holat bo'lmasa `infoOf` null qaytaradi).
    for (const o of fallback ?? []) {
      add(o as unknown as StatusSource, o.id, (o as Option & { lid_id?: number }).lid_id);
    }

    const linkedOf = (cs: ContractStudentRef) => {
      const id = cs.student_id ?? cs.student?.id;
      return (id != null ? byId.get(Number(id)) : undefined) ?? (cs.lid_id != null ? byLid.get(Number(cs.lid_id)) : undefined);
    };
    /** Bog'langan `/students` yozuvi (hozirgi guruhlari bilan); topilmasa — `null`. */
    const listedStudentOf = (cs: ContractStudentRef): Student | null => {
      const record = linkedOf(cs);
      return record && listed.has(record) ? (record as unknown as Student) : null;
    };
    /**
     * O'quvchining shu guruhdagi holati (`groups[].pivot`). `null` — o'quvchi topilmadi yoki hozir shu guruhda emas
     * (tashlab ketgan / bitirgan / ko'chirilgan …) (1.9, guruhdagi holat).
     */
    const groupMembershipOf = (
      cs: ContractStudentRef,
      groupId: number | null | undefined,
    ): { status: MembershipStatus | ''; date: string | null } | null => {
      if (groupId == null) return null;
      const group = listedStudentOf(cs)?.groups?.find((g) => Number(g.id) === Number(groupId));
      return group ? membershipOf(group) : null;
    };

    return {
      /**
       * O'quvchining hozirgi holati (bilinmasa `null`). `groupId` berilsa — avval shu guruhdagi holati (faol /
       * muzlatilgan + sana), bilinmasa umumiy holat (1.9, guruhdagi holat).
       */
      statusOf: (cs: ContractStudentRef | null | undefined, groupId?: number | null): StudentStatusInfo | null => {
        if (!cs) return null;
        const membership = groupMembershipOf(cs, groupId);
        if (membership?.status === 'active') return { status: 'active', frozenFrom: null };
        if (membership?.status === 'frozen') return { status: 'frozen', frozenFrom: membership.date };
        return (
          infoOf(linkedOf(cs)) ??
          infoOf(cs.student as StatusSource | null | undefined) ??
          (cs.student_status ? infoOf({ status: cs.student_status }) : null)
        );
      },
      /** O'quvchi yozuvining id'si («Guruhdagi holat» oynasi uchun); bog'lab bo'lmasa — `null`. */
      studentIdOf: (cs: ContractStudentRef | null | undefined): number | null => {
        if (!cs) return null;
        const id = Number(cs.student_id ?? cs.student?.id ?? linkedOf(cs)?.id);
        return Number.isFinite(id) && id > 0 ? id : null;
      },
      groupMembershipOf: (cs: ContractStudentRef | null | undefined, groupId: number | null | undefined) =>
        cs ? groupMembershipOf(cs, groupId) : null,
      /** Bog'langan `/students` yozuvi — «Guruhdagi holat» oynasidan keyin o'zgarishni aniqlash uchun. */
      listedStudentOf: (cs: ContractStudentRef | null | undefined) => (cs ? listedStudentOf(cs) : null),
    };
  }, [students, fallback]);
}
