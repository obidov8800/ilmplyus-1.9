import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { fetchGroupStatus, groupStatusKey, isPlainMove, type GroupMembership } from '@/api/groupStatus';
import { usePermission } from '@/hooks/usePermission';

/*
 * Jurnal qatorlarini o'quvchining SHU guruhdagi a'zoliklari bilan aniqlashtirish. Ikkala ilovada BIR XIL fayl.
 *
 * Jurnal javobida har o'quvchiga bitta qator keladi va undan ikki narsani bilib bo'lmaydi:
 *  - guruhda bir necha marta bo'lgan o'quvchida backend eng ESKI chiqishini beradi: ko'chirilgan bo'lsa ham «Guruhdan
 *    chiqarilgan», guruhga QAYTGAN bo'lsa ham «chiqqan»;
 *  - qo'shilgan sana (`joined_at`) yo'q: faol o'quvchida `status_date` odatda o'sha kun, lekin muzlatishdan
 *    qaytganda — qaytgan kun.
 * Shuning uchun FAQAT shunday qatorlar (o'qishi tugaganlar va holati ko'rilayotgan oy boshidan keyin o'zgargan faol /
 * muzlatilganlar — muzlatilganda `status_date` qo'shilgan kun emas) uchun
 * a'zoliklar alohida o'qiladi. Ruxsat bo'lmasa yoki so'rov o'tmasa — jurnaldagi qiymat qoladi.
 */
interface JournalRow {
  id: number;
  status?: string;
  status_label?: string | null;
  status_date?: string | null;
  left_at?: string | null;
}
export type Resolved<T> = T & {
  joined_at?: string | null;
  /** Sanasiz oddiy o'tkazish — «O'tdi» (`isPlainMove`). */
  plain_move?: boolean;
};

/** Guruhdagi o'qishi tugagan holatlar — keyin guruhga qaytgan bo'lishi ham mumkin. */
const ENDED = new Set(['transferred', 'left', 'dropped', 'graduated']);
const isEnded = (s: JournalRow) => ENDED.has(s.status ?? '');

function resolve<T extends JournalRow>(row: T, memberships: GroupMembership[] | undefined, groupId: number): Resolved<T> {
  const rows = (memberships ?? []).filter((m) => m.group_id === groupId);
  if (!rows.length) return row;
  const current = rows.find((m) => m.is_current);
  if (!isEnded(row)) return current?.joined_at ? { ...row, joined_at: current.joined_at } : row;
  const last =
    current ??
    rows.reduce((a, b) => ((b.left_at ?? '').localeCompare(a.left_at ?? '') || b.id - a.id) > 0 ? b : a);
  const firstJoined = rows.map((m) => m.joined_at).filter((d): d is string => !!d).sort()[0];
  return {
    ...row,
    status: (last.status || row.status) as T['status'],
    status_label: last.status_label ?? null,
    status_date: last.status_date,
    left_at: current ? null : (last.left_at ?? row.left_at),
    joined_at: current ? current.joined_at : (firstJoined ?? null),
    plain_move: !current && isPlainMove(last.status, last.status_reason),
  };
}

const NONE: never[] = [];

/** `monthStart` — ko'rilayotgan oyning birinchi kuni (`YYYY-MM-DD`). */
export function useJournalStudents<T extends JournalRow>(
  students: T[] | undefined,
  groupId: number | string | null | undefined,
  monthStart: string,
): Resolved<T>[] {
  const canShow = usePermission('students.show');
  const canEdit = usePermission('students.edit');
  const ids = useMemo(
    () =>
      (students ?? [])
        .filter(
          (s) =>
            isEnded(s) ||
            ((s.status === 'active' || s.status === 'frozen') && !(s as Resolved<T>).joined_at && (s.status_date ?? '').slice(0, 10) > monthStart),
        )
        .map((s) => s.id),
    [students, monthStart],
  );
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: groupStatusKey(id),
      queryFn: () => fetchGroupStatus(id),
      enabled: !!groupId && (canShow || canEdit),
      retry: false,
      staleTime: 5 * 60 * 1000,
    })),
    combine: (list) => list.map((r) => r.data),
  });
  return useMemo(() => {
    if (!students) return NONE;
    const found = new Map(ids.map((id, i) => [id, results[i]?.memberships]));
    return students.map((s) => (found.has(s.id) ? resolve(s, found.get(s.id), Number(groupId)) : s));
  }, [students, ids, results, groupId]);
}
