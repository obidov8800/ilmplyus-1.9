import { useState, useMemo, useEffect } from 'react';
import { useQuery, useQueries, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  studentAPI,
  type Student,
  type StudentPayload,
  type StudentRecordPayload,
  type StudentGroup,
  type PaginatedStudents,
  type StudentStatus,
  STUDENT_STATUSES,
} from '../../api/student.api';
import '../users/users.css';
import '../expenses/expenses.css';
import './students.css';
import { useTranslation } from 'react-i18next';
import { formatPhone, isValidUzPhone, normalizePhone } from '../../utils/phone';
import TableSkeleton from '../../components/TableSkeleton';
import EmptyState from '../../components/EmptyState';
import LoadErrorState from '@/components/LoadErrorState';
import { Protected } from '../../components/Protected';
import { useTableColumns } from '../../hooks/useTableColumns';
import PaginationBar from '../../components/Pagination/PaginationBar';
import { notifySuccess, notifyWarning } from '@/utils/notify';
import StatusBadge, { ActiveBadge } from '@/components/StatusBadge';
import type { StatusTone } from '@/utils/statusTone';
import { fetchAllPages } from '@/api/fetchAllPages';
import { usePermission } from '@/hooks/usePermission';
import { findLabel, useOptions, type OptionItem } from '@/hooks/useOptions';
import { API } from '@/api/api';
import { formatDate as formatIsoDate, toTashkentDate } from '@/utils/date';
import { freezePeriodsOf } from '@/utils/studentFreeze';
import { getFieldError } from '@/utils/apiError';
import {
  MEMBERSHIP_FILTER_STATUSES,
  checkJoinDates,
  fetchStudentIdsByMembership,
  joinedDateOf,
  leftDateOf,
  membershipFilterKey,
  membershipOf,
  membershipTone,
  needsServerMembershipFilter,
} from '@/api/groupStatus';
import SearchPicker from '@/components/SearchPicker';
import JoinDates from '@/components/JoinDates';
import StudentGroupStatusModal from '@/components/StudentGroupStatus';
import GroupTransferModal from '@/components/GroupTransfer';
import type { Group } from '@/types/group.types';
import { formatPersonName } from '@/utils/initials';
import { useShowPermission } from '@/hooks/useShowPermission';
import { parseGroupStudentsAttendance } from '../students-attendance/groupStudentsAttendance';
import type { Attendance } from '@/types/studentsAttendance.types';

interface StudentContractStatusItem {
  // «Ko'rish» oynasidagi shartnoma tafsiloti uchun — `/student-contracts` javobida bor maydonlar (1.9, audit 1.3).
  id?: number;
  contract_number?: string;
  contract_date?: string;
  created_at?: string;
  status?: string;
  contract_students?: Array<{
    student_id?: number | null;
    otp_confirmed?: boolean;
  }>;
}

/** Shartnoma ro'yxatlari yuklanmaganda barqaror bo'sh massiv — `useMemo` lar har renderda qayta hisoblanmasin (1.9, audit 2.1). */
const NO_CONTRACTS: StudentContractStatusItem[] = [];

const formatDate = (iso: string) => {
  if (!iso) return '-';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
};

const formatDateTime = (iso: string) => {
  if (!iso) return '-';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const formatBalance = (value: unknown) => {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '-';
  return num.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(/,/g, '.');
};

/**
 * Filtr/sahifalash holati sessionStorage'da saqlanadi: boshqa sahifaga o'tib
 * (yoki «Orqaga» bosib) qaytilganda filtrlar qayta tanlanmasdan tiklanadi.
 */
const FILTERS_STORAGE_KEY = 'students-list-filters';

interface StudentsFilterState {
  branch: string;
  group: string;
  teacher: string;
  search: string;
  contract: string;
  active: string;
  /** Guruhdagi holat filtri: '' | 'active' | 'frozen' | 'dropped' | 'graduated' (1.9, guruhdagi holat). */
  membership?: string;
  page: number;
  pageSize: number;
  sortAsc: boolean;
}

const readStoredFilters = (): Partial<StudentsFilterState> => {
  try {
    const raw = sessionStorage.getItem(FILTERS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<StudentsFilterState>) : {};
  } catch {
    return {};
  }
};

/** Tahrirlashda solishtiriladigan maydonlar (parol alohida: faqat kiritilgan bo'lsa yuboriladi). */
const EDIT_FIELDS = [
  'first_name',
  'last_name',
  'father_name',
  'birth_date',
  'phone',
  'gender',
  'branch_id',
  'is_contract_confirmed',
  'status',
  'username',
] as const satisfies readonly (keyof StudentPayload)[];

/** Boshlang'ich qiymatdan farq qilgan maydonlargina (telefon `+998XXXXXXXXX` ko'rinishida solishtiriladi). */
const changedStudentFields = (initial: StudentPayload, current: StudentPayload): Partial<StudentPayload> => {
  const changes: Record<string, unknown> = {};
  for (const key of EDIT_FIELDS) {
    const before = key === 'phone' ? normalizePhone(initial.phone) : initial[key];
    const after = key === 'phone' ? normalizePhone(current.phone) : current[key];
    if ((before ?? '') !== (after ?? '')) changes[key] = after;
  }
  if (current.password) changes.password = current.password;
  return changes as Partial<StudentPayload>;
};

const EMPTY_FORM: StudentPayload = { first_name: '', last_name: '', username: '', password: '' };

/**
 * Guruhi yo'q o'quvchining umumiy holati — faqat shular qo'lda qo'yiladi: «Muzlatilgan» faqat guruh bo'yicha
 * (backend `frozen` ni 422 bilan rad etadi). Guruhi bor o'quvchida umumiy holat umuman yuborilmaydi — backend uni
 * guruhlardagi holatdan o'zi hisoblaydi (1.9, guruhdagi holat).
 */
const NO_GROUP_STATUSES: readonly StudentStatus[] = ['active', 'dropped', 'graduated'];

/** Ikki guruh ro'yxati bir xilmi (tartib ahamiyatsiz). */
const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));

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

type RecordResponse = { id?: unknown; groups?: unknown; data?: RecordResponse; student?: RecordResponse } | undefined;
const recordOf = (res: RecordResponse) => res?.data ?? res?.student ?? res;
/** Backend javobidagi o'quvchi guruhlari (id ro'yxati); javobda guruhlar bo'lmasa — `null` (noma'lum). */
const groupIdsOf = (res: RecordResponse): number[] | null => {
  const list = recordOf(res)?.groups;
  if (!Array.isArray(list)) return null;
  return list
    .filter(isCurrentGroup)
    .map((g) => Number(g && typeof g === 'object' ? (g as { id?: unknown }).id : g))
    .filter((n) => Number.isFinite(n));
};
/**
 * Javobdagi `warnings` — saqlangan, lekin e'tibor talab qiladigan holatlar (masalan: yangi guruhda narx yo'q;
 * chiqarilgan guruh hali shartnomada ko'rsatilgan). Satr yoki `{ message }` bo'lishi mumkin.
 */
const warningsOf = (res: unknown): string[] => {
  const list = (res as { warnings?: unknown } | undefined)?.warnings;
  if (!Array.isArray(list)) return [];
  return list
    .map((w) =>
      typeof w === 'string' ? w : w && typeof w === 'object' ? String((w as { message?: unknown }).message ?? '') : '',
    )
    .map((w) => w.trim())
    .filter(Boolean);
};

/**
 * `PUT /student-records/{id}` javobidagi `status_change` ogohlantirishlari: holat o'zgargan bo'lsa backend
 * `group-status` javobini (`membership`, `contracts`, `student`, `warnings`) beradi, aks holda `null`
 * (1.9, guruhdagi holat).
 */
const statusChangeWarningsOf = (res: unknown): string[] => {
  const r = res as { status_change?: unknown; data?: { status_change?: unknown } } | undefined;
  return warningsOf(r?.status_change ?? r?.data?.status_change);
};

/**
 * 422 javobidagi guruh xatolari. Backend ularni `errors["group_ids.N"]` (N — yuborilgan ro'yxatdagi tartib raqami)
 * yoki `errors.group_ids` / `errors["groups.N…"]` da beradi → `{ index, message }`.
 */
const groupErrorsOf = (error: unknown): { index: number | null; message: string }[] => {
  const errors = (error as { response?: { data?: { errors?: Record<string, unknown> } } })?.response?.data?.errors;
  if (!errors || typeof errors !== 'object') return [];
  return Object.entries(errors).flatMap(([key, value]) => {
    const match = /^group(?:_ids|s)(?:\.(\d+))?/.exec(key);
    if (!match) return [];
    const messages = (Array.isArray(value) ? value : [value]).filter((m): m is string => typeof m === 'string');
    return messages.map((message) => ({ index: match[1] != null ? Number(match[1]) : null, message }));
  });
};

const STATUS_TONE: Record<StudentStatus, StatusTone> = {
  active: 'success',
  frozen: 'warning',
  dropped: 'danger',
  graduated: 'info',
};

/**
 * O'quvchi holati backend qiymatiga keltiriladi: eski «Aktiv» → active, «Noaktiv» → dropped (bosh sahifa
 * statistikasi bilan bir xil). Holat umuman kelmasa — `is_active` bo'yicha faqat «active» deb olinadi;
 * nofaol bo'lsa noma'lum (muzlatilganmi yoki tashlab ketganmi — aniq emas).
 */
const studentStatusOf = (student: Pick<Student, 'status' | 'is_active'>): StudentStatus | '' => {
  const raw = String(student.status ?? '').trim().toLowerCase();
  if ((STUDENT_STATUSES as readonly string[]).includes(raw)) return raw as StudentStatus;
  if (raw === 'aktiv') return 'active';
  if (raw === 'noaktiv') return 'dropped';
  if (!raw && isEnabledFlag(student.is_active)) return 'active';
  return '';
};

const isEnabledFlag = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 'true';

const Students = () => {
  const { t, i18n } = useTranslation();
  const [storedFilters] = useState(readStoredFilters);

  const { isVisible, visibleColumns } = useTableColumns('students');
  const colCount = 2 + (isVisible('id') ? 1 : 0) + visibleColumns.length;

  const columnHeader = (colId: string) =>
    t(`columns.${colId}`, { defaultValue: colId });
  const queryClient = useQueryClient();

  const [showViewModal, setShowViewModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<number | 'all' | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [sortAsc, setSortAsc] = useState(storedFilters.sortAsc ?? false);
  const [viewingItem, setViewingItem] = useState<Student | null>(null);
  const [editingItem, setEditingItem] = useState<Student | null>(null);
  // Tahrirlash ochilgandagi qiymatlar — saqlashda faqat SHULARDAN farq qilgan maydonlar yuboriladi.
  const [initialForm, setInitialForm] = useState<StudentPayload | null>(null);
  // Yangi o'quvchi qo'shish (shartnomasiz) — tahrirlash oynasining o'zi, bo'sh forma bilan.
  const [isCreating, setIsCreating] = useState(false);
  // «Guruh»: o'quvchining saqlangandan keyingi guruhlari (yangi holat) va oyna ochilgandagi guruhlari.
  // Farq bo'lsagina `groups` yuboriladi. `replacingGroupId` — «Qaysi guruhdan» da tanlangan guruh: keyingi
  // tanlangan guruh uning o'rniga qo'yiladi va `transferFrom` da eslab qolinadi (yangi guruh → eski guruh),
  // saqlashda `{ group_id: yangi, from_group_id: eski }` bo'lib ketadi.
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [initialGroupIds, setInitialGroupIds] = useState<number[]>([]);
  const [replacingGroupId, setReplacingGroupId] = useState<number | null>(null);
  const [transferFrom, setTransferFrom] = useState<Record<number, number>>({});
  // Guruhi bor o'quvchida tanlangan guruh nima qiladi: 'transfer' — eskisining O'RNIGA (standart), 'add' — yana bir
  // guruh. Ilgari tanlov doim qo'shardi va ⇄ bosilmasa o'quvchi ikkala guruhda qolardi.
  const [groupMode, setGroupMode] = useState<'transfer' | 'add'>('transfer');
  // KO'CHIRISH (sana bilan) oynasi: `null` — yopiq, `fromId` — yonidagi kalendar tugmasi bosilgan guruh. Formadan alohida, darhol yuboriladi.
  const [datedTransfer, setDatedTransfer] = useState<{ fromId: number | null } | null>(null);
  // Saqlashda backend qaytargan guruh xatolari (422) — «Guruh» maydoni ostida chiqadi.
  const [groupErrors, setGroupErrors] = useState<string[]>([]);
  /** Yangi qo'shilayotgan guruhlarning qo'shilgan sanasi (`group_id` → sana); tanlanmasa — bugun. */
  const [joinDates, setJoinDates] = useState<Record<number, string>>({});
  // Umumiy holat xatosi (422 `errors.status`, masalan 2+ guruhli o'quvchi) — «Holat» maydoni ostida. Muzlatish
  // sanasi (`status_date`) endi bu formada yo'q: muzlatish faqat guruh bo'yicha, «Guruhdagi holat» oynasida
  // (1.9, guruhdagi holat).
  const [statusError, setStatusError] = useState('');
  const todayStr = toTashkentDate(new Date());
  const [formData, setFormData] = useState<StudentPayload>(EMPTY_FORM);
  const [showPassword, setShowPassword] = useState(false);
  const [currentPage, setCurrentPage] = useState(storedFilters.page ?? 1);
  const [pageSize, setPageSize] = useState(storedFilters.pageSize ?? 20);
  const [branchFilter, setBranchFilter] = useState(storedFilters.branch ?? '');
  const [groupFilter, setGroupFilter] = useState(storedFilters.group ?? '');
  const [teacherFilter, setTeacherFilter] = useState(storedFilters.teacher ?? '');
  const [searchFilter, setSearchFilter] = useState(storedFilters.search ?? '');
  const [contractFilter, setContractFilter] = useState(storedFilters.contract ?? '');
  // Holat filtri — backend statuslari; sessiyada qolgan eski «inactive» qiymati tashlab yuboriladi.
  const [activeFilter, setActiveFilter] = useState(
    (STUDENT_STATUSES as readonly string[]).includes(storedFilters.active ?? '') ? (storedFilters.active as string) : '',
  );
  // Guruhdagi holat filtri (faol / muzlatilgan / tashlab ketgan / bitirgan) — boshqa filtrlar kabi sessiyada
  // saqlanadi (1.9, guruhdagi holat).
  const [membershipFilter, setMembershipFilter] = useState(
    (MEMBERSHIP_FILTER_STATUSES as readonly string[]).includes(storedFilters.membership ?? '')
      ? (storedFilters.membership as string)
      : '',
  );

  useEffect(() => {
    const state: StudentsFilterState = {
      branch: branchFilter,
      group: groupFilter,
      teacher: teacherFilter,
      search: searchFilter,
      contract: contractFilter,
      active: activeFilter,
      membership: membershipFilter,
      page: currentPage,
      pageSize,
      sortAsc,
    };
    try {
      sessionStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* storage to'la yoki o'chirilgan — filtrlar faqat shu sessiyada qoladi */
    }
  }, [branchFilter, groupFilter, teacherFilter, searchFilter, contractFilter, activeFilter, membershipFilter, currentPage, pageSize, sortAsc]);
  const canViewStudentContracts = usePermission('student_contracts.view');
  const canViewPreschoolContracts = usePermission('preschool_contracts.view');
  // Shartnoma holatini qo'lda o'zgartirish — backend (stage16) `student_contracts.edit|preschool_contracts.edit` talab qiladi.
  const canEditStudentContracts = usePermission('student_contracts.edit');
  const canEditPreschoolContracts = usePermission('preschool_contracts.edit');
  const canChangeContractStatus = canEditStudentContracts || canEditPreschoolContracts;
  // Ro'yxatda guruh nomi bilan birga o'qituvchi (qisqa FISH), dars vaqti va kunlari ham chiqadi. Ular to'liq
  // `/groups` ro'yxatida bor (`groups.view`); ruxsat bo'lmasa — `/options/groups` (nom + o'qituvchi; vaqt va
  // kunlarni bu yo'l bermaydi, backend qo'shsa o'zi ko'rinadi).
  const canViewGroups = usePermission('groups.view');
  // «Ko'rish» tugmasi va `GET /student-records/{id}` — B-23 qoidasi bilan (`useShowPermission`) (1.9, audit 1).
  const canShowStudent = useShowPermission('students');
  // «Guruhdagi holat» oynasi — `GET /students/{id}/group-status` (`students.show` yoki `students.edit`); amallar
  // oynaning o'zida `students.edit` bilan (1.9, guruhdagi holat).
  const hasStudentShow = usePermission('students.show');
  const hasStudentEdit = usePermission('students.edit');
  const canGroupStatus = hasStudentShow || hasStudentEdit;
  const [groupStatusTarget, setGroupStatusTarget] = useState<{ id: number; name: string; openedAt: number } | null>(
    null,
  );
  const openGroupStatus = (student: Student) =>
    setGroupStatusTarget({ id: student.id, name: student.full_name, openedAt: Date.now() });
  // Oyna yopilganda — unda holat o'zgartirilgan bo'lsa (shu oyna ochiq turganda muvaffaqiyatli so'rov bo'lgan
  // bo'lsa), ro'yxat qayta yuklanadi: guruh belgilari va umumiy holat yangilansin. Shunchaki ko'rib yopilsa —
  // butun ro'yxat qayta so'ralmaydi (1.9, guruhdagi holat).
  const closeGroupStatus = () => {
    const openedAt = groupStatusTarget?.openedAt ?? 0;
    const changed = queryClient
      .getMutationCache()
      .findAll({ status: 'success' })
      .some((m) => m.state.submittedAt >= openedAt);
    if (changed) queryClient.invalidateQueries({ queryKey: ['students'] });
    setGroupStatusTarget(null);
  };
  const { data: fullGroupsData, isFetching: fullGroupsLoading } = useQuery<{ data: Group[] }>({
    queryKey: ['groups', 'all'],
    queryFn: () => API.get('/groups', { params: { limit: 1000 } }).then((res) => res.data),
    enabled: showEditModal && canViewGroups,
  });
  const { data: attachGroupOptions = [], isFetching: optionGroupsLoading } = useOptions(
    'groups',
    { branch_id: formData.branch_id ?? '' },
    { enabled: showEditModal && !canViewGroups },
  );
  const attachGroupsLoading = canViewGroups ? fullGroupsLoading : optionGroupsLoading;

  const { data, isLoading, isError, isFetching, refetch } = useQuery<PaginatedStudents>({
    queryKey: ['students'],
    queryFn: async () => {
      const list = (await fetchAllPages<Student>('/students', { per_page: 100 })).map((s) =>
        s.groups?.some((g) => !isCurrentGroup(g)) ? { ...s, groups: s.groups.filter(isCurrentGroup) } : s,
      );
      return {
        data: list,
        meta: {
          current_page: 1,
          per_page: list.length,
          total: list.length,
          last_page: 1,
        },
      };
    },
    placeholderData: (prev) => prev,
  });

  const students = data?.data;

  // Nomlar uchun yengil ro'yxatlar — `/options/*` (`lookups.view`). Ilgari `/branches`, `/courses`, `/levels`,
  // `/contracts`, `/rooms` to'liq ro'yxatlari so'ralardi: faqat `students.view` bor rolda beshta «Ruxsat yo'q» chiqardi.
  const { data: branches = [] } = useOptions('branches');
  const { data: courses = [] } = useOptions('courses');
  const { data: levels = [] } = useOptions('levels');
  const { data: teachers = [] } = useOptions('employees');

  // ── «Ko'rish» oynasi uchun qo'shimcha ma'lumot (1.9, audit 1.3) — faqat oyna ochiq bo'lganda so'raladi ──
  const navigate = useNavigate();
  const viewOpen = showViewModal && !!viewingItem;

  // Shartnoma belgisi = qatordagi `is_contract_confirmed` YOKI faol (tasdiqlangan) shartnomalar ro'yxatida bor
  // (1.8 dagidek). Ro'yxatlar hamon yuklanadi: bayroq bog'cha shartnomasini va h.k. qamramasligi mumkin — ularsiz
  // shartnomasi tasdiqlangan o'quvchi ✗ bilan ko'rinib qolardi. Faqat oynaga har qaytilganda majburiy qayta yuklash
  // (`refetchOnWindowFocus: 'always'`) olib tashlandi (1.9, audit 2.1); saqlashdan keyin `dataSync` yangilaydi.
  const needContractLists = true;
  const { data: confirmedStudentContracts = NO_CONTRACTS, isLoading: regularContractsLoading } = useQuery<
    StudentContractStatusItem[]
  >({
    queryKey: ['students-confirmed-contracts', 'regular'],
    queryFn: () => fetchAllPages<StudentContractStatusItem>('/student-contracts', {
      status: 'active',
      per_page: 100,
    }),
    enabled: canViewStudentContracts && needContractLists,
    // Shartnoma belgisi uchun faol shartnomalar — og'ir (7 sahifa, har biri ~1,5 s): o'quvchilar ro'yxati bilan bir xil
    // 5 daqiqa saqlanadi (ilgari 30 s). Shartnoma yaratilsa / o'zgarsa `dataSync` darhol yangilaydi.
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const { data: confirmedPreschoolContracts = NO_CONTRACTS, isLoading: preschoolContractsLoading } = useQuery<
    StudentContractStatusItem[]
  >({
    queryKey: ['students-confirmed-contracts', 'preschool'],
    queryFn: () => fetchAllPages<StudentContractStatusItem>('/student-contracts', {
      contract_type: 'preschool',
      status: 'active',
      per_page: 100,
    }),
    enabled: canViewPreschoolContracts && needContractLists,
    // Shartnoma belgisi uchun faol shartnomalar — og'ir (7 sahifa, har biri ~1,5 s): o'quvchilar ro'yxati bilan bir xil
    // 5 daqiqa saqlanadi (ilgari 30 s). Shartnoma yaratilsa / o'zgarsa `dataSync` darhol yangilaydi.
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const contractListsLoading = regularContractsLoading || preschoolContractsLoading;

  const { data: rooms = [] } = useOptions('rooms');
  // Hudud: viloyat va tuman nomi `/options/regions|districts` dan (`region_id`, `district_id` ro'yxatda bor).
  const { data: regionOptions = [] } = useOptions('regions', undefined, {
    enabled: viewOpen && viewingItem?.region_id != null,
  });
  const { data: districtOptions = [] } = useOptions(
    'districts',
    { region_id: viewingItem?.region_id ?? '' },
    { enabled: viewOpen && viewingItem?.region_id != null && viewingItem?.district_id != null },
  );
  // Joriy oy davomati — har bir guruh uchun davomat jurnalining o'z so'rovi
  // (`GET /groups/{id}/students-attendance`, «O'quvchilar davomati» sahifasidagi bilan bir xil).
  const canViewStudentAttendance = usePermission('student_attendance.view');
  const [attYear, attMonth] = todayStr.split('-').map(Number);
  const viewGroupIds = viewOpen && canViewStudentAttendance ? (viewingItem?.groups ?? []).map((g) => Number(g.id)) : [];
  const viewAttendanceQueries = useQueries({
    queries: viewGroupIds.map((groupId) => ({
      queryKey: ['student-view-attendance', groupId, attYear, attMonth],
      queryFn: () =>
        API.get(`/groups/${groupId}/students-attendance`, {
          params: { month: attMonth, year: attYear },
          silentError: true,
        }).then((res) => parseGroupStudentsAttendance(res.data, groupId).attendance),
      retry: false,
    })),
  });
  const viewAttendanceOf = (groupId: number): Attendance[] | null | undefined => {
    const idx = viewGroupIds.indexOf(Number(groupId));
    if (idx < 0) return undefined;
    const q = viewAttendanceQueries[idx];
    if (q?.isError) return null;
    return q?.data ? (q.data[String(viewingItem?.id)] ?? []) : undefined;
  };
  const attendanceSummary = (groupId: number) => {
    const list = viewAttendanceOf(groupId);
    if (list === undefined) return '...';
    if (!list || list.length === 0) return '-';
    return (['present', 'absent', 'late', 'reason'] as const)
      .map((st) => [st, list.filter((a) => a.status === st).length] as const)
      .filter(([st, n]) => n > 0 || st === 'present' || st === 'absent')
      .map(([st, n]) => `${t(`preschool.attendance.status.${st}`)}: ${n}`)
      .join(' · ');
  };

  /** id → nom; ro'yxatda topilmasa id ning o'zi. */
  const nameOf = (items: OptionItem[], id: number | null | undefined) => {
    if (id == null) return '-';
    const label = findLabel(items, id);
    return label === '-' ? String(id) : label;
  };
  const getBranchName = (id: number) => nameOf(branches, id);

  const statusBadge = (student: Student) => {
    const st = studentStatusOf(student);
    if (!st) return <StatusBadge>{student.status || '-'}</StatusBadge>;
    // Muzlatilgan bo'lsa — qaysi sanadan (backend `frozen_from` / `freezes` / `status_date` bersa). Bo'lmasa —
    // muzlatilgan guruhlaridan eng so'nggi `pivot.status_date`: umumiy «Muzlatilgan» = hamma hozirgi guruhida
    // muzlatilgan, demak oxirgi muzlatilgan guruh sanasidan (1.9, guruhdagi holat).
    const frozenFrom =
      st === 'frozen'
        ? (freezePeriodsOf(student as unknown as Record<string, unknown>).find((p) => p.from && !p.until)?.from ??
          (student.groups ?? [])
            .map((g) => membershipOf(g))
            .filter((m) => m.status === 'frozen' && m.date)
            .map((m) => m.date as string)
            .sort()
            .pop())
        : undefined;
    return (
      <>
        <StatusBadge tone={STATUS_TONE[st]}>{t(`students.statuses.${st}`)}</StatusBadge>
        {frozenFrom && (
          <span className="student-status-date">{t('students.frozenSince', { date: formatDate(frozenFrom) })}</span>
        )}
      </>
    );
  };

  const renderCell = (item: Student, colId: string) => {
    switch (colId) {
      case 'full_name':
        return item.full_name;
      case 'balance': {
        const num = Number(item.balance ?? 0);
        return (
          <span style={{ color: num < 0 ? '#dc2626' : undefined, fontWeight: 600, whiteSpace: 'nowrap' }}>
            {formatBalance(item.balance)}
          </span>
        );
      }
      case 'username':
        return item.username;
      case 'branch':
        return getBranchName(item.branch_id);
      case 'groups':
        return item.groups && item.groups.length > 0 ? (
          <div
            style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'center' }}
          >
            {item.groups.map((g) => {
              // Shu guruhda muzlatilgan bo'lsa — «Muzlatilgan · dd.mm» (`pivot.membership_status`, `status_date`)
              // (1.9, guruhdagi holat).
              const membership = membershipOf(g);
              return (
                <span key={g.id} className="groups-tag">
                  {g.name}
                  {membership.status === 'frozen' && (
                    <span className="sgs-badge sgs-badge--frozen" style={{ padding: '0 6px', fontSize: 11 }}>
                      {t('groupStatus.status.frozen')}
                      {membership.date && (
                        <span className="sgs-badge__date">&nbsp;· {formatIsoDate(membership.date).slice(0, 5)}</span>
                      )}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        ) : (
          '-'
        );
      case 'contract':
        return isContractConfirmed(item) ? (
          <i className="fa-solid fa-circle-check contract-yes"></i>
        ) : (
          <i className="fa-solid fa-circle-xmark contract-no"></i>
        );
      case 'status':
        return statusBadge(item);
      case 'created_at':
        return formatDateTime(item.created_at);
      case 'updated_at':
        return formatDateTime(item.updated_at);
      default:
        return '-';
    }
  };
  const getCourseName = (id: number) => nameOf(courses, id);
  const getLevelName = (id: number) => nameOf(levels, id);
  const getTeacherName = (id: number) => nameOf(teachers, id);
  const getRoomName = (id: number) => nameOf(rooms, id);

  const confirmedContractStudentIds = useMemo(() => {
    const ids = new Set<number>();
    [...confirmedStudentContracts, ...confirmedPreschoolContracts].forEach((contract) => {
      if (contract.status !== 'active') return;
      (Array.isArray(contract.contract_students) ? contract.contract_students : []).forEach((contractStudent) => {
        if (contractStudent.student_id != null) ids.add(Number(contractStudent.student_id));
      });
    });
    return ids;
  }, [confirmedStudentContracts, confirmedPreschoolContracts]);

  const isContractConfirmed = (student: Student) =>
    isEnabledFlag(student.is_contract_confirmed) || confirmedContractStudentIds.has(student.id);

  // Shartnoma tafsiloti (1.9, audit 1.3): faol shartnoma raqami, sanasi va SMS bilan tasdiqlangani — yuqorida
  // yuklangan faol shartnomalar ro'yxatidan (`student_contracts.view` / `preschool_contracts.view`), yangi so'rovsiz.
  const canSeeContracts = canViewStudentContracts || canViewPreschoolContracts;
  const activeContractsOf = (studentId: number) => {
    const seen = new Set<string>();
    return [...confirmedStudentContracts, ...confirmedPreschoolContracts].filter((c) => {
      if (c.status !== 'active') return false;
      if (!(c.contract_students ?? []).some((s) => Number(s.student_id) === studentId)) return false;
      const key = String(c.id ?? c.contract_number ?? '');
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  // O'qituvchi filtri: faqat o'quvchilar guruhlarida haqiqatan uchraydigan o'qituvchilar.
  const availableTeachers = useMemo(() => {
    const ids = new Set<number>();
    (students ?? []).forEach((student) => {
      student.groups?.forEach((group) => {
        if (group.teacher_id != null) ids.add(Number(group.teacher_id));
      });
    });
    return [...ids]
      .map((id) => ({ id, label: nameOf(teachers, id) }))
      .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, teachers, i18n.language]);

  const availableGroups = useMemo(() => {
    const groups = new Map<number, StudentGroup>();
    (students ?? []).forEach((student) => {
      student.groups?.forEach((group) => {
        // O'qituvchi tanlangan bo'lsa, guruh ro'yxati shu o'qituvchining guruhlari bilan cheklanadi.
        if (teacherFilter && String(group.teacher_id) !== teacherFilter) return;
        groups.set(group.id, group);
      });
    });
    return [...groups.values()].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), i18n.language));
  }, [students, teacherFilter, i18n.language]);

  // «Guruhdagi holat» filtri (1.9, guruhdagi holat):
  //  - faol / muzlatilgan — klientda: hozirgi guruhlaridan biri (guruh filtri bo'lsa — aynan o'sha guruh) shu holatda;
  //  - tashlab ketgan / bitirgan — o'sha guruh endi `groups` da yo'q, shuning uchun mos o'quvchilar id lari serverdan
  //    (`GET /student-records?membership_status=…[&group_id=…]`); guruh filtrini server o'zi qo'llaydi.
  const serverMembership = needsServerMembershipFilter(membershipFilter);
  const membershipIdsQuery = useQuery({
    queryKey: membershipFilterKey(membershipFilter, groupFilter),
    queryFn: () => fetchStudentIdsByMembership(membershipFilter, groupFilter),
    enabled: serverMembership,
    staleTime: 60_000,
  });
  const membershipIds = serverMembership ? membershipIdsQuery.data : undefined;
  const membershipIdsLoading = serverMembership && membershipIdsQuery.isPending;
  const membershipIdsFailed = serverMembership && membershipIdsQuery.isError && !membershipIdsQuery.data;

  const sorted = useMemo(
    () => {
      const search = searchFilter.trim().toLocaleLowerCase(i18n.language);
      return (students || [])
        .filter((student) => !branchFilter || String(student.branch_id) === branchFilter)
        // Tashlab ketgan / bitirgan filtri bilan guruh filtri serverda qo'llangan — o'quvchi endi u guruhda emas.
        .filter(
          (student) =>
            !groupFilter || serverMembership || student.groups?.some((group) => String(group.id) === groupFilter),
        )
        .filter((student) => !teacherFilter || student.groups?.some((group) => String(group.teacher_id) === teacherFilter))
        .filter((student) => {
          if (!contractFilter) return true;
          return isContractConfirmed(student) === (contractFilter === 'confirmed');
        })
        .filter((student) => {
          if (!activeFilter) return true;
          return studentStatusOf(student) === activeFilter;
        })
        .filter((student) => {
          if (!membershipFilter) return true;
          if (serverMembership) return !!membershipIds?.has(Number(student.id));
          return (student.groups ?? []).some(
            (group) =>
              (!groupFilter || String(group.id) === groupFilter) && membershipOf(group).status === membershipFilter,
          );
        })
        .filter((student) => {
          if (!search) return true;
          return [student.full_name, student.username, student.student_code, student.phone, String(student.id)]
            .some((value) => String(value ?? '').toLocaleLowerCase(i18n.language).includes(search));
        })
        .slice()
        .sort((a, b) => (sortAsc ? a.id - b.id : b.id - a.id));
    },
    [students, branchFilter, groupFilter, teacherFilter, contractFilter, activeFilter, membershipFilter, serverMembership, membershipIds, searchFilter, sortAsc, i18n.language, confirmedContractStudentIds],
  );

  // Backend sahifalarini yuqorida birlashtiramiz; quyidagi sahifalash va filtrlar
  // to‘liq ro‘yxat ustida mijoz tomonda ishlaydi.
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageRows = useMemo(
    () => sorted.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sorted, safePage, pageSize],
  );

  /*
   * Saqlash — `/student-records` (shartnoma qayta tuzilmaydi; guruh o'zgarsa joriy shartnoma backendda moslanadi):
   *  - tahrirlash: `PUT /student-records/{id}` ga faqat O'ZGARGAN maydonlar ketadi (ismni o'zgartirsangiz — faqat
   *    ism). Guruhlar o'zgargan bo'lsa — `groups: [{ group_id, from_group_id? }]` (to'liq yangi ro'yxat; almashtirilgan
   *    guruhda `from_group_id` — eski guruh). Hech narsa o'zgarmasa so'rov yo'q;
   *  - qo'shish: `POST /student-records` — to'ldirilgan maydonlar + `groups: [{ group_id }]`.
   * Xato bo'lsa backend xabari umumiy toastda chiqadi (api.ts), oyna ochiq qoladi.
   */
  const saveMutation = useMutation({
    mutationFn: async ({ id, payload }: { id: number | null; payload: StudentRecordPayload }) => {
      const created = id == null;
      const res = (created ? await studentAPI.create(payload) : await studentAPI.update(id, payload)) as unknown as
        | (RecordResponse & { status?: string; data?: { status?: string }; student?: { status?: string } })
        | undefined;
      // Holat o'zgartirilgan bo'lsa — javobdagi holat tekshiriladi: backend maydonni qabul qilmasa
      // jim qolib ketmasin (javobda holat bo'lmasa tekshirilmaydi).
      let statusRejected = false;
      if (!created && payload.status) {
        const returned = res?.data?.status ?? res?.student?.status ?? res?.status;
        statusRejected = !!returned && returned !== payload.status;
      }
      // Guruhlar yuborilgan bo'lsa — haqiqatda saqlanganini tekshiramiz: javobdagi `data.groups` (o'quvchining
      // HOZIRGI guruhlari) yuborilgan ro'yxat bilan solishtiriladi. Javobda bo'lmasa — `GET /student-records/{id}`
      // (ruxsat bo'lsa). `groups.joined` bo'yicha emas: o'tkazishda u bo'sh keladi.
      // So'rov muvaffaqiyatli o'tib guruhlar mos kelmasa — «saqlandi» emas, ogohlantirish chiqadi.
      // Tekshiruv uchun `GET /student-records/{id}` — kerak bo'lsa, bir marta (ruxsat bo'lsa).
      const savedId = id ?? Number(recordOf(res)?.id);
      let fetched: Promise<RecordResponse> | null = null;
      const fetchRecord = () =>
        (fetched ??=
          canShowStudent && Number.isFinite(savedId) && savedId > 0
            ? API.get(`/student-records/${savedId}`).then((r) => r.data as RecordResponse, () => undefined)
            : Promise.resolve(undefined));
      let groupsRejected = false;
      // O'tkazishda eski guruhdan chiqmay qolganlari (server ikkala guruhda qoldirgan bo'lsa).
      let notLeftIds: number[] = [];
      if (payload.groups) {
        const sentIds = payload.groups.map((g) => g.group_id);
        let saved = groupIdsOf(res);
        if (saved == null) saved = groupIdsOf(await fetchRecord());
        groupsRejected = saved != null && !sameIds(saved, sentIds);
        notLeftIds = payload.groups.flatMap((g) =>
          g.from_group_id != null && saved?.includes(g.from_group_id) ? [g.from_group_id] : [],
        );
      }
      // Ogohlantirishlar: javobning o'zidagi `warnings` va holat o'zgargan bo'lsa `status_change.warnings`
      // (takrorlanganlari bir marta) (1.9, guruhdagi holat).
      const warnings = [...new Set([...warningsOf(res), ...statusChangeWarningsOf(res)])];
      const joinCheck = await checkJoinDates(savedId > 0 ? savedId : null, groupsRejected ? [] : (payload.groups ?? []));
      return { created, statusRejected, groupsRejected, notLeftIds, joinCheck, warnings };
    },
    onSuccess: ({ created, statusRejected, groupsRejected, notLeftIds, joinCheck, warnings }, { payload }) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      if (payload.groups) queryClient.invalidateQueries({ queryKey: ['groups'] });
      if (notLeftIds.length) {
        notifyWarning(t('students.groupField.notLeft', { name: notLeftIds.map(groupNameOf).join(', ') }));
      } else if (groupsRejected) notifyWarning(t('students.groupField.notSaved'));
      if (statusRejected) notifyWarning(t('students.statusNotApplied'));
      // Sanasiz o'tkazish — «O'tdi: BOSH13 → BOSH16» (sana bilan ko'chirish — `GroupTransferModal`, «Ko'chirildi»).
      const moved = (payload.groups ?? []).flatMap((g) =>
        g.from_group_id != null ? [`${groupNameOf(g.from_group_id)} → ${groupNameOf(g.group_id)}`] : [],
      );
      if (!groupsRejected && !statusRejected) {
        notifySuccess(
          moved.length
            ? t('students.groupField.moved', { list: moved.join(', ') })
            : t(created ? 'students.created' : 'students.savedChanges'),
        );
      }
      joinCheck.wrong.forEach((w) =>
        notifyWarning(
          t('students.groupField.joinDateNotSaved', { name: groupNameOf(w.group_id), date: formatIsoDate(w.savedDate) }),
        ),
      );
      if (joinCheck.unknown) notifyWarning(t('students.groupField.joinDateUnknown'));
      // Backend ogohlantirishlari — saqlangan, lekin e'tibor kerak (har biri alohida).
      warnings.forEach((w) => notifyWarning(w, t('students.warningTitle')));
      resetEditForm();
    },
    // Guruh xatolari (422, `errors["group_ids.N"]`) — «Guruh» maydoni ostida, guruh nomi bilan. Umumiy holat xatosi
    // (422 `errors.status`: 2+ guruhli o'quvchi, guruhsiz o'quvchini muzlatish, guruh bilan qo'shishda faoldan boshqa
    // holat) — «Holat» maydoni ostida; bunda profil ham saqlanmagan (1.9, guruhdagi holat). Umumiy toast api.ts da
    // avvalgidek chiqadi; oyna ochiq qoladi.
    onError: (error, { payload }) => {
      setStatusError(getFieldError(error, 'status') ?? '');
      const sentIds = payload.groups?.map((g) => g.group_id) ?? [];
      setGroupErrors(
        groupErrorsOf(error).map(({ index, message }) =>
          index != null && sentIds[index] != null ? `${groupNameOf(sentIds[index])}: ${message}` : message,
        ),
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: studentAPI.delete,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['students'] }),
  });

  /** Formadagi filial guruhlari: «AF-AR-BOSH08 · Baxtiyorova F. · 14:00–15:30 · Du, Ch, Ju». */
  const groupChoices = useMemo(() => {
    const branchId = formData.branch_id;
    const shortName = (name?: string | null) => (name && name !== '-' ? formatPersonName(name, { mode: 'short' }) : '');
    const time = (from?: unknown, to?: unknown) =>
      typeof from === 'string' && typeof to === 'string' && from && to ? `${from.slice(0, 5)}–${to.slice(0, 5)}` : '';
    const days = (list?: unknown) =>
      Array.isArray(list)
        ? list.map((d) => t(`groups.daysShort.${String(d).toLowerCase()}`, { defaultValue: String(d) })).join(', ')
        : '';

    const rows = canViewGroups
      ? (fullGroupsData?.data ?? [])
          .filter((g) => {
            const gBranch = (g as Group & { branch_id?: number }).branch_id ?? g.branch?.id;
            return !branchId || Number(gBranch) === Number(branchId);
          })
          .map((g) => ({
            id: g.id,
            name: g.name,
            teacher: shortName(
              g.teacher?.full_name || [g.teacher?.last_name, g.teacher?.first_name].filter(Boolean).join(' '),
            ),
            time: time(g.start_time, g.end_time),
            days: days(g.days),
          }))
      : attachGroupOptions.map((o) => ({
          id: o.id,
          name: o.label,
          teacher: shortName(o.teacher_id != null ? findLabel(teachers, Number(o.teacher_id)) : ''),
          time: time(o.start_time, o.end_time),
          days: days(o.days),
        }));

    return rows
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }))
      .map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        label: [r.name, r.teacher, r.time, r.days].filter(Boolean).join(' · '),
      }));
  }, [attachGroupOptions, fullGroupsData, canViewGroups, formData.branch_id, teachers, t]);

  // Tanlovda — o'quvchi hali a'zo bo'lmagan guruhlar.
  const groupPickerOptions = useMemo(
    () => groupChoices.filter((g) => !groupIds.includes(g.id)).map((g) => ({ value: g.id, label: g.label })),
    [groupChoices, groupIds],
  );

  /** Guruh nomi (belgi uchun): o'quvchining o'z guruhlari yoki tanlov ro'yxatidan. */
  const groupNameOf = (id: number) =>
    editingItem?.groups?.find((g) => Number(g.id) === id)?.name ??
    groupChoices.find((g) => g.id === id)?.name ??
    `#${id}`;
  const groupTitleOf = (id: number) => groupChoices.find((g) => g.id === id)?.label;

  // O'tkazish rejimi — faqat tahrirlashda, o'quvchining bazada guruhi bo'lsa. Bitta guruh bo'lsa manba o'sha;
  // bir nechta bo'lsa — foydalanuvchi qaysi guruhdan o'tkazishni tanlaydi («Qaysi guruhdan»).
  const canTransfer = !isCreating && initialGroupIds.length > 0 && groupIds.length > 0;
  const transferMode = canTransfer && groupMode === 'transfer';
  const transferSourceId = replacingGroupId ?? (transferMode && groupIds.length === 1 ? groupIds[0] : null);
  const needsTransferSource = transferMode && transferSourceId == null;

  // Ko'chirish (sana bilan) darhol yuboriladi — formada saqlanmagan guruh o'zgarishi bo'lsa aralashib ketmasin.
  const canDatedTransfer = !isCreating && initialGroupIds.length > 0 && sameIds(groupIds, initialGroupIds);
  /** Ko'chirish sanasining quyi chegarasi: qo'shilgan (muzlatishdan qaytgan bo'lsa — qaytgan) kun; noma'lum — `null`. */
  const joinedOf = (id: number) => joinedDateOf(editingItem?.groups?.find((g) => Number(g.id) === id));
  const transferSources = initialGroupIds.map((id) => ({
    id,
    name: groupNameOf(id),
    joinedAt: joinedOf(id),
  }));
  /** Ko'chirildi: formadagi guruh ham almashadi, boshqa saqlanmagan maydonlar (ism, telefon…) joyida qoladi. */
  const onDatedTransferred = (from: number, to: number) => {
    const swap = (ids: number[]) => ids.map((id) => (id === from ? to : id));
    setGroupIds(swap);
    setInitialGroupIds(swap);
    setGroupErrors([]);
    setDatedTransfer(null);
  };

  const changeGroupMode = (mode: 'transfer' | 'add') => {
    setGroupMode(mode);
    setReplacingGroupId(null);
  };

  const pickGroup = (id: number) => {
    if (!id || needsTransferSource) return;
    setGroupErrors([]);
    if (transferSourceId != null) {
      const old = transferSourceId;
      setGroupIds((prev) => prev.map((g) => (g === old ? id : g)));
      // O'tkazish manbai — o'quvchining ASL guruhi (BOSH13 → BOSH08 → BOSH10 bo'lsa ham manba BOSH13).
      setTransferFrom((prev) => {
        const origin = prev[old] ?? (initialGroupIds.includes(old) ? old : undefined);
        const next = Object.fromEntries(
          Object.entries(prev).filter(([to, from]) => Number(to) !== old && from !== origin),
        ) as Record<number, number>;
        if (origin != null) next[id] = origin;
        return next;
      });
    } else {
      setGroupIds((prev) => [...prev, id]);
    }
    setReplacingGroupId(null);
  };
  const removeGroup = (id: number) => {
    setGroupErrors([]);
    setGroupIds((prev) => prev.filter((g) => g !== id));
    setTransferFrom((prev) => Object.fromEntries(Object.entries(prev).filter(([to]) => Number(to) !== id)));
    if (replacingGroupId === id) setReplacingGroupId(null);
  };
  // Aniq belgilangan o'tkazishlar: manba guruh o'quvchida bor edi va endi ro'yxatda yo'q, yangi guruh esa yangi.
  // (Manba «qaytarish» bilan qaytarilsa — o'tkazish emas, oddiy qo'shish bo'lib qoladi.)
  const explicitTransfers = groupIds.flatMap((to) => {
    const from = transferFrom[to];
    return from != null && initialGroupIds.includes(from) && !groupIds.includes(from) && !initialGroupIds.includes(to)
      ? [{ from, to }]
      : [];
  });
  const looseRemoved = initialGroupIds.filter(
    (id) => !groupIds.includes(id) && !explicitTransfers.some((tr) => tr.from === id),
  );
  const looseAdded = groupIds.filter(
    (id) => !initialGroupIds.includes(id) && !explicitTransfers.some((tr) => tr.to === id),
  );
  // Backend qoidasi: faqat BITTA guruh almashsa (bittasi chiqib, bittasi qo'shilsa) — bu o'tkazish, shartnoma ham
  // yangi guruhga moslanadi. Bir vaqtda 2+ guruh o'zgarsa — oddiy chiqarish va qo'shish, shartnoma o'zgarmaydi;
  // bunda o'tkazish faqat «o'tkazish» rejimida aniq belgilanganda bo'ladi (`from_group_id`). Oynadagi yozuv shunga mos.
  const groupTransfers =
    explicitTransfers.length === 0 && looseRemoved.length === 1 && looseAdded.length === 1
      ? [{ from: looseRemoved[0], to: looseAdded[0] }]
      : explicitTransfers;
  const removedGroupIds = looseRemoved.filter((id) => !groupTransfers.some((tr) => tr.from === id));
  const transferredFromIds = groupTransfers.map((tr) => tr.from);
  const addedGroupIds = looseAdded.filter((id) => !groupTransfers.some((tr) => tr.to === id));
  /** «Qaytarish»: o'tkazilgan guruh yangisining O'RNIGA qaytadi (ikkalasi qolmaydi), chiqarilgani — ro'yxatga. */
  const restoreGroup = (id: number) => {
    setGroupErrors([]);
    setReplacingGroupId(null);
    const to = groupTransfers.find((tr) => tr.from === id)?.to;
    if (to == null) {
      setGroupIds((prev) => [...prev, id]);
      return;
    }
    setGroupIds((prev) => prev.map((g) => (g === to ? id : g)));
    setTransferFrom((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => Number(key) !== to)));
  };
  /** Qo'shilayotgan guruhning sanasi: bugun bo'lsa yuborilmaydi (backend o'zi bugunni qo'yadi). */
  const joinDatePart = (id: number) => {
    const date = joinDates[id];
    return addedGroupIds.includes(id) && date && date !== toTashkentDate(new Date()) ? { joined_at: date } : {};
  };
  /** Saqlash uchun: to'liq ro'yxat, o'tkazilgan guruhda `from_group_id`, qo'shilganida `joined_at`. */
  const groupsPayload = () =>
    groupIds.map((id) => {
      const tr = groupTransfers.find((x) => x.to === id);
      return tr ? { group_id: id, from_group_id: tr.from } : { group_id: id, ...joinDatePart(id) };
    });

  // Formada guruh tanlangan bo'lsa umumiy holat qo'lda o'zgartirilmaydi (backend guruhlardagi holatdan hisoblaydi;
  // 2+ guruhda yuborilsa 422 va profil saqlanmaydi): tahrirlashda faqat ko'rsatiladi, qo'shishda — «Faol».
  // Guruhsiz o'quvchi — faqat faol / tashlab ketgan / bitirgan (1.9, guruhdagi holat).
  const statusLocked = groupIds.length > 0;

  const openViewModal = (item: Student) => {
    setViewingItem(item);
    setShowViewModal(true);
  };

  const toDateInput = (val: string | null | undefined) => {
    if (!val) return '';
    return val.slice(0, 10);
  };

  const openEditModal = (item: Student) => {
    setEditingItem(item);
    const initial: StudentPayload = {
      first_name: item.first_name,
      last_name: item.last_name,
      username: item.username,
      password: '',
      birth_date: toDateInput(item.birth_date),
      phone: formatPhone(item.phone),
      branch_id: item.branch_id,
      gender: (item.gender || '').trim().toLowerCase(),
      father_name: item.father_name || '',
      status: studentStatusOf(item),
      is_contract_confirmed: isContractConfirmed(item),
    };
    const ids = (item.groups ?? []).map((g) => Number(g.id));
    setIsCreating(false);
    setFormData(initial);
    setInitialForm(initial);
    setGroupIds(ids);
    setInitialGroupIds(ids);
    setReplacingGroupId(null);
    setTransferFrom({});
    setJoinDates({});
    setGroupMode('transfer');
    setGroupErrors([]);
    setStatusError('');
    setShowPassword(false);
    setShowEditModal(true);
  };

  const openCreateModal = () => {
    const initial: StudentPayload = { ...EMPTY_FORM, status: 'active', branch_id: branchFilter ? Number(branchFilter) : undefined };
    setEditingItem(null);
    setIsCreating(true);
    setFormData(initial);
    setInitialForm(null);
    setGroupIds([]);
    setInitialGroupIds([]);
    setReplacingGroupId(null);
    setTransferFrom({});
    setJoinDates({});
    setGroupMode('transfer');
    setGroupErrors([]);
    setStatusError('');
    setShowPassword(false);
    setShowEditModal(true);
  };

  const confirmDelete = () => {
    const removingCount = deleteTarget === 'all' ? selected.length : 1;
    // Sahifadagi oxirgi yozuvlar o'chirilsa, bo'sh sahifada qolib ketmaslik uchun orqaga qaytamiz.
    const pageBecomesEmpty = (students?.length ?? 0) - removingCount <= 0 && currentPage > 1;

    if (deleteTarget === 'all') {
      selected.forEach((id) => deleteMutation.mutate(id));
      setSelected([]);
    } else if (typeof deleteTarget === 'number') {
      deleteMutation.mutate(deleteTarget);
      setSelected((p) => p.filter((x) => x !== deleteTarget));
    }

    if (pageBecomesEmpty) setCurrentPage((p) => p - 1);
    setShowDeleteModal(false);
    setDeleteTarget(null);
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    setSelected([]);
  };

  const handlePageSizeChange = (size: number) => {
    setPageSize(size);
    setCurrentPage(1);
    setSelected([]);
  };

  const toggleAll = (checked: boolean) =>
    setSelected(checked ? pageRows.map((s) => s.id) : []);

  const toggleOne = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const resetEditForm = () => {
    setShowEditModal(false);
    setEditingItem(null);
    setIsCreating(false);
    setInitialForm(null);
    setGroupIds([]);
    setInitialGroupIds([]);
    setReplacingGroupId(null);
    setTransferFrom({});
    setJoinDates({});
    setGroupMode('transfer');
    setGroupErrors([]);
    setStatusError('');
    setFormData(EMPTY_FORM);
  };

  const renderGroupCard = (group: StudentGroup, idx: number) => (
    <div className="group-card" key={group.id}>
      <div className="group-card-header">
        {idx + 1}. {group.name}
      </div>
      <div className="group-info-grid">
        <div className="group-info-item">
          <label>{t('students.branch')}</label>
          <span>{getBranchName(group.branch_id)}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.course')}</label>
          <span>{getCourseName(group.course_id)}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.level')}</label>
          <span>{getLevelName(group.level_id)}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.teacher')}</label>
          <span>{getTeacherName(group.teacher_id)}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.room')}</label>
          <span>{getRoomName(group.room_id)}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.maxStudents')}</label>
          <span>{group.max_students}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.startDate')}</label>
          <span>{group.start_date ? formatDate(group.start_date) : '-'}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.endDate')}</label>
          <span>{group.end_date ? formatDate(group.end_date) : '-'}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.duration')}</label>
          <span>
            {group.duration} {t('students.min')}
          </span>
        </div>
        <div className="group-info-item">
          <label>{t('students.startTime')}</label>
          <span>{group.start_time ?? '-'}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.endTime')}</label>
          <span>{group.end_time ?? '-'}</span>
        </div>
        <div className="group-info-item">
          <label>{t('students.status')}</label>
          <span>
            <ActiveBadge
              active={!!group.is_active}
              activeLabel={t('students.active')}
              inactiveLabel={t('students.inactive')}
            />
          </span>
        </div>
        {/* Shu o'quvchining joriy oydagi davomati (1.9, audit 1.3). */}
        {canViewStudentAttendance && (
          <div className="group-info-item">
            <label>{t('students.monthAttendance', 'Davomat (shu oy)')}</label>
            <span>{attendanceSummary(group.id)}</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <section className="users container">
      <h1 className="main-title">{t('students.title')}</h1>

      {/* View Modal */}
      {showViewModal && viewingItem && (
        <div className="modal-overlay">
          <div className="student-view-modal">
            <h2 className="student-view-title">{viewingItem.full_name}</h2>

            <div className="student-section-title">{t('students.personalInfo')}</div>
            <div className="student-info-grid">
              <div className="student-info-item">
                <label>{t('students.name')}</label>
                <span>{viewingItem.full_name}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.studentCode')}</label>
                <span>{viewingItem.student_code}</span>
              </div>
              {/* Otasining ismi, jinsi, filial va hudud (1.9, audit 1.3). */}
              <div className="student-info-item">
                <label>{t('students.fatherName')}</label>
                <span>{viewingItem.father_name || '-'}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.gender')}</label>
                <span>
                  {(() => {
                    const g = (viewingItem.gender || '').trim().toLowerCase();
                    return g === 'male' ? t('students.male') : g === 'female' ? t('students.female') : viewingItem.gender || '-';
                  })()}
                </span>
              </div>
              <div className="student-info-item">
                <label>{t('students.branch')}</label>
                <span>{viewingItem.branch_id ? getBranchName(viewingItem.branch_id) : '-'}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.region', 'Hudud')}</label>
                <span>
                  {[
                    viewingItem.region_id != null ? nameOf(regionOptions, viewingItem.region_id) : '',
                    viewingItem.district_id != null ? nameOf(districtOptions, viewingItem.district_id) : '',
                  ]
                    .filter((v) => v && v !== '-')
                    .join(', ') || '-'}
                </span>
              </div>
              <div className="student-info-item">
                <label>{t('students.birthDate')}</label>
                <span>{viewingItem.birth_date ? formatDate(viewingItem.birth_date) : '-'}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.phone')}</label>
                <span>{viewingItem.phone || '-'}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.login')}</label>
                <span>{viewingItem.username}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.balance')}</label>
                <span>{viewingItem.balance}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.lidId')}</label>
                <span>{viewingItem.lid_id ?? '-'}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.status')}</label>
                <span>{statusBadge(viewingItem)}</span>
              </div>
              {/* Guruhlardagi holat: har hozirgi guruh holati va «Guruhdagi holat» oynasi. Ko'rish oynasi avval
                  yopiladi — ikki oyna ustma-ust ochilmasin. `span` emas: `.student-info-item span` qoidasi belgilar
                  rangini bosib ketadi (1.9, guruhdagi holat). */}
              {canGroupStatus && (
                <div className="student-info-item" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('groupStatus.title')}</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {(viewingItem.groups ?? []).map((g) => {
                      const membership = membershipOf(g);
                      return (
                        <div key={g.id} className="groups-tag">
                          {g.name}
                          {membership.status && (
                            <b className={`sgs-badge sgs-badge--${membershipTone(membership.status)}`}>
                              {t(`groupStatus.status.${membership.status}`)}
                              {membership.date && (
                                <b className="sgs-badge__date">&nbsp;· {formatIsoDate(membership.date)}</b>
                              )}
                            </b>
                          )}
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      className="sgs-act"
                      onClick={() => {
                        setShowViewModal(false);
                        openGroupStatus(viewingItem);
                      }}
                    >
                      <i className="fa-solid fa-layer-group" aria-hidden="true" /> {t('groupStatus.openButton')}
                    </button>
                  </div>
                </div>
              )}
              <div className="student-info-item">
                <label>{t('students.contract')}</label>
                <span>
                  <ActiveBadge
                    active={isContractConfirmed(viewingItem)}
                    activeLabel={t('students.confirmed')}
                    inactiveLabel={t('students.notConfirmed')}
                  />
                </span>
              </div>
              {canSeeContracts && (
                <div className="student-info-item">
                  <label>{t('students.contractDetails', 'Faol shartnoma')}</label>
                  <span>
                    {/* Ro'yxat endi oyna ochilganda yuklanadi — kelguncha «...» (1.9, audit 2.1) */}
                    {contractListsLoading ? '...' : activeContractsOf(viewingItem.id)
                      .map((c) => {
                        const cs = (c.contract_students ?? []).find((s) => Number(s.student_id) === viewingItem.id);
                        const date = c.contract_date || c.created_at;
                        return [
                          `№${c.contract_number ?? c.id ?? '-'}`,
                          date ? formatDate(date) : '',
                          cs?.otp_confirmed
                            ? t('students.smsConfirmed', 'SMS orqali tasdiqlangan')
                            : t('students.smsNotConfirmed', 'SMS orqali tasdiqlanmagan'),
                        ]
                          .filter(Boolean)
                          .join(' · ');
                      })
                      .join('; ') || t('students.noActiveContract', 'Faol shartnoma yo‘q')}
                  </span>
                </div>
              )}
              <div className="student-info-item">
                <label>{t('students.createdAt')}</label>
                <span>{formatDateTime(viewingItem.created_at)}</span>
              </div>
              <div className="student-info-item">
                <label>{t('students.updatedAt')}</label>
                <span>{formatDateTime(viewingItem.updated_at)}</span>
              </div>
            </div>

            <div className="student-section-title">{t('students.groups')}</div>
            {viewingItem.groups && viewingItem.groups.length > 0 ? (
              viewingItem.groups.map((g, i) => renderGroupCard(g, i))
            ) : (
              <p style={{ color: '#999', fontSize: 14, textAlign: 'center', padding: '12px 0' }}>
                {t('students.noGroups')}
              </p>
            )}

            <div className="student-view-close">
              {/* To'lovlar: alohida o'quvchi uchun endpoint yo'q — «To'lovlar» sahifasi shu o'quvchi bo'yicha qidiruv
                  bilan ochiladi; qidiruv matni manzilga emas, router `state` ga yoziladi (1.9, audit 1.3). */}
              <Protected permission="payments.view">
                <button
                  type="button"
                  className="student-view-payments-btn"
                  onClick={() =>
                    navigate('/payments', {
                      state: { search: viewingItem.student_code || viewingItem.full_name || '' },
                    })
                  }
                >
                  {t('students.viewPayments', 'To‘lovlarini ko‘rish')}
                </button>
              </Protected>
              <button onClick={() => setShowViewModal(false)}>{t('students.close')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {showEditModal && (editingItem || isCreating) && (
        <div className="modal-overlay">
          <div className="student-edit-modal">
            <h1>{isCreating ? t('students.createTitle') : t('students.editTitle')}</h1>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                // Qo'shishda bo'sh formadan farqi (to'ldirilgan maydonlar), tahrirlashda — o'zgargan maydonlar.
                const payload: StudentRecordPayload = changedStudentFields(
                  isCreating ? EMPTY_FORM : (initialForm ?? formData),
                  formData,
                );
                // Telefon faqat yozilgan/o'zgartirilgan bo'lsa tekshiriladi — bazadagi eski noto'g'ri raqam
                // boshqa maydonni (masalan ismni) saqlashga to'sqinlik qilmasin.
                if ('phone' in payload && payload.phone && !isValidUzPhone(formData.phone)) {
                  notifyWarning(t('common.phoneFormatError'));
                  return;
                }
                if (isCreating ? groupIds.length > 0 : !sameIds(groupIds, initialGroupIds)) payload.groups = groupsPayload();
                // Umumiy holat: guruh tanlangan bo'lsa — qo'shishda faqat «Faol», tahrirlashda umuman yuborilmaydi
                // (backend hisoblaydi). Guruhsiz — faqat o'zgargan bo'lsa (`changedStudentFields`) (1.9, guruhdagi holat).
                if (statusLocked) {
                  if (isCreating) payload.status = 'active';
                  else delete payload.status;
                } else if (payload.status && !NO_GROUP_STATUSES.includes(payload.status)) {
                  delete payload.status;
                }
                setStatusError('');
                if (!isCreating && Object.keys(payload).length === 0) {
                  resetEditForm();
                  return;
                }
                saveMutation.mutate({ id: isCreating ? null : (editingItem?.id ?? null), payload });
              }}
            >
              <div className="student-edit-columns">
                <div className="student-edit-column">
                  <div className="student-edit-group">
                    <label>{t('students.lastName')}</label>
                    <input
                      type="text"
                      value={formData.last_name}
                      onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
                      required
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.firstName')}</label>
                    <input
                      type="text"
                      value={formData.first_name}
                      onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
                      required
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.fatherName')}</label>
                    <input
                      type="text"
                      value={formData.father_name || ''}
                      onChange={(e) => setFormData({ ...formData, father_name: e.target.value })}
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.birthDate')}</label>
                    <input
                      type="date"
                      value={formData.birth_date || ''}
                      onChange={(e) => setFormData({ ...formData, birth_date: e.target.value })}
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.phone')}</label>
                    <input
                      type="tel"
                      placeholder="+998901234567"
                      value={formData.phone || ''}
                      onChange={(e) =>
                        setFormData({ ...formData, phone: formatPhone(e.target.value) })
                      }
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.gender')}</label>
                    <select
                      value={formData.gender || ''}
                      onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                    >
                      <option value="">{t('students.selectGender')}</option>
                      <option value="male">{t('students.male')}</option>
                      <option value="female">{t('students.female')}</option>
                    </select>
                  </div>
                </div>

                <div className="student-edit-column">
                  <div className="student-edit-group">
                    <label>{t('students.branch')}</label>
                    <select
                      value={formData.branch_id ?? ''}
                      required={isCreating}
                      onChange={(e) =>
                        setFormData({ ...formData, branch_id: Number(e.target.value) || undefined })
                      }
                    >
                      <option value="">{t('students.selectBranch')}</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!isCreating && (
                  <div className="student-edit-group">
                    <label>{t('students.contract')}</label>
                    <select
                      disabled={!canChangeContractStatus}
                      title={
                        canChangeContractStatus
                          ? undefined
                          : t('students.contractStatusNeedsPermission', 'Shartnoma holatini o‘zgartirish uchun «O‘quvchi shartnomalari → Tahrirlash» ruxsati kerak')
                      }
                      value={
                        formData.is_contract_confirmed === undefined
                          ? ''
                          : String(formData.is_contract_confirmed)
                      }
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          is_contract_confirmed: e.target.value === 'true',
                        })
                      }
                    >
                      <option value="">{t('students.selectContract')}</option>
                      <option value="true">{t('students.confirmed')}</option>
                      <option value="false">{t('students.notConfirmed')}</option>
                    </select>
                  </div>
                  )}

                  {/* Umumiy holat (1.9, guruhdagi holat): guruh tanlangan bo'lsa qo'lda o'zgartirilmaydi — tahrirlashda
                      faqat ko'rsatiladi, qo'shishda «Faol». Guruhsiz — faol / tashlab ketgan / bitirgan (muzlatish
                      faqat guruh bo'yicha). Muzlatish sanasi maydoni olib tashlandi. */}
                  <div className="student-edit-group">
                    <label>{t('students.status')}</label>
                    {statusLocked ? (
                      isCreating ? (
                        <select value="active" disabled>
                          <option value="active">{t('students.statuses.active')}</option>
                        </select>
                      ) : (
                        <div>{editingItem ? statusBadge(editingItem) : '-'}</div>
                      )
                    ) : (
                      <select
                        value={formData.status ?? ''}
                        aria-invalid={!!statusError}
                        onChange={(e) => {
                          setStatusError('');
                          setFormData({ ...formData, status: e.target.value as StudentStatus | '' });
                        }}
                      >
                        <option value="" disabled={!!initialForm?.status}>
                          {t('students.selectStatus')}
                        </option>
                        {/* Eski yozuvdagi ruxsat etilmagan joriy holat (masalan guruhsiz «Muzlatilgan») — faqat
                            ko'rinadi, qayta tanlab bo'lmaydi. */}
                        {formData.status && !NO_GROUP_STATUSES.includes(formData.status) && (
                          <option value={formData.status} disabled>
                            {t(`students.statuses.${formData.status}`)}
                          </option>
                        )}
                        {NO_GROUP_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {t(`students.statuses.${st}`)}
                          </option>
                        ))}
                      </select>
                    )}
                    {statusError ? (
                      <span className="student-date-error" role="alert">
                        {statusError}
                      </span>
                    ) : (
                      <span className="password-hint">
                        {t(statusLocked ? 'groupStatus.editHint' : 'groupStatus.noGroupHint')}
                      </span>
                    )}
                  </div>

                  <div className="student-edit-group">
                    <label>{t('students.login')}</label>
                    <input
                      type="text"
                      value={formData.username}
                      onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                      required
                    />
                  </div>

                  <div className="student-edit-group">
                    <label>{isCreating ? t('students.passwordPlaceholder') : t('students.newPassword')}</label>
                    <div className="password-input-wrapper">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={formData.password || ''}
                        onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                        placeholder={t('students.passwordPlaceholder')}
                        required={isCreating}
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        className="password-eye-btn"
                        onClick={() => setShowPassword((p) => !p)}
                      >
                        <i className={showPassword ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye'} />
                      </button>
                    </div>
                    {!isCreating && <span className="password-hint">{t('students.passwordHint')}</span>}
                  </div>
                </div>
              </div>

              <div className="student-edit-group student-edit-groups">
                <label>{t('students.groupField.label')}</label>
                {groupIds.length > 0 || removedGroupIds.length > 0 || transferredFromIds.length > 0 ? (
                  <div className="student-edit-group-tags">
                    {groupIds.map((id) => (
                      <span
                        key={id}
                        className={[
                          'groups-tag',
                          'sg-chip',
                          !initialGroupIds.includes(id) ? 'sg-chip--new' : '',
                          replacingGroupId === id ? 'sg-chip--replacing' : '',
                        ].filter(Boolean).join(' ')}
                        title={groupTitleOf(id)}
                      >
                        {groupNameOf(id)}
                        {initialGroupIds.includes(id) && (
                          <button
                            type="button"
                            className="sg-chip-btn"
                            title={t(canDatedTransfer ? 'students.groupField.replace' : 'students.groupField.saveFirst')}
                            aria-label={`${t('students.groupField.replace')}: ${groupNameOf(id)}`}
                            disabled={saveMutation.isPending || !canDatedTransfer}
                            onClick={() => setDatedTransfer({ fromId: id })}
                          >
                            <i className="fa-solid fa-calendar-day" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="sg-chip-btn"
                          title={t('students.groupField.remove')}
                          aria-label={`${t('students.groupField.remove')}: ${groupNameOf(id)}`}
                          disabled={saveMutation.isPending}
                          onClick={() => removeGroup(id)}
                        >
                          <i className="fa-solid fa-xmark" />
                        </button>
                      </span>
                    ))}
                    {[...transferredFromIds, ...removedGroupIds].map((id) => (
                      <span
                        key={`removed-${id}`}
                        className="groups-tag sg-chip sg-chip--removed"
                        title={t(transferredFromIds.includes(id) ? 'students.groupField.willTransfer' : 'students.groupField.willRemove')}
                      >
                        <s>{groupNameOf(id)}</s>
                        <button
                          type="button"
                          className="sg-chip-btn"
                          title={t('students.groupField.undo')}
                          aria-label={`${t('students.groupField.undo')}: ${groupNameOf(id)}`}
                          disabled={saveMutation.isPending}
                          onClick={() => restoreGroup(id)}
                        >
                          <i className="fa-solid fa-rotate-left" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="student-edit-group-none">{t('students.groupField.none')}</span>
                )}
                {canTransfer && (
                  <div className="sg-modes" role="radiogroup" aria-label={t('students.groupField.label')}>
                    {(['transfer', 'add'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={groupMode === mode}
                        className={`sg-mode${groupMode === mode ? ' sg-mode--on' : ''}`}
                        disabled={saveMutation.isPending}
                        onClick={() => changeGroupMode(mode)}
                      >
                        <i className={`fa-solid ${mode === 'transfer' ? 'fa-right-left' : 'fa-plus'}`} aria-hidden="true" />{' '}
                        {t(`students.groupField.mode.${mode}`)}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="sg-mode"
                      title={canDatedTransfer ? undefined : t('students.groupField.saveFirst')}
                      disabled={saveMutation.isPending || !canDatedTransfer}
                      onClick={() => setDatedTransfer({ fromId: null })}
                    >
                      <i className="fa-solid fa-calendar-day" aria-hidden="true" /> {t('students.groupField.replace')}
                    </button>
                  </div>
                )}
                {transferMode && groupIds.length > 1 && (
                  <select
                    value={replacingGroupId ?? ''}
                    aria-label={t('students.groupField.fromPlaceholder')}
                    disabled={saveMutation.isPending}
                    onChange={(e) => setReplacingGroupId(e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">{t('students.groupField.fromPlaceholder')}</option>
                    {groupIds.map((id) => (
                      <option key={id} value={id}>
                        {groupNameOf(id)}
                      </option>
                    ))}
                  </select>
                )}
                <SearchPicker
                  options={groupPickerOptions}
                  onPick={pickGroup}
                  highlight={transferSourceId != null}
                  disabled={
                    saveMutation.isPending || attachGroupsLoading || needsTransferSource || !groupPickerOptions.length
                  }
                  placeholder={
                    attachGroupsLoading
                      ? t('students.groupField.loading')
                      : !groupPickerOptions.length
                        ? t('students.groupField.noGroups')
                        : needsTransferSource
                          ? t('students.groupField.chooseSourceFirst')
                          : transferSourceId != null
                            ? t('students.groupField.replacePlaceholder', { name: groupNameOf(transferSourceId) })
                            : t('students.groupField.placeholder')
                  }
                />
                <JoinDates
                  groups={addedGroupIds.map((id) => ({ id, name: groupNameOf(id) }))}
                  value={joinDates}
                  disabled={saveMutation.isPending}
                  onChange={(id, date) => setJoinDates((prev) => ({ ...prev, [id]: date }))}
                />
                {(addedGroupIds.length > 0 || removedGroupIds.length > 0 || groupTransfers.length > 0) && (
                  <span className="sg-summary">
                    {groupTransfers.length > 0 && (
                      <span className="sg-summary-move">
                        {t('students.groupField.willTransfer')}:{' '}
                        {groupTransfers.map((tr) => `${groupNameOf(tr.from)} → ${groupNameOf(tr.to)}`).join(', ')}
                      </span>
                    )}
                    {addedGroupIds.length > 0 && (
                      <span className="sg-summary-add">
                        {t('students.groupField.willAdd')}: {addedGroupIds.map(groupNameOf).join(', ')}
                      </span>
                    )}
                    {removedGroupIds.length > 0 && (
                      <span className="sg-summary-remove">
                        {t('students.groupField.willRemove')}: {removedGroupIds.map(groupNameOf).join(', ')}
                      </span>
                    )}
                  </span>
                )}
                {groupErrors.length > 0 && (
                  <ul className="sg-errors" role="alert">
                    {groupErrors.map((msg, i) => (
                      <li key={i}>{msg}</li>
                    ))}
                  </ul>
                )}
                <span className="password-hint">{t('students.groupField.hint')}</span>
              </div>

              <div className="student-edit-actions">
                <button className="primary" type="submit" disabled={saveMutation.isPending}>
                  {saveMutation.isPending ? t('students.saving') : t('students.save')}
                </button>
                <button type="button" className="cancel" onClick={resetEditForm}>
                  {t('students.cancel')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Ko'chirish (sana bilan) — tahrirlash formasi ICHIDA emas, submit hodisasi tashqi formaga o'tmasin. */}
      {showEditModal && editingItem && datedTransfer && (
        <GroupTransferModal
          studentId={editingItem.id}
          studentName={editingItem.full_name}
          sources={transferSources}
          initialSourceId={datedTransfer.fromId}
          options={groupPickerOptions}
          onClose={() => setDatedTransfer(null)}
          onTransferred={onDatedTransferred}
        />
      )}

      {/* Delete Confirm Modal */}
      {showDeleteModal && (
        <div className="modal-overlay">
          <div className="modal small">
            <h3>{t('students.confirmDelete')}</h3>
            <div className="modal-actions">
              <button className="danger" onClick={confirmDelete}>
                {t('students.delete')}
              </button>
              <button className="cancel" onClick={() => setShowDeleteModal(false)}>
                {t('students.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="users-filters">
        <Protected permission="students.create">
          <button className="add-new-user" onClick={openCreateModal}>
            {t('students.addBtn')}
          </button>
        </Protected>

        <Protected permission="students.delete">
          <button
            className="delete-all"
            disabled={!selected.length}
            onClick={() => {
              setDeleteTarget('all');
              setShowDeleteModal(true);
            }}
          >
            {t('students.delete')}
          </button>
        </Protected>

        <select
          value={branchFilter}
          onChange={(e) => {
            setBranchFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('students.branch')}</option>
          {branches?.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
        <select
          value={groupFilter}
          onChange={(e) => {
            setGroupFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('students.groups')}</option>
          {availableGroups.map((group) => (
            <option key={group.id} value={group.id}>{group.name}</option>
          ))}
        </select>
        <select
          value={teacherFilter}
          aria-label={t('students.teacher')}
          onChange={(e) => {
            const next = e.target.value;
            setTeacherFilter(next);
            // Tanlangan guruh yangi o'qituvchiga tegishli bo'lmasa, guruh filtrini tozalaymiz.
            if (next && groupFilter) {
              const stillValid = (students ?? []).some((s) =>
                s.groups?.some((g) => String(g.id) === groupFilter && String(g.teacher_id) === next),
              );
              if (!stillValid) setGroupFilter('');
            }
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('students.teacher')}</option>
          {availableTeachers.map((teacher) => (
            <option key={teacher.id} value={teacher.id}>{teacher.label}</option>
          ))}
        </select>
        <input
          type="search"
          value={searchFilter}
          placeholder={t('students.searchPlaceholder')}
          aria-label={t('students.searchPlaceholder')}
          onChange={(e) => {
            setSearchFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        />
        <select
          value={contractFilter}
          onChange={(e) => {
            setContractFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('students.contract')}</option>
          <option value="confirmed">{t('students.confirmed')}</option>
          <option value="not_confirmed">{t('students.notConfirmed')}</option>
        </select>
        <select
          value={activeFilter}
          onChange={(e) => {
            setActiveFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('students.status')}</option>
          {STUDENT_STATUSES.map((st) => (
            <option key={st} value={st}>
              {t(`students.statuses.${st}`)}
            </option>
          ))}
        </select>
        {/* Guruhdagi holat — guruh tanlangan bo'lsa aynan o'sha guruhdagi holat (1.9, guruhdagi holat). */}
        <select
          value={membershipFilter}
          aria-label={t('groupStatus.filterLabel')}
          onChange={(e) => {
            setMembershipFilter(e.target.value);
            setCurrentPage(1);
            setSelected([]);
          }}
        >
          <option value="">{t('groupStatus.filterLabel')}</option>
          {MEMBERSHIP_FILTER_STATUSES.map((st) => (
            <option key={st} value={st}>
              {t(`groupStatus.status.${st}`)}
            </option>
          ))}
        </select>
        {(branchFilter || groupFilter || teacherFilter || searchFilter || contractFilter || activeFilter || membershipFilter) && (
          <button
            className="students-clear-filters"
            onClick={() => {
              setBranchFilter('');
              setGroupFilter('');
              setTeacherFilter('');
              setSearchFilter('');
              setContractFilter('');
              setActiveFilter('');
              setMembershipFilter('');
              setCurrentPage(1);
              setSelected([]);
            }}
          >
            {t('students.clearFilters')}
          </button>
        )}
      </div>

      {/* Table */}
      <div className="users-table-wrapper">
        <table className="users-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={
                    pageRows.length > 0 && pageRows.every((s) => selected.includes(s.id))
                  }
                  onChange={(e) => toggleAll(e.target.checked)}
                />
              </th>
              {isVisible('id') && (
                <th className="th-sortable" onClick={() => setSortAsc((p) => !p)}>
                  ID {sortAsc ? '↑' : '↓'}
                </th>
              )}
              {visibleColumns.map((colId) => (
                <th key={colId}>{columnHeader(colId)}</th>
              ))}
              <th>{t('students.actions')}</th>
            </tr>
          </thead>

          <tbody>
            {/* Tashlab ketgan / bitirgan filtri id lari yuklanayotganda ham — yuklanish holati (1.9, guruhdagi holat). */}
            {isLoading || membershipIdsLoading ? (
              <TableSkeleton rowCount={8} columnCount={colCount} />
            ) : isError && !data ? (
              // So'rov yiqilsa «o'quvchi topilmadi» emas — «Qayta urinish» (1.9, audit 2.6)
              <LoadErrorState colSpan={colCount} onRetry={() => refetch()} retrying={isFetching} />
            ) : membershipIdsFailed ? (
              <LoadErrorState
                colSpan={colCount}
                onRetry={() => membershipIdsQuery.refetch()}
                retrying={membershipIdsQuery.isFetching}
              />
            ) : pageRows.length ? (
              pageRows.map((item) => (
                <tr key={item.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      onChange={() => toggleOne(item.id)}
                    />
                  </td>
                  {isVisible('id') && <td>{item.id}</td>}
                  {visibleColumns.map((colId) => (
                    <td key={colId}>{renderCell(item, colId)}</td>
                  ))}
                  <td className="actions">
                    {canShowStudent && (
                      <button className="user-view-btn" onClick={() => openViewModal(item)}>
                        <i className="fa-solid fa-eye"></i>
                      </button>
                    )}
                    <Protected permission="students.edit">
                      <button className="user-edit-btn" onClick={() => openEditModal(item)}>
                        <i className="fa-solid fa-pen"></i>
                      </button>
                    </Protected>
                    {/* Guruhlardagi holat — muzlatish / darsga qaytarish / tashlab ketdi / bitirdi (1.9, guruhdagi holat). */}
                    {canGroupStatus && (
                      <button
                        type="button"
                        className="user-edit-btn"
                        title={t('groupStatus.openButton')}
                        aria-label={`${t('groupStatus.openButton')}: ${item.full_name}`}
                        onClick={() => openGroupStatus(item)}
                      >
                        <i className="fa-solid fa-layer-group"></i>
                      </button>
                    )}
                    <Protected permission="students.delete">
                      <button
                        className="user-delete-btn"
                        onClick={() => {
                          setDeleteTarget(item.id);
                          setShowDeleteModal(true);
                        }}
                      >
                        <i className="fa-solid fa-trash"></i>
                      </button>
                    </Protected>
                  </td>
                </tr>
              ))
            ) : (
              <EmptyState colSpan={colCount} message={t('students.notFound')} />
            )}
          </tbody>
        </table>
      </div>

      {!isLoading && total > 0 && (
        <PaginationBar
          page={safePage}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          onPageChange={handlePageChange}
          onPageSizeChange={handlePageSizeChange}
        />
      )}

      {groupStatusTarget && (
        <StudentGroupStatusModal
          studentId={groupStatusTarget.id}
          studentName={groupStatusTarget.name}
          onClose={closeGroupStatus}
        />
      )}
    </section>
  );
};

export default Students;
