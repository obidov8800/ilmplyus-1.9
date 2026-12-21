import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOptions, type Option } from '@/api/options';
import { fetchAllPages } from '@/api/fetchAllPages';
import {
  MEMBERSHIP_FILTER_STATUSES,
  fetchStudentIdsByMembership,
  membershipFilterKey,
  membershipOf,
  needsServerMembershipFilter,
} from '@/api/groupStatus';
import FormModal from '@/components/FormModal';
import StudentGroupStatusModal from '@/components/StudentGroupStatus';
import { type FilterBarField } from '@/components/FilterBar';
import { type FilterBarValues } from '@/components/FilterBar/filterBar.utils';
import ListToolbar from '@/components/ListToolbar';
import { Pagination } from '@/components/Pagination';
import { Protected } from '@/components/Protected';
import SortableTh from '@/components/SortableTh';
import { useTableSort } from '@/hooks/useTableSort';
import { usePermission } from '@/hooks/usePermission';
import { formatDate, formatDateTime } from '@/utils/date';
import { groupDigits } from '@/utils/formatNumber';
import { freezePeriodsOf } from '@/utils/studentFreeze';
import {
  STUDENT_STATUSES,
  STUDENTS_QUERY_KEY,
  fetchStudents,
  groupStatusChanged,
  invalidateAfterGroupStatus,
  isEnabledFlag,
  studentStatusOf,
  type Student,
  type StudentGroup,
  type StudentStatus,
} from './api';
import StudentEditModal from './StudentEditModal';
import LoadErrorState from '@/components/LoadErrorState';
import './students.css';

/*
 * «O'quvchilar» (xodim ilovasi) — admin paneldagi O'quvchilar sahifasi ma'lumotlari: F.I.Sh, telefon, balans, login,
 * filial, guruhlar, shartnoma, holat, sanalar; ko'rish oynasi guruh tafsilotlari bilan.
 * Ruxsatlar: sahifa — `students.view`, ko'rish — `students.show`, tahrirlash — `students.edit` (faqat F.I.Sh,
 * telefon, holat va guruhlar). Qo'shish/o'chirish xodim ilovasida yo'q.
 * Nomlar `/options/*` dan (`lookups.view`); shartnoma belgisi uchun shartnomalar ro'yxati faqat ruxsat bo'lsa olinadi.
 * Holat har guruh uchun alohida: qatordagi «Guruhdagi holat» tugmasi (`students.show` yoki `.edit`) oynani ochadi,
 * guruh nomi yonida «Muzlatilgan · dd.mm», filtrda «Guruhdagi holat» (1.9, guruhdagi holat).
 */

type FilterKey = 'branch' | 'group' | 'teacher' | 'contract' | 'status' | 'membership';
const EMPTY_FILTERS: FilterBarValues<FilterKey> = {
  branch: '',
  group: '',
  teacher: '',
  contract: '',
  status: '',
  membership: '',
};

// Holat belgisi — boshqa jadvallardagi umumiy `.badge` ranglari (primitives.css); «Bitirgan» — binafsha.
const STATUS_BADGE: Record<StudentStatus, string> = {
  active: 'badge-success',
  frozen: 'badge-info',
  dropped: 'badge-danger',
  graduated: 'stu-badge--graduated',
};

interface ContractStatusItem {
  status?: string;
  contract_students?: { student_id?: number | null }[];
}

const labelOf = (list: Option[], id: number | null | undefined) =>
  id == null ? '—' : (list.find((o) => Number(o.id) === Number(id))?.label ?? '—');

const Students = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const canShow = usePermission('students.show');
  const canEdit = usePermission('students.edit');
  // «Guruhdagi holat» oynasi: ko'rish — `students.show` yoki `.edit`, o'zgartirish — `.edit` (1.9, guruhdagi holat).
  const canGroupStatus = canShow || canEdit;
  const canViewStudentContracts = usePermission('student_contracts.view');
  const canViewPreschoolContracts = usePermission('preschool_contracts.view');

  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<FilterBarValues<FilterKey>>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewing, setViewing] = useState<Student | null>(null);
  const [editing, setEditing] = useState<Student | null>(null);
  const [groupStatusFor, setGroupStatusFor] = useState<Student | null>(null);

  const { data: students = [], isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: STUDENTS_QUERY_KEY,
    queryFn: fetchStudents,
    placeholderData: (prev) => prev,
  });

  // «Guruhdagi holat» filtri: faol / muzlatilgan — hozirgi guruhlar (`groups[].pivot`) bo'yicha shu yerda; tashlab
  // ketgan / bitirgan o'quvchida o'sha guruh `groups` da yo'q — id lar `GET /student-records?membership_status=…`
  // dan (guruh tanlangan bo'lsa `group_id` bilan) (1.9, guruhdagi holat).
  const membershipFilter = filters.membership;
  const serverMembership = needsServerMembershipFilter(membershipFilter);
  const {
    data: membershipIds,
    isLoading: membershipIdsLoading,
    isError: membershipIdsError,
    isFetching: membershipIdsFetching,
    refetch: refetchMembershipIds,
  } = useQuery({
    queryKey: membershipFilterKey(membershipFilter, filters.group),
    queryFn: () => fetchStudentIdsByMembership(membershipFilter, filters.group),
    enabled: serverMembership,
    staleTime: 60_000,
  });
  const membershipLoading = serverMembership && membershipIdsLoading;
  const membershipFailed = serverMembership && membershipIdsError;

  const { data: branches = [] } = useOptions('branches');
  const { data: employees = [] } = useOptions('employees');
  const { data: courses = [] } = useOptions('courses', undefined, { enabled: !!viewing });
  const { data: levels = [] } = useOptions('levels', undefined, { enabled: !!viewing });
  const { data: rooms = [] } = useOptions('rooms', undefined, { enabled: !!viewing });

  // Shartnoma belgisi: `is_contract_confirmed` YOKI faol shartnomada o'quvchi bor (admin sahifasidagidek).
  // Shartnomalar ro'yxati faqat tegishli ruxsat bo'lsa so'raladi.
  const { data: regularContracts = [] } = useQuery<ContractStatusItem[]>({
    queryKey: ['students-confirmed-contracts', 'regular'],
    queryFn: () => fetchAllPages<ContractStatusItem>('/student-contracts', { status: 'active', per_page: 100 }),
    enabled: canViewStudentContracts,
    // Shartnoma belgisi uchun faol shartnomalar — og'ir (7 sahifa, har biri ~1,5 s): o'quvchilar ro'yxati bilan bir xil
    // 5 daqiqa saqlanadi (ilgari 30 s). Shartnoma yaratilsa / o'zgarsa `dataSync` darhol yangilaydi.
    staleTime: 5 * 60 * 1000,
  });
  const { data: preschoolContracts = [] } = useQuery<ContractStatusItem[]>({
    queryKey: ['students-confirmed-contracts', 'preschool'],
    queryFn: () =>
      fetchAllPages<ContractStatusItem>('/student-contracts', {
        contract_type: 'preschool',
        status: 'active',
        per_page: 100,
      }),
    enabled: canViewPreschoolContracts,
    // Shartnoma belgisi uchun faol shartnomalar — og'ir (7 sahifa, har biri ~1,5 s): o'quvchilar ro'yxati bilan bir xil
    // 5 daqiqa saqlanadi (ilgari 30 s). Shartnoma yaratilsa / o'zgarsa `dataSync` darhol yangilaydi.
    staleTime: 5 * 60 * 1000,
  });
  const contractStudentIds = useMemo(() => {
    const ids = new Set<number>();
    [...regularContracts, ...preschoolContracts].forEach((c) => {
      if (c.status !== 'active') return;
      (c.contract_students ?? []).forEach((cs) => {
        if (cs.student_id != null) ids.add(Number(cs.student_id));
      });
    });
    return ids;
  }, [regularContracts, preschoolContracts]);
  const isContractConfirmed = (s: Student) => isEnabledFlag(s.is_contract_confirmed) || contractStudentIds.has(s.id);

  const fullNameOf = (s: Student) =>
    s.full_name || [s.last_name, s.first_name, s.father_name].filter(Boolean).join(' ') || `#${s.id}`;

  /* ── Filtrlar ── */
  const groupOptions = useMemo(() => {
    const map = new Map<number, string>();
    students.forEach((s) => s.groups?.forEach((g) => map.set(Number(g.id), g.name)));
    return [...map.entries()]
      .map(([id, name]) => ({ value: id, label: name }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  }, [students]);
  const teacherOptions = useMemo(() => {
    const ids = new Set<number>();
    students.forEach((s) => s.groups?.forEach((g) => g.teacher_id != null && ids.add(Number(g.teacher_id))));
    return [...ids]
      .map((id) => ({ value: id, label: labelOf(employees, id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [students, employees]);

  const filterFields: FilterBarField<FilterKey>[] = [
    {
      key: 'branch',
      label: t('students.branch'),
      type: 'select',
      placeholder: t('students.all'),
      options: branches.map((b) => ({ value: b.id, label: b.label })),
    },
    { key: 'group', label: t('students.groups'), type: 'select', placeholder: t('students.all'), options: groupOptions },
    {
      key: 'teacher',
      label: t('students.teacher'),
      type: 'select',
      placeholder: t('students.all'),
      options: teacherOptions,
    },
    {
      key: 'contract',
      label: t('students.contract'),
      type: 'select',
      placeholder: t('students.all'),
      options: [
        { value: 'confirmed', label: t('students.confirmed') },
        { value: 'not_confirmed', label: t('students.notConfirmed') },
      ],
    },
    {
      key: 'status',
      label: t('students.status'),
      type: 'select',
      placeholder: t('students.all'),
      options: STUDENT_STATUSES.map((st) => ({ value: st, label: t(`students.statuses.${st}`) })),
    },
    {
      key: 'membership',
      label: t('groupStatus.filterLabel'),
      type: 'select',
      placeholder: t('students.all'),
      options: MEMBERSHIP_FILTER_STATUSES.map((st) => ({ value: st, label: t(`groupStatus.status.${st}`) })),
    },
  ];

  /** Guruhdagi holat filtri (faol / muzlatilgan): hozirgi guruhlardan biri (guruh tanlangan bo'lsa — o'sha) shu holatda. */
  const matchesMembership = (s: Student) => {
    if (!membershipFilter) return true;
    if (serverMembership) return !!membershipIds?.has(s.id);
    return (s.groups ?? []).some(
      (g) => (!filters.group || String(g.id) === filters.group) && membershipOf(g).status === membershipFilter,
    );
  };

  const filteredRows = useMemo(() => {
    const q = search.trim().toLocaleLowerCase(i18n.language);
    return students
      .filter((s) => !filters.branch || String(s.branch_id) === filters.branch)
      // Tashlab ketgan / bitirgan filtrida guruhni server allaqachon hisobga olgan — o'quvchi o'sha guruhning
      // `groups` ida endi yo'q (1.9, guruhdagi holat).
      .filter((s) => !filters.group || serverMembership || s.groups?.some((g) => String(g.id) === filters.group))
      .filter((s) => !filters.teacher || s.groups?.some((g) => String(g.teacher_id) === filters.teacher))
      .filter((s) => !filters.contract || isContractConfirmed(s) === (filters.contract === 'confirmed'))
      .filter((s) => !filters.status || studentStatusOf(s) === filters.status)
      .filter(matchesMembership)
      .filter(
        (s) =>
          !q ||
          [fullNameOf(s), s.username, s.student_code, s.phone, String(s.id)].some((v) =>
            String(v ?? '').toLocaleLowerCase(i18n.language).includes(q),
          ),
      );
    // isContractConfirmed `contractStudentIds` ga, matchesMembership `filters` va `membershipIds` ga bog'liq — ular deps da.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, filters, search, i18n.language, contractStudentIds, membershipIds]);

  // Saralash — boshqa jadvallardagi kabi sarlavhani bosib (`SortableTh`); tanlanmagan bo'lsa eng yangisi tepada.
  const sort = useTableSort(filteredRows, {
    id: (s) => s.id,
    name: (s) => fullNameOf(s),
    balance: (s) => Number(s.balance ?? 0),
    login: (s) => s.username ?? '',
    created: (s) => s.created_at ?? null,
    updated: (s) => s.updated_at ?? null,
  });
  const rows = sort.rows;

  const total = rows.length;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, lastPage);
  const pageRows = rows.slice((safePage - 1) * pageSize, safePage * pageSize);

  /* ── Ko'rinish yordamchilari ── */
  const statusBadge = (s: Student) => {
    const st = studentStatusOf(s);
    // Muzlatilgan bo'lsa — qaysi sanadan (backend `frozen_from` / `freezes` bersa); bo'lmasa — muzlatilgan guruhlarining
    // eng so'nggi `status_date` i (1.9, guruhdagi holat).
    const frozenFrom =
      st === 'frozen'
        ? (freezePeriodsOf(s as unknown as Record<string, unknown>).find((p) => p.from && !p.until)?.from ??
          (s.groups ?? [])
            .map(membershipOf)
            .filter((m) => m.status === 'frozen' && m.date)
            .map((m) => m.date as string)
            .sort()
            .pop())
        : undefined;
    return (
      <>
        <span className={`badge ${st ? STATUS_BADGE[st] : 'badge-neutral'}`}>
          {st ? t(`students.statuses.${st}`) : s.status || '—'}
        </span>
        {frozenFrom && (
          <span className="stu-status-date">{t('students.frozenSince', { date: formatDate(frozenFrom) })}</span>
        )}
      </>
    );
  };
  const balanceCell = (s: Student) => {
    const n = Number(s.balance ?? 0);
    return (
      <span className={`stu-balance${n < 0 ? ' stu-balance--neg' : n > 0 ? ' stu-balance--pos' : ''}`}>
        {groupDigits(Number.isFinite(n) ? n : 0)}
      </span>
    );
  };
  const contractCell = (s: Student) =>
    isContractConfirmed(s) ? (
      <i className="fa-solid fa-circle-check stu-contract stu-contract--yes" title={t('students.confirmed')} />
    ) : (
      <i className="fa-solid fa-circle-xmark stu-contract stu-contract--no" title={t('students.notConfirmed')} />
    );
  // Guruh nomi yonida — shu guruhda muzlatilgan bo'lsa «Muzlatilgan · dd.mm» (1.9, guruhdagi holat).
  const groupsCell = (s: Student) =>
    s.groups?.length ? (
      <div className="stu-chips">
        {s.groups.map((g) => {
          const membership = membershipOf(g);
          return (
            <span key={g.id} className="stu-chip stu-chip--plain">
              {g.name}
              {membership.status === 'frozen' && (
                <span
                  className="sgs-badge sgs-badge--frozen"
                  title={
                    membership.date ? t('studentFreeze.frozenSince', { date: formatDate(membership.date) }) : undefined
                  }
                >
                  {t('groupStatus.status.frozen')}
                  {membership.date && (
                    <span className="sgs-badge__date"> · {formatDate(membership.date).slice(0, 5)}</span>
                  )}
                </span>
              )}
            </span>
          );
        })}
      </div>
    ) : (
      <span className="stu-muted">—</span>
    );

  /** «Guruhdagi holat» oynasi yopildi: holat o'zgargan bo'lsa — ro'yxat, shartnoma belgisi va davomat yangilanadi. */
  const closeGroupStatus = () => {
    if (groupStatusFor && groupStatusChanged(queryClient, groupStatusFor)) invalidateAfterGroupStatus(queryClient);
    setGroupStatusFor(null);
  };

  const actionsOf = (s: Student) => (
    <div className="row-actions">
      {canShow && (
        <button
          type="button"
          className="row-action row-action--view"
          title={t('students.view')}
          aria-label={`${t('students.view')}: ${fullNameOf(s)}`}
          onClick={() => setViewing(s)}
        >
          <i className="fas fa-eye" />
        </button>
      )}
      <Protected permission="students.edit">
        <button
          type="button"
          className="row-action row-action--edit"
          title={t('students.edit')}
          aria-label={`${t('students.edit')}: ${fullNameOf(s)}`}
          onClick={() => setEditing(s)}
        >
          <i className="fas fa-pen" />
        </button>
      </Protected>
      {canGroupStatus && (
        <button
          type="button"
          className="row-action row-action--print"
          title={t('groupStatus.openButton')}
          aria-label={`${t('groupStatus.openButton')}: ${fullNameOf(s)}`}
          onClick={() => setGroupStatusFor(s)}
        >
          <i className="fa-solid fa-layer-group" />
        </button>
      )}
    </div>
  );

  // Tashlab ketgan / bitirgan filtri id larini kutayotganda ham — «Yuklanmoqda» (1.9, guruhdagi holat).
  const listLoading = isLoading || membershipLoading;
  const emptyText = listLoading ? t('students.loading') : isError ? t('students.loadError') : t('students.notFound');
  // Ro'yxat kelmadi (ko'rsatadigan narsa yo'q) — xato va «Qayta urinish» (1.9, audit 2.6). Keshdagi ro'yxat bo'lsa,
  // u ko'rinadi (ilgari xatoda bor ro'yxat ham yashirilardi).
  const loadFailed = isError && students.length === 0;

  const groupCard = (g: StudentGroup, idx: number) => (
    <div className="stu-group-card" key={g.id}>
      <div className="stu-group-card__head">
        {idx + 1}. {g.name}
      </div>
      <dl className="stu-info stu-info--group">
        <div>
          <dt>{t('students.branch')}</dt>
          <dd>{labelOf(branches, g.branch_id)}</dd>
        </div>
        <div>
          <dt>{t('students.course')}</dt>
          <dd>{labelOf(courses, g.course_id)}</dd>
        </div>
        <div>
          <dt>{t('students.level')}</dt>
          <dd>{labelOf(levels, g.level_id)}</dd>
        </div>
        <div>
          <dt>{t('students.teacher')}</dt>
          <dd>{labelOf(employees, g.teacher_id)}</dd>
        </div>
        <div>
          <dt>{t('students.room')}</dt>
          <dd>{labelOf(rooms, g.room_id)}</dd>
        </div>
        <div>
          <dt>{t('students.time')}</dt>
          <dd>{g.start_time && g.end_time ? `${g.start_time.slice(0, 5)}–${g.end_time.slice(0, 5)}` : '—'}</dd>
        </div>
        <div>
          <dt>{t('students.startDate')}</dt>
          <dd>{formatDate(g.start_date)}</dd>
        </div>
        <div>
          <dt>{t('students.endDate')}</dt>
          <dd>{formatDate(g.end_date)}</dd>
        </div>
      </dl>
    </div>
  );

  return (
    <div className="stu-page list-page container">
      <ListToolbar
        search={{
          value: search,
          onChange: (v) => {
            setSearch(v);
            setPage(1);
          },
          placeholder: t('students.searchPlaceholder'),
        }}
        filter={{
          fields: filterFields,
          values: filters,
          onChange: (v) => {
            setFilters(v);
            setPage(1);
          },
          onReset: () => {
            setFilters(EMPTY_FILTERS);
            setPage(1);
          },
          ariaLabel: t('students.title'),
        }}
      />

      {/* Jadval — boshqa sahifalardagi umumiy namuna: `.table-card` > `table.data-table` (primitives.css). */}
      <div className="table-card responsive-table-wrap">
        <table className="data-table stu-table">
          <thead>
            <tr>
              <SortableTh sortKey="id" sort={sort}>
                ID
              </SortableTh>
              <SortableTh sortKey="name" sort={sort} className="stu-name-col">
                {t('students.name')}
              </SortableTh>
              <SortableTh sortKey="balance" sort={sort}>
                {t('students.balance')}
              </SortableTh>
              <SortableTh sortKey="login" sort={sort}>
                {t('students.login')}
              </SortableTh>
              <th>{t('students.branch')}</th>
              <th>{t('students.groups')}</th>
              <th>{t('students.contract')}</th>
              <th>{t('students.status')}</th>
              <SortableTh sortKey="created" sort={sort}>
                {t('students.createdAt')}
              </SortableTh>
              <SortableTh sortKey="updated" sort={sort}>
                {t('students.updatedAt')}
              </SortableTh>
              <th>{t('students.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loadFailed ? (
              <LoadErrorState
                colSpan={11}
                message={t('students.loadError')}
                onRetry={() => refetch()}
                retrying={isFetching}
              />
            ) : membershipFailed ? (
              <LoadErrorState
                colSpan={11}
                message={t('students.loadError')}
                onRetry={() => refetchMembershipIds()}
                retrying={membershipIdsFetching}
              />
            ) : listLoading || pageRows.length === 0 ? (
              <tr>
                <td colSpan={11} className="stu-empty">
                  {emptyText}
                </td>
              </tr>
            ) : (
              pageRows.map((s) => (
                <tr key={s.id}>
                  <td className="stu-id">{s.id}</td>
                  <td>
                    <span className="stu-name">{fullNameOf(s)}</span>
                    {s.phone && <span className="stu-sub">{s.phone}</span>}
                  </td>
                  <td className="stu-nowrap">{balanceCell(s)}</td>
                  <td>{s.username || '—'}</td>
                  <td>{labelOf(branches, s.branch_id)}</td>
                  <td>{groupsCell(s)}</td>
                  <td>{contractCell(s)}</td>
                  <td>{statusBadge(s)}</td>
                  <td className="stu-date">{formatDateTime(s.created_at)}</td>
                  <td className="stu-date">{formatDateTime(s.updated_at)}</td>
                  <td>{actionsOf(s)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="responsive-cards">
        {loadFailed ? (
          <LoadErrorState message={t('students.loadError')} onRetry={() => refetch()} retrying={isFetching} />
        ) : membershipFailed ? (
          <LoadErrorState
            message={t('students.loadError')}
            onRetry={() => refetchMembershipIds()}
            retrying={membershipIdsFetching}
          />
        ) : listLoading || pageRows.length === 0 ? (
          <div className="stu-card stu-card--empty">{emptyText}</div>
        ) : (
          pageRows.map((s) => (
            <div className="stu-card" key={s.id}>
              <div className="stu-card__head">
                <span className="stu-name">{fullNameOf(s)}</span>
                {statusBadge(s)}
              </div>
              <div className="stu-card__row">
                <span>ID</span>
                <span>{s.id}</span>
              </div>
              <div className="stu-card__row">
                <span>{t('students.phone')}</span>
                <span>{s.phone || '—'}</span>
              </div>
              <div className="stu-card__row">
                <span>{t('students.balance')}</span>
                {balanceCell(s)}
              </div>
              <div className="stu-card__row">
                <span>{t('students.branch')}</span>
                <span>{labelOf(branches, s.branch_id)}</span>
              </div>
              <div className="stu-card__row">
                <span>{t('students.groups')}</span>
                {groupsCell(s)}
              </div>
              <div className="stu-card__row">
                <span>{t('students.contract')}</span>
                {contractCell(s)}
              </div>
              {actionsOf(s)}
            </div>
          ))
        )}
      </div>

      {total > 0 && (
        <Pagination
          currentPage={safePage}
          lastPage={lastPage}
          total={total}
          from={(safePage - 1) * pageSize + 1}
          to={Math.min(safePage * pageSize, total)}
          onPageChange={setPage}
          pageSize={pageSize}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      )}

      {viewing && (
        <FormModal
          open
          title={fullNameOf(viewing)}
          subtitle={viewing.student_code ? `${t('students.studentCode')}: ${viewing.student_code}` : undefined}
          size="lg"
          onClose={() => setViewing(null)}
          footer={
            <button className="fm-btn fm-btn--ghost" type="button" onClick={() => setViewing(null)}>
              {t('students.close')}
            </button>
          }
        >
          <h3 className="stu-section-title">{t('students.personalInfo')}</h3>
          <dl className="stu-info">
            <div>
              <dt>{t('students.name')}</dt>
              <dd>{fullNameOf(viewing)}</dd>
            </div>
            <div>
              <dt>{t('students.studentCode')}</dt>
              <dd>{viewing.student_code || '—'}</dd>
            </div>
            <div>
              <dt>{t('students.birthDate')}</dt>
              <dd>{formatDate(viewing.birth_date)}</dd>
            </div>
            <div>
              <dt>{t('students.phone')}</dt>
              <dd>{viewing.phone || '—'}</dd>
            </div>
            <div>
              <dt>{t('students.gender')}</dt>
              <dd>
                {viewing.gender
                  ? t(`students.${String(viewing.gender).trim().toLowerCase() === 'female' ? 'female' : 'male'}`)
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>{t('students.login')}</dt>
              <dd>{viewing.username || '—'}</dd>
            </div>
            <div>
              <dt>{t('students.balance')}</dt>
              <dd>{balanceCell(viewing)}</dd>
            </div>
            <div>
              <dt>{t('students.lidId')}</dt>
              <dd>{viewing.lid_id ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('students.branch')}</dt>
              <dd>{labelOf(branches, viewing.branch_id)}</dd>
            </div>
            <div>
              <dt>{t('students.status')}</dt>
              <dd>{statusBadge(viewing)}</dd>
            </div>
            <div>
              <dt>{t('students.contract')}</dt>
              <dd>{isContractConfirmed(viewing) ? t('students.confirmed') : t('students.notConfirmed')}</dd>
            </div>
            <div>
              <dt>{t('students.createdAt')}</dt>
              <dd>{formatDateTime(viewing.created_at)}</dd>
            </div>
            <div>
              <dt>{t('students.updatedAt')}</dt>
              <dd>{formatDateTime(viewing.updated_at)}</dd>
            </div>
          </dl>

          <h3 className="stu-section-title">{t('students.groups')}</h3>
          {viewing.groups?.length ? (
            <div className="stu-group-cards">{viewing.groups.map(groupCard)}</div>
          ) : (
            <p className="stu-muted">{t('students.noGroups')}</p>
          )}
        </FormModal>
      )}

      {editing && <StudentEditModal student={editing} onClose={() => setEditing(null)} />}

      {groupStatusFor && (
        <StudentGroupStatusModal
          studentId={groupStatusFor.id}
          studentName={fullNameOf(groupStatusFor)}
          onClose={closeGroupStatus}
        />
      )}
    </div>
  );
};

export default Students;
