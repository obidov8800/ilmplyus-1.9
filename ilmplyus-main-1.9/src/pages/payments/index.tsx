import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { API } from '@/api/api';
import { getLocalized } from '@/utils/getLocalized';
import type { Payment, SavePaymentPayload } from '@/types/payment.types';
import PaymentModal from './PaymentModal';
import PaymentsFilter from './PaymentsFilter';
import {
  EMPTY_PAYMENT_FILTERS,
  countPaymentFilters,
  isDateInRange,
  normalizePaymentFilters,
  type PaymentFilters,
} from './payments.filters';
import { ALL_PAYMENTS_KEY, fetchAllPaymentsList, SHARED_LIST_STALE } from '@/api/sharedLists';
import { normalizePaymentMethod, paymentMethodLabel } from '@/utils/paymentMethod';
import type { ChekData } from '../chek';
import LoadErrorState from '@/components/LoadErrorState';
import { Protected } from '@/components/Protected';
import { Pagination } from '@/components/Pagination';
import FilterButton from '@/components/FilterButton';
import { useTableSort } from '@/hooks/useTableSort';
import { useDragScroll } from '@/hooks/useDragScroll';
import SortableTh from '@/components/SortableTh';
import { formatDate, formatDateTime, parseServerDate, toTashkentDate } from '@/utils/date';
import { formatSum } from '@/api/preschool';
import { cleanPersonName } from '@/utils/personName';
import { useUpdateMutation, useDeleteMutation } from '@/hooks/useMutations';
import './payments.css';
import AccessNotice from '@/components/AccessNotice';
import { usePageState } from '@/hooks/usePageState';
import { useOptions, type Option } from '@/api/options';
import { useShowPermission } from '@/hooks/useShowPermission';
import RecordViewModal, { type ViewField } from '@/components/RecordViewModal/RecordViewModal';
import { periodLabel } from '@/utils/paymentPeriod';

/** `useOptions` ma'lumoti kelmaguncha har renderda yangi `[]` yaratilib, `useMemo` qayta hisoblanmasin. */
const EMPTY_OPTIONS: Option[] = [];

/*
 * Chek oynasi PDF kutubxonalarini (jsPDF, html2canvas) va QR kodni o'zi bilan olib keladi — ro'yxat ochilganda
 * emas, «Chop etish» bosilganda yuklanadi (1.9, audit 2.5).
 */
const Chek = lazy(() => import('../chek'));

/** Avatar bosh harflari: Familiya → Ism (FISH tartibi bilan bir xil). */
function getInitials(last: string, first: string) {
  return `${last?.[0] ?? ''}${first?.[0] ?? ''}`.toUpperCase();
}

/** To'lov vaqti `created_at` dan olinadi — backend uni UTC da qaytaradi. */
function paymentMoment(p: Payment): string {
  return p.created_at ?? p.payment_date ?? p.paid_at ?? '';
}

function paymentDateKey(p: Payment): string {
  const value = paymentMoment(p);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = parseServerDate(value);
  return parsed ? toTashkentDate(parsed) : '';
}

/** Jadval kataklarida ham, saralashda ham ishlatiladigan hosila qiymatlar. */
function derivePayment(p: Payment, lang: string) {
  const fn = p.student?.first_name ?? '';
  const ln = p.student?.last_name ?? '';
  // Otasining ismi maydoni backendda `father_name` deb olingan — boshqacha bo'lsa (`middle_name`, `patronymic`),
  // faqat shu yerda almashtiring.
  const fatherName =
    (p.student as unknown as { father_name?: string | null } | undefined)?.father_name ?? '';
  // FISH: Familiya → Ism → Otasining ismi (bo'lsa).
  const fullName = [ln, fn, fatherName]
    .map((v) => (v ?? '').trim())
    .filter(Boolean)
    .join(' ');
  return {
    fn,
    ln,
    fatherName,
    fullName,
    phone: p.student?.phone ?? '',
    groupName: p.group?.name ?? p.student?.groups?.[0]?.name ?? '—',
    dirName:
      (p.course ? getLocalized(p.course, 'name', lang) : null) ??
      p.direction?.name ??
      p.student?.direction?.name ??
      '—',
    levelName: p.group?.level ? getLocalized(p.group.level, 'name', lang) : null,
    dirColor: p.direction?.color ?? p.student?.direction?.color ?? '#9B59B6',
    teacherName:
      cleanPersonName(p.teacher?.full_name) ||
      cleanPersonName(
        p.teacher?.first_name ? `${p.teacher.last_name ?? ''} ${p.teacher.first_name}` : null,
      ) ||
      cleanPersonName(
        p.student?.teacher?.first_name
          ? `${p.student.teacher.last_name ?? ''} ${p.student.teacher.first_name}`
          : null,
      ) ||
      '—',
    branchName:
      (p.branch ? getLocalized(p.branch, 'name', lang) : null) ??
      (p.student?.branch ? getLocalized(p.student.branch, 'name', lang) : null) ??
      '—',
    dateStr: paymentMoment(p),
    method: normalizePaymentMethod(p.payment_method ?? p.payment_type),
    cashierName: p.cashier?.full_name ?? p.cashier?.username ?? '—',
  };
}

export default function Payments() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [opened, setOpened] = useState(false);
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const queryClient = useQueryClient();
  const [chekData, setChekData] = useState<ChekData | null>(null);
  // «Ko'rish» oynasi: qatorda ko'rinmaydigan sana, davr, Paynet raqami, komissiya, kassir telefoni (1.9, audit 1.1)
  const [viewPayment, setViewPayment] = useState<Payment | null>(null);
  const canShow = useShowPermission('payments');
  const [filterOpen, setFilterOpen] = usePageState('payments.filterOpen', false);

  const [search, setSearch] = usePageState('payments.search', '');
  const [storedFilters, setFilters] = usePageState<PaymentFilters>('payments.filters', EMPTY_PAYMENT_FILTERS);
  // Oldingi versiyada saqlangan filtr (`date` maydoni bilan) ham yangi shaklga keltiriladi.
  const filters = useMemo(() => normalizePaymentFilters(storedFilters), [storedFilters]);
  // Umumiy kalit va so'rov (`api/sharedLists.ts`, 5 daqiqalik kesh) — boshqa sahifa yuklagan ro'yxat qayta
  // so'ralmaydi (1.9, audit 2.3). Barcha yillar hamon yuklanadi: server filtri — B-12.
  const {
    data: payments = [],
    isLoading,
    isLoadingError,
    isFetching,
    refetch,
  } = useQuery<Payment[]>({
    queryKey: ALL_PAYMENTS_KEY,
    queryFn: () => fetchAllPaymentsList<Payment>(),
    staleTime: SHARED_LIST_STALE,
  });

  const updateMutation = useUpdateMutation<Payment, Error, SavePaymentPayload>(
    (payload) => API.put(`/payments/${editingPayment?.id}`, payload).then((r) => r.data),
    [['payments']],
  );

  const deleteMutation = useDeleteMutation(
    (id) => API.delete(`/payments/${id}`).then((r) => r.data),
    [['payments']],
  );

  // O'qituvchi filtri uchun (filtr panelidagi bilan bir xil ro'yxat — React Query keshidan).
  const { data: teacherOptions = EMPTY_OPTIONS } = useOptions('teachers');

  // To'lovlar ro'yxatini yangilari tepada ko'rsatamiz; sarlavha bosilganda ustun bo'yicha saralanadi.
  const lang = i18n.language;
  const filteredPayments = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();

    const selectedTeacherLabel = filters.teacher
      ? teacherOptions.find((o) => o.id === filters.teacher)?.label
      : undefined;

    return payments.filter((payment) => {
      const paymentBranchId = payment.branch_id ?? payment.branch?.id ?? payment.student?.branch_id;
      if (filters.branch && Number(paymentBranchId) !== filters.branch) return false;

      if (filters.group) {
        const paymentGroupId = payment.group_id ?? payment.group?.id;
        const groupIds =
          paymentGroupId != null
            ? [paymentGroupId]
            : (payment.student?.groups ?? []).map((group) => group.id);
        if (!groupIds.some((id) => Number(id) === filters.group)) return false;
      }

      if (
        filters.method &&
        normalizePaymentMethod(payment.payment_method ?? payment.payment_type) !==
          normalizePaymentMethod(filters.method)
      ) {
        return false;
      }

      // O'qituvchi jadvaldagi bilan bir xil manbadan: to'lov o'qituvchisi, bo'lmasa o'quvchining o'qituvchisi.
      // Id si yo'q eski yozuvda (faqat ism) — tanlangan o'qituvchi ismi bo'yicha.
      if (filters.teacher) {
        const teacherId =
          payment.teacher_id ?? payment.teacher?.id ?? payment.student?.teacher?.id ?? null;
        if (teacherId != null) {
          if (Number(teacherId) !== filters.teacher) return false;
        } else if (!selectedTeacherLabel || derivePayment(payment, lang).teacherName !== selectedTeacherLabel) {
          return false;
        }
      }

      const cashierId = payment.cashier?.id ?? payment.user_id;
      if (filters.cashier && Number(cashierId) !== filters.cashier) return false;
      if (
        (filters.dateFrom || filters.dateTo) &&
        !isDateInRange(paymentDateKey(payment), filters.dateFrom, filters.dateTo)
      ) {
        return false;
      }

      if (query) {
        const details = derivePayment(payment, lang);
        const searchable = [
          payment.id,
          payment.full_name,
          payment.student?.student_code,
          payment.student?.full_name,
          details.fn,
          details.ln,
          details.fatherName,
          details.fullName,
          details.phone,
          details.groupName,
          details.dirName,
          details.teacherName,
          details.branchName,
          details.cashierName,
        ]
          .join(' ')
          .toLocaleLowerCase();
        // Telefon istalgan formatda ("+998 88 991 62 02", "88-991-62-02") yozilsa ham topilsin.
        const qDigits = query.replace(/\D/g, '');
        const phoneHit =
          qDigits.length >= 5 && String(details.phone ?? '').replace(/\D/g, '').includes(qDigits);
        if (!searchable.includes(query) && !phoneHit) return false;
      }

      return true;
    });
  }, [payments, filters, search, lang, teacherOptions]);

  // Jadval tagidagi jami: filtrlangan BARCHA to'lovlar bo'yicha (faqat ekrandagi sahifa emas).
  const summary = useMemo(() => {
    let cash = 0;
    let cashless = 0;
    for (const payment of filteredPayments) {
      const amount = Number(payment.amount) || 0;
      if (normalizePaymentMethod(payment.payment_method ?? payment.payment_type) === 'cash') cash += amount;
      else cashless += amount;
    }
    return { cash, cashless, total: cash + cashless, count: filteredPayments.length };
  }, [filteredPayments]);

  const sort = useTableSort<Payment>(filteredPayments);
  const sortedPayments = sort.rows;

  // `/payments` ayrim muhitlarda qidiruv va filter parametrlarini e'tiborsiz qoldiradi.
  // Shu sabab to'liq ro'yxat yuqorida olinib, filtrlash va sahifalash shu yerda bajariladi.
  const [payPage, setPayPage] = usePageState('payments.payPage', 1);
  const [payPerPage, setPayPerPage] = usePageState('payments.payPerPage', 20);
  const payTotal = sortedPayments.length;
  const payLastPage = Math.max(1, Math.ceil(payTotal / payPerPage));
  const paySafePage = Math.min(payPage, payLastPage);
  const visiblePayments = sortedPayments.slice(
    (paySafePage - 1) * payPerPage,
    paySafePage * payPerPage,
  );
  const payFrom = payTotal === 0 ? 0 : (paySafePage - 1) * payPerPage + 1;
  const payTo = Math.min(paySafePage * payPerPage, payTotal);

  const activeFilterCount = countPaymentFilters(filters);
  const { ref: tableWrapRef, onMouseDown: onTableWrapMouseDown } = useDragScroll<HTMLDivElement>();

  const handleOpenEdit = (payment: Payment) => {
    setEditingPayment(payment);
    setOpened(true);
  };

  // Yangi to'lov — alohida sahifada (`/payments/new`): saqlangach o'sha o'quvchiga boshqa turdagi to'lovni ham kiritish
  // va «Orqaga» bilan formaga qaytish mumkin. Tahrirlash esa shu yerda, oynada qoladi.
  // `fromList` — sahifadagi «Ro'yxatga qaytish» tarixda orqaga qaytadi, ro'yxat filtrlari saqlanib qoladi.
  const handleOpenCreate = () => navigate('/payments/new', { state: { fromList: true } });

  // Backend oylik narxdan oshiq to'lovni 422 bilan rad etsa (masalan boshqa kassir shu oyga to'lagan) — xato toast'da
  // ko'rinadi, oynadagi oylik panel esa yangi qoldiq bilan qayta yuklanadi.
  const refreshMonths = () => queryClient.invalidateQueries({ queryKey: ['payments', 'preschool-months'] });

  const handleSave = (payload: SavePaymentPayload) => {
    if (!editingPayment) return;
    updateMutation.mutate(payload, { onSuccess: () => setOpened(false), onError: refreshMonths });
  };

  const handleDelete = (id: number) => {
    if (window.confirm(t('payments.deleteConfirm'))) {
      deleteMutation.mutate(id);
    }
  };
  // Delete tugmasi izohga olingan; tugma qaytarilganda quyidagi qatorni o'chirish kerak
  void handleDelete;

  const handlePrint = async (p: Payment) => {
    // Chek moduli faqat shu yerda yuklanadi (1.9, audit 2.5); keyingi bosishlarda keshdan.
    const { buildChekData } = await import('../chek');
    setChekData(buildChekData(p, i18n.language));
  };

  // «Ko'rish» oynasi maydonlari — faqat ro'yxat javobida kelgan ma'lumot, qo'shimcha so'rov yo'q (1.9, audit 1.1)
  const paymentViewFields = (p: Payment): ViewField[] => {
    const d = derivePayment(p, lang);
    const money = (value: string | number | null | undefined) =>
      value === null || value === undefined || value === ''
        ? ''
        : `${formatSum(value)} ${t('payments.summary.currency')}`;
    const percent = p.commission_percent ?? p.commission_log?.commission_percent;
    return [
      { label: t('payments.table.id'), value: p.id },
      { label: t('payments.modal.student'), value: d.fullName },
      { label: t('payments.view.studentCode', 'Hisob raqami'), value: p.student?.student_code },
      { label: t('payments.view.studentPhone', 'O‘quvchi telefoni'), value: d.phone },
      { label: t('payments.modal.amount'), value: money(p.amount) },
      { label: t('payments.modal.paymentType'), value: d.method ? paymentMethodLabel(d.method) : '' },
      {
        label: t('payments.modal.commission'),
        value:
          percent !== null && percent !== undefined && percent !== ''
            ? `${Number(percent)}% · ${money(p.commission_amount ?? p.commission_log?.commission_amount)}`
            : money(p.commission_amount ?? p.commission_log?.commission_amount),
      },
      {
        label: t('payments.view.finalAmount', 'Yakuniy summa'),
        value: money(p.final_amount ?? p.commission_log?.final_amount),
      },
      { label: t('payments.modal.paymentDate'), value: formatDate(p.payment_date ?? p.paid_at, '') },
      { label: t('payments.modal.period'), value: p.payment_period ? periodLabel(p.payment_period, t) : '' },
      {
        label: t('payments.view.paynetId', 'Paynet tranzaksiya raqami'),
        value: p.paynet_transaction_id ?? p.commission_log?.reference_number,
      },
      { label: t('payments.view.createdAt', 'Kiritilgan vaqti'), value: formatDateTime(p.created_at, '') },
      { label: t('payments.modal.group'), value: d.groupName !== '—' ? d.groupName : '' },
      {
        label: t('payments.view.direction', 'Yo‘nalish'),
        value: [d.dirName !== '—' ? d.dirName : '', d.levelName && d.levelName !== '-' ? d.levelName : '']
          .filter(Boolean)
          .join(' · '),
      },
      { label: t('payments.view.teacher', 'O‘qituvchi'), value: d.teacherName !== '—' ? d.teacherName : '' },
      { label: t('payments.view.branch', 'Filial'), value: d.branchName !== '—' ? d.branchName : '' },
      { label: t('payments.view.cashier', 'Kassir'), value: d.cashierName !== '—' ? d.cashierName : '' },
      { label: t('payments.view.cashierPhone', 'Kassir telefoni'), value: p.cashier?.phone },
      { label: t('payments.view.notes', 'Izoh'), value: p.commission_log?.notes, wide: true },
    ];
  };

  return (
    <section className="payments-page container">
      <AccessNotice kind="branch" />
      {/* ── Header row: search | buttons — sarlavha header'da bor, shu yerda takrorlanmaydi ── */}
      <div className="payments-header-row">
        <div className="payments-header-actions">
          <div className="payments-search-wrap">
            <i className="fa-solid fa-magnifying-glass payments-search-icon" />
            <input
              className="payments-search-input"
              placeholder={t('payments.searchPlaceholder')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPayPage(1);
              }}
            />
          </div>
          <FilterButton
            onClick={() => setFilterOpen((v) => !v)}
            active={filterOpen || activeFilterCount > 0}
            expanded={filterOpen}
            count={activeFilterCount}
            label={t('payments.filterBtn')}
          />
          <Protected permission="payments.create">
            <button className="payments-create-btn" onClick={handleOpenCreate}>
              {t('payments.createBtn')}
            </button>
          </Protected>
        </div>
      </div>

      {/* ── Table card ── */}
      <div className="payments-card">
        {filterOpen && (
          <div className="payments-card-header">
            <PaymentsFilter
              filters={filters}
              onChange={(next) => {
                setFilters(next);
                setPayPage(1);
              }}
              onClose={() => setFilterOpen(false)}
            />
          </div>
        )}

        <div
          className="payments-table-wrap drag-scroll responsive-table-wrap"
          ref={tableWrapRef}
          onMouseDown={onTableWrapMouseDown}
        >
          <table className="payments-table data-table">
            <thead>
              <tr>
                <SortableTh sortKey="id" sort={sort}>
                  {t('payments.table.id')}
                </SortableTh>
                <th>{t('payments.table.student')}</th>
                <th>{t('payments.table.amount')}</th>
                <th>{t('payments.table.group')}</th>
                <th>{t('payments.table.teacher')}</th>
                <th>{t('payments.table.branch')}</th>
                <th>{t('payments.table.cashier')}</th>
                <th>{t('payments.table.date')}</th>
                <th>{t('payments.table.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr className="table-empty-row">
                  <td colSpan={9}>{t('payments.loading')}</td>
                </tr>
              ) : isLoadingError ? (
                // So'rov xato bo'lsa «Ma'lumot topilmadi» emas — qayta urinish (1.9, audit 2.6).
                <LoadErrorState colSpan={9} onRetry={() => refetch()} retrying={isFetching} />
              ) : visiblePayments.length === 0 ? (
                <tr className="table-empty-row">
                  <td colSpan={9}>{t('payments.noData')}</td>
                </tr>
              ) : (
                visiblePayments.map((p) => {
                  const {
                    fn,
                    ln,
                    fullName,
                    phone,
                    groupName,
                    dirName,
                    levelName,
                    dirColor,
                    teacherName,
                    branchName,
                    dateStr,
                    method,
                    cashierName,
                  } = derivePayment(p, lang);

                  return (
                    <tr key={p.id}>
                      <td className="payment-id-cell">{p.id}</td>
                      <td className="cell-left">
                        <div className="student-cell">
                          <div className="student-avatar">{getInitials(ln, fn)}</div>
                          <div className="student-info">
                            <h4 title={fullName}>{fullName}</h4>
                            <span>{phone}</span>
                          </div>
                        </div>
                      </td>
                      <td className="amount-cell">
                        <span className="amount-value">{formatSum(p.amount)}</span>
                        {method && (
                          <span
                            className={`payment-method-badge${method === 'cash' ? ' cash' : ' cashless'}`}
                          >
                            {paymentMethodLabel(method)}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="group-cell">
                          <span className="group-cell__name">{groupName}</span>
                          {/* Maktabga tayyorlov guruhida kurs bo'lmaydi — bo'sh «● —» qatori chiqmaydi */}
                          {dirName !== '—' && (
                            <span className="group-cell__direction">
                              <span className="direction-dot" style={{ background: dirColor }} />
                              {dirName}
                              {levelName && levelName !== '-' && (
                                <span className="level-badge">{levelName}</span>
                              )}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>{teacherName}</td>
                      <td>{branchName}</td>
                      <td>{cashierName}</td>
                      <td>{formatDateTime(dateStr)}</td>
                      <td>
                        <div className="row-actions">
                          {canShow && (
                            <button
                              className="row-action row-action--view"
                              title={t('payments.actions.view')}
                              onClick={() => setViewPayment(p)}
                            >
                              <i className="fa-solid fa-eye" />
                            </button>
                          )}
                          <Protected permission="payments.edit">
                            <button
                              className="row-action row-action--edit"
                              title={t('payments.actions.edit')}
                              onClick={() => handleOpenEdit(p)}
                            >
                              <i className="fa-solid fa-pen" />
                            </button>
                          </Protected>
                          {/* Delete tugmasi vaqtincha yopilgan, kerak bo'lganda izohdan chiqariladi
                          <Protected permission="payments.delete">
                            <button
                              className="row-action row-action--delete"
                              title={t('payments.actions.delete')}
                              onClick={() => handleDelete(p.id)}
                            >
                              <i className="fa-solid fa-trash" />
                            </button>
                          </Protected>
                          */}
                          <button
                            className="row-action row-action--print"
                            title={t('payments.actions.print')}
                            onClick={() => handlePrint(p)}
                          >
                            <i className="fa-solid fa-print" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Telefon ko'rinishi — jadval o'rniga karta ro'yxati (≤768px) */}
        <div className="responsive-cards">
          {isLoading ? (
            <div className="data-card" style={{ textAlign: 'center' }}>
              {t('payments.loading')}
            </div>
          ) : isLoadingError ? (
            <LoadErrorState onRetry={() => refetch()} retrying={isFetching} />
          ) : visiblePayments.length === 0 ? (
            <div className="data-card" style={{ textAlign: 'center' }}>
              {t('payments.noData')}
            </div>
          ) : (
            visiblePayments.map((p) => {
              const d = derivePayment(p, lang);
              return (
                <div key={p.id} className="data-card">
                  <div className="data-card__head">
                    <span className="data-card__title">{d.fullName}</span>
                  </div>
                  <div className="data-card__actions">
                      {canShow && (
                        <button
                          className="row-action row-action--view"
                          title={t('payments.actions.view')}
                          onClick={() => setViewPayment(p)}
                        >
                          <i className="fa-solid fa-eye" />
                        </button>
                      )}
                      <Protected permission="payments.edit">
                        <button
                          className="row-action row-action--edit"
                          title={t('payments.actions.edit')}
                          onClick={() => handleOpenEdit(p)}
                        >
                          <i className="fa-solid fa-pen" />
                        </button>
                      </Protected>
                      <button
                        className="row-action row-action--print"
                        title={t('payments.actions.print')}
                        onClick={() => handlePrint(p)}
                      >
                        <i className="fa-solid fa-print" />
                      </button>
                    </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.id')}</span>
                    <span className="data-card__value">{p.id}</span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.amount')}</span>
                    <span className="data-card__value">
                      {formatSum(p.amount)}
                      {d.method && (
                        <span
                          className={`payment-method-badge${d.method === 'cash' ? ' cash' : ' cashless'}`}
                          style={{ marginLeft: 8 }}
                        >
                          {paymentMethodLabel(d.method)}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.group')}</span>
                    <span className="data-card__value">
                      {d.groupName}
                      {d.dirName && d.dirName !== '—' ? ` · ${d.dirName}` : ''}
                      {d.levelName && d.levelName !== '-' ? ` · ${d.levelName}` : ''}
                    </span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.teacher')}</span>
                    <span className="data-card__value">{d.teacherName}</span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.branch')}</span>
                    <span className="data-card__value">{d.branchName}</span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.cashier')}</span>
                    <span className="data-card__value">{d.cashierName}</span>
                  </div>
                  <div className="data-card__row">
                    <span className="data-card__label">{t('payments.table.date')}</span>
                    <span className="data-card__value">{formatDateTime(d.dateStr)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Yuklanmagan ro'yxat uchun «0 so'm» jami haqiqiy raqamdek ko'rinmasin (1.9, audit 2.6). */}
        {!isLoading && !isLoadingError && (
          <div className="payments-summary" aria-live="polite">
            <div className="payments-summary__item payments-summary__item--cash">
              <span className="payments-summary__label">{t('payments.summary.cash')}</span>
              <span className="payments-summary__value">
                {formatSum(summary.cash)} {t('payments.summary.currency')}
              </span>
            </div>
            <div className="payments-summary__item payments-summary__item--cashless">
              <span className="payments-summary__label">{t('payments.summary.cashless')}</span>
              <span className="payments-summary__value">
                {formatSum(summary.cashless)} {t('payments.summary.currency')}
              </span>
            </div>
            <div className="payments-summary__item">
              <span className="payments-summary__label">{t('payments.summary.count')}</span>
              <span className="payments-summary__value">
                {t('payments.summary.countValue', { count: summary.count })}
              </span>
            </div>
            <div className="payments-summary__item payments-summary__item--total">
              <span className="payments-summary__label">{t('payments.summary.total')}</span>
              <span className="payments-summary__value">
                {formatSum(summary.total)} {t('payments.summary.currency')}
              </span>
            </div>
          </div>
        )}

        {payTotal > 0 && (
          <Pagination
            currentPage={paySafePage}
            lastPage={payLastPage}
            total={payTotal}
            from={payFrom}
            to={payTo}
            onPageChange={setPayPage}
            pageSize={payPerPage}
            onPageSizeChange={(size) => {
              setPayPerPage(size);
              setPayPage(1);
            }}
          />
        )}
      </div>

      <PaymentModal
        opened={opened}
        onClose={() => setOpened(false)}
        onSave={handleSave}
        payment={editingPayment}
        isSaving={updateMutation.isPending}
      />

      {chekData && (
        <Suspense fallback={null}>
          <Chek data={chekData} onClose={() => setChekData(null)} />
        </Suspense>
      )}

      {viewPayment && (
        <RecordViewModal
          title={t('viewModal.title.payment', 'To‘lov ma’lumotlari')}
          fields={paymentViewFields(viewPayment)}
          onClose={() => setViewPayment(null)}
        />
      )}
    </section>
  );
}
