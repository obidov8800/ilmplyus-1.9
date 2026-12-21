import { useMemo } from 'react';
import type { MainTab } from '@/store/useDashboardSettings';
import {
  fetchAttendancesData,
  fetchEmployeesData,
  fetchExpensesData,
  fetchGroupsData,
  fetchLidsData,
  fetchMonthlyAttendance,
  fetchPaymentsData,
  fetchRoomsData,
  fetchStudentContractsTotal,
  fetchStudentsData,
  staffAttendanceRange,
} from './dashboard.service';
import { useGatedQuery } from './useGatedQuery';

/** Har tab qaysi manbalarni o'qiydi — tab komponentlaridagi `useGatedQuery` lar bilan bir xil. */
type DashSource =
  | 'students'
  | 'groups'
  | 'rooms'
  | 'payments'
  | 'expenses'
  | 'lids'
  | 'monthlyAttendance'
  | 'employees'
  | 'attendances'
  | 'contractsTotal';

const TAB_SOURCES: Record<MainTab, DashSource[]> = {
  umumiy: ['students', 'groups', 'rooms', 'payments', 'expenses', 'lids', 'monthlyAttendance'],
  sotuv: ['lids', 'contractsTotal'],
  oquvchi: ['students', 'groups', 'monthlyAttendance'],
  oqituvchi: ['employees', 'groups', 'rooms', 'attendances'],
  moliya: ['payments', 'expenses', 'students'],
};

/**
 * OCHIQ tab ma'lumotini tab kodi (alohida bo'lak, `React.lazy`) yuklanishini kutmasdan boshlaydi.
 *
 * Ilgari bu yerda «Umumiy» tabning hamma manbasi qaysi tab ochilganidan va panelga ruxsat bor-yo'qligidan qat'i nazar
 * (sozlamalar kelmasdan) yuklanardi: ruxsati yo'q odamda ham o'quvchilar, guruhlar, to'lovlar... tortilib, keyin bosh
 * sahifaga yo'naltirilardi. Endi faqat ochiq tabniki va faqat panelga ruxsat aniqlangach (`enabled`)
 * (1.9, audit 2.1). To'liq yechim — B-9.
 *
 * Kalitlar tabdagilar bilan bir xil — react-query so'rovni takrorlamaydi, tab chizilganda tayyor natijani oladi.
 * Ruxsati yo'q blok baribir yuborilmaydi (`useGatedQuery` ichidagi `enabled`).
 */
export function usePrefetchDashboard(tab: MainTab, enabled: boolean) {
  const sources = TAB_SOURCES[tab];
  const on = (source: DashSource) => enabled && sources.includes(source);
  const attRange = useMemo(() => staffAttendanceRange(), []);

  useGatedQuery(['dash-students'], fetchStudentsData, 'students.view', on('students'));
  useGatedQuery(['dash-groups'], fetchGroupsData, 'groups.view', on('groups'));
  useGatedQuery(['dash-rooms'], fetchRoomsData, 'rooms.view', on('rooms'));
  useGatedQuery(['dash-payments'], fetchPaymentsData, 'payments.view', on('payments'));
  useGatedQuery(['dash-expenses'], fetchExpensesData, 'expenses.view', on('expenses'));
  useGatedQuery(['dash-lids'], fetchLidsData, 'lids.view', on('lids'));
  useGatedQuery(
    ['dash-monthly-attendance'],
    fetchMonthlyAttendance,
    'student_attendance.view',
    on('monthlyAttendance'),
  );
  useGatedQuery(['dash-employees'], fetchEmployeesData, 'users.view', on('employees'));
  useGatedQuery(
    ['dash-attendances', attRange.from, attRange.to],
    () => fetchAttendancesData(attRange.from, attRange.to),
    'attendance.view',
    on('attendances'),
  );
  useGatedQuery(
    ['dash-student-contracts-total'],
    fetchStudentContractsTotal,
    'student_contracts.view',
    on('contractsTotal'),
  );
}
