import { useState } from 'react';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { API } from '@/api/api';
import '../finance/finance.css';
import './debts.css';
import { useTranslation } from 'react-i18next';
import PageTitle from '@/components/PageTitle';
import { getLocalized } from '@/utils/getLocalized';
import TableSkeleton from '@/components/TableSkeleton';
import EmptyState from '@/components/EmptyState';
import LoadErrorState from '@/components/LoadErrorState';
import PaginationBar from '@/components/Pagination/PaginationBar';
import { Protected } from '@/components/Protected';
import { usePermission } from '@/hooks/usePermission';
import { useShowPermission } from '@/hooks/useShowPermission';
import { useOptions } from '@/hooks/useOptions';
import type { Branch } from '@/types/common.types';
import { formatDateTime, toTashkentDate } from '@/utils/date';
import StatusBadge from '@/components/StatusBadge';
import { statusTone } from '@/utils/statusTone';
import ConfirmModal from '@/components/ConfirmModal';
import MoneyAmountInput from '@/components/MoneyAmountInput';
import { isMoneyInputInvalid, parseMoneyAmount } from '@/utils/moneyAmount';

// ─── Local Type Definitions ──────────────────────────────────────────────────

interface Jamgarma {
  id: number;
  name_uz?: string;
  name_ru?: string;
  name_en?: string;
  section_uz?: string;
  jamgarma_fund_type?: string;
  status: 'active' | 'inactive' | 'frozen';
  /** Balanslar faqat `jamgarmas.view` bilan (`/jamgarmas`); `/options` zaxirasida yo'q. */
  cash_balance?: number;
  non_cash_balance?: number;
  total_balance?: number;
  branch_id?: number;
  branch?: Branch;
  created_at?: string;
}

type DebtType = 'give' | 'return' | 'forgive';
type DebtStatus = 'pending' | 'sent' | 'approved' | 'rejected' | 'cancelled';

interface DebtTransferRecord {
  id: number;
  giver_jamgarma_id: number;
  receiver_jamgarma_id: number;
  cash_amount: number;
  non_cash_amount: number;
  amount: number;
  description?: string;
  status: DebtStatus;
  sender_name?: string;
  sender_date?: string;
  approver_name?: string;
  approver_date?: string;
  rejecter_name?: string;
  rejecter_date?: string;
  created_at: string;
  giver_jamgarma?: Jamgarma;
  receiver_jamgarma?: Jamgarma;
}

interface DebtTransfer extends DebtTransferRecord {
  type: DebtType;
}


const SECTION_OPTIONS: Record<string, string> = {
  harmless_point: "Zararsiz ishlash nuqtasi",
  marginal_income: "Marjinal daromad",
  adjusted_income: "Muvofiqlashtirilgan daromad (MD)",
};

// Real backend resources — each debt "type" maps to its own endpoint group.
const ENDPOINT_MAP: Record<DebtType, string> = {
  give: '/jamgarma-loans',
  return: '/jamgarma-loan-repayments',
  forgive: '/jamgarma-loan-forfeitures',
};

// Permission module slug per debt type — actions are `${module}.view|create|approve|reject|cancel`.
const PERMISSION_MODULE: Record<DebtType, string> = {
  give: 'jamgarma_loans',
  return: 'jamgarma_loan_repayments',
  forgive: 'jamgarma_loan_forfeitures',
};

const isPendingStatus = (status: DebtStatus) => status === 'pending' || status === 'sent';

// ─── Raw API Shape → Component Shape ──────────────────────────────────────────
// The backend returns lender/borrower funds, total_amount, notes and nested
// person objects. The component works with giver/receiver, amount, description
// and flat person names, so every raw record is normalized on fetch.

interface RawPerson {
  id?: number | null;
  full_name?: string | null;
  username?: string | null;
}

interface RawDebtRecord {
  id: number;
  // Each endpoint names the two funds differently:
  //   loans:       lender_jamgarma   / borrower_jamgarma
  //   repayments:  repayer_jamgarma  / receiver_jamgarma
  //   forfeitures: forgiver_jamgarma / forgiven_jamgarma
  lender_jamgarma?: Jamgarma;
  borrower_jamgarma?: Jamgarma;
  repayer_jamgarma?: Jamgarma;
  receiver_jamgarma?: Jamgarma;
  forgiver_jamgarma?: Jamgarma;
  forgiven_jamgarma?: Jamgarma;
  cash_amount?: number;
  non_cash_amount?: number;
  total_amount?: number;
  notes?: string | null;
  status: DebtStatus;
  sent_by?: RawPerson | null;
  sent_at?: string | null;
  approved_by?: RawPerson | null;
  approved_at?: string | null;
  rejected_by?: RawPerson | null;
  rejected_at?: string | null;
  cancelled_by?: RawPerson | null;
  cancelled_at?: string | null;
  created_at: string;
}

const normalizeDebtRecord = (r: RawDebtRecord): DebtTransferRecord => {
  // Pick whichever fund fields the endpoint provided.
  const giver = r.lender_jamgarma ?? r.repayer_jamgarma ?? r.forgiver_jamgarma;
  const receiver = r.borrower_jamgarma ?? r.receiver_jamgarma ?? r.forgiven_jamgarma;
  return {
  id: r.id,
  giver_jamgarma_id: giver?.id ?? 0,
  receiver_jamgarma_id: receiver?.id ?? 0,
  cash_amount: r.cash_amount ?? 0,
  non_cash_amount: r.non_cash_amount ?? 0,
  amount: r.total_amount ?? 0,
  description: r.notes ?? '',
  status: r.status,
  sender_name: r.sent_by?.full_name ?? undefined,
  sender_date: r.sent_at ?? undefined,
  approver_name: r.approved_by?.full_name ?? undefined,
  approver_date: r.approved_at ?? undefined,
  rejecter_name: r.rejected_by?.full_name ?? r.cancelled_by?.full_name ?? undefined,
  rejecter_date: r.rejected_at ?? r.cancelled_at ?? undefined,
  created_at: r.created_at,
  giver_jamgarma: giver,
  receiver_jamgarma: receiver,
  };
};

const extractRecords = (data: unknown): DebtTransferRecord[] => {
  const arr = Array.isArray(data)
    ? data
    : ((data as { data?: RawDebtRecord[] })?.data ?? []);
  return (arr as RawDebtRecord[]).map(normalizeDebtRecord);
};

type DebtsView = 'list' | 'select-type' | 'create';

// Sahifalash — umumiy `PaginationBar` (barcha jadval sahifalarida bir xil).

// ─── Main Component ──────────────────────────────────────────────────────────

const DebtsPage = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  // Create permissions per transfer type (drives the "create" button + type picker).
  const canCreateGive = usePermission('jamgarma_loans.create');
  const canCreateReturn = usePermission('jamgarma_loan_repayments.create');
  const canCreateForgive = usePermission('jamgarma_loan_forfeitures.create');
  const canCreateAny = canCreateGive || canCreateReturn || canCreateForgive;
  const canCreateType: Record<DebtType, boolean> = {
    give: canCreateGive,
    return: canCreateReturn,
    forgive: canCreateForgive,
  };
  // Tafsilot oynasi tayyor edi, lekin hech qayerdan ochilmasdi — endi har turning o'z `show` ruxsati bilan
  // ko'z tugmasi (B-23: `show` bazada bo'lmasa `view`) (1.9, audit 1.1).
  const canShowGive = useShowPermission('jamgarma_loans');
  const canShowReturn = useShowPermission('jamgarma_loan_repayments');
  const canShowForgive = useShowPermission('jamgarma_loan_forfeitures');
  const canShowType: Record<DebtType, boolean> = {
    give: canShowGive,
    return: canShowReturn,
    forgive: canShowForgive,
  };

  // ── View state ──────────────────────────────────────────────────
  const [view, setView] = useState<DebtsView>('list');
  const [transferType, setTransferType] = useState<DebtType>('give');

  // ── List UI state ───────────────────────────────────────────────
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewingTransfer, setViewingTransfer] = useState<DebtTransfer | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);

  // ── Filter panel state (all client-side, no refetch) ────────────
  const [showFilter, setShowFilter] = useState(false);
  const [filterFund, setFilterFund] = useState('');
  const [filterCashier, setFilterCashier] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterDate, setFilterDate] = useState('');
  const [filterBranch, setFilterBranch] = useState('');

  // ── Form state ──────────────────────────────────────────────────
  const [form, setForm] = useState({
    giver_jamgarma_id: '',
    receiver_jamgarma_id: '',
    loan_id: '',
    cash_amount: '',
    non_cash_amount: '',
    description: '',
  });
  // Tasdiqlash / rad etish ilgari bitta bosishda, so'rovsiz ketardi — endi avval
  // tasdiq oynasi chiqadi, shu yerda qaysi amal kutilayotgani turadi (1.9, audit 3.17).
  const [pendingAction, setPendingAction] = useState<{
    action: 'approve' | 'reject';
    id: number;
    type: DebtType;
  } | null>(null);

  // ─── API Queries ──────────────────────────────────────────────────────────

  // «Ruxsati yo'q so'rov yuborilmaydi»: jamg'armalar `jamgarmas.view` bo'lsa `/jamgarmas` (balans bilan), bo'lmasa
  // tanlov ro'yxatidan (balanssiz); uch ro'yxat — har biri o'z ruxsati bilan.
  const canViewJamgarmas = usePermission('jamgarmas.view');
  const canViewLoans = usePermission('jamgarma_loans.view');
  const canViewRepayments = usePermission('jamgarma_loan_repayments.view');
  const canViewForfeitures = usePermission('jamgarma_loan_forfeitures.view');
  const { data: fullJamgarmas = [] } = useQuery<Jamgarma[]>({
    queryKey: ['jamgarmas'],
    queryFn: async () => {
      const { data } = await API.get('/jamgarmas');
      return Array.isArray(data) ? data : (data?.data ?? []);
    },
    enabled: canViewJamgarmas,
    staleTime: 1000 * 60 * 5,
    placeholderData: keepPreviousData,
  });
  const { data: jamgarmaOptions = [] } = useOptions('jamgarmas', undefined, { enabled: !canViewJamgarmas });
  const jamgarmas: Jamgarma[] = canViewJamgarmas
    ? fullJamgarmas
    : jamgarmaOptions.map((o) => ({ id: o.id, name_uz: o.label, status: 'active', branch_id: o.branch_id }) as Jamgarma);

  const {
    data: loans = [],
    isLoading: loansLoading,
    isError: loansError,
    refetch: refetchLoans,
    isFetching: loansFetching,
  } = useQuery<DebtTransferRecord[]>({
    queryKey: ['jamgarma-loans'],
    queryFn: async () => {
      const { data } = await API.get('/jamgarma-loans');
      return extractRecords(data);
    },
    enabled: canViewLoans,
    placeholderData: keepPreviousData,
  });

  const {
    data: repayments = [],
    isLoading: repaymentsLoading,
    isError: repaymentsError,
    refetch: refetchRepayments,
    isFetching: repaymentsFetching,
  } = useQuery<DebtTransferRecord[]>({
    queryKey: ['jamgarma-loan-repayments'],
    queryFn: async () => {
      const { data } = await API.get('/jamgarma-loan-repayments');
      return extractRecords(data);
    },
    enabled: canViewRepayments,
    placeholderData: keepPreviousData,
  });

  const {
    data: forfeitures = [],
    isLoading: forfeituresLoading,
    isError: forfeituresError,
    refetch: refetchForfeitures,
    isFetching: forfeituresFetching,
  } = useQuery<DebtTransferRecord[]>({
    queryKey: ['jamgarma-loan-forfeitures'],
    queryFn: async () => {
      const { data } = await API.get('/jamgarma-loan-forfeitures');
      return extractRecords(data);
    },
    enabled: canViewForfeitures,
    placeholderData: keepPreviousData,
  });

  const transfersLoading = loansLoading || repaymentsLoading || forfeituresLoading;
  // Uch ro'yxatdan biri yuklanmasa jadval to'liq emas — «o'tkazmalar yo'q» yoki chala ro'yxat o'rniga
  // «Qayta urinish» qatori chiqadi (1.9, audit 2.6).
  const transfersFailed = loansError || repaymentsError || forfeituresError;
  const transfersRetrying = loansFetching || repaymentsFetching || forfeituresFetching;
  const retryTransfers = () => {
    if (loansError) void refetchLoans();
    if (repaymentsError) void refetchRepayments();
    if (forfeituresError) void refetchForfeitures();
  };

  const transfers: DebtTransfer[] = [
    ...loans.map((r) => ({ ...r, type: 'give' as const })),
    ...repayments.map((r) => ({ ...r, type: 'return' as const })),
    ...forfeitures.map((r) => ({ ...r, type: 'forgive' as const })),
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  // ─── Mutations ────────────────────────────────────────────────────────────

  const resetForm = () => {
    setForm({
      giver_jamgarma_id: '',
      receiver_jamgarma_id: '',
      loan_id: '',
      cash_amount: '',
      non_cash_amount: '',
      description: '',
    });
  };

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['jamgarma-loans'] });
    queryClient.invalidateQueries({ queryKey: ['jamgarma-loan-repayments'] });
    queryClient.invalidateQueries({ queryKey: ['jamgarma-loan-forfeitures'] });
    queryClient.invalidateQueries({ queryKey: ['jamgarmas'] });
  };

  const createTransferMutation = useMutation({
    mutationFn: async (payload: object) => {
      const { data } = await API.post(ENDPOINT_MAP[transferType], payload);
      return data;
    },
    onSuccess: () => {
      invalidateAll();
      setShowConfirm(false);
      setView('list');
      resetForm();
    },
  });

  const approveMutation = useMutation({
    mutationFn: async ({ id, type }: { id: number; type: DebtType }) => {
      const { data } = await API.post(`${ENDPOINT_MAP[type]}/${id}/approve`);
      return data;
    },
    onSuccess: () => invalidateAll(),
  });

  const rejectMutation = useMutation({
    mutationFn: async ({ id, type }: { id: number; type: DebtType }) => {
      const { data } = await API.post(`${ENDPOINT_MAP[type]}/${id}/reject`);
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['jamgarma-loans'] });
    },
  });

  /** Tasdiq oynasida «Tasdiqlash» bosilganda kutilayotgan amalni yuboradi. */
  const runPendingAction = () => {
    if (!pendingAction) return;
    const mutation = pendingAction.action === 'approve' ? approveMutation : rejectMutation;
    mutation.mutate(
      { id: pendingAction.id, type: pendingAction.type },
      { onSettled: () => setPendingAction(null) },
    );
  };

  // ─── Helpers ──────────────────────────────────────────────────────────────

  const formatAmount = (val: number | string) =>
    Number(val)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  // Admin bo'ylab bir xil shakl: `DD.MM.YYYY HH:mm` (`utils/date.ts`).
  const formatDate = (dateStr?: string) => formatDateTime(dateStr, '-');

  const getStatusLabel = (status: DebtStatus) => {
    const map: Record<DebtStatus, string> = {
      pending: t('debts.statusPending'),
      sent: t('debts.statusPending'),
      approved: t('debts.statusApproved'),
      rejected: t('debts.statusRejected'),
      cancelled: t('debts.statusCancelled'),
    };
    return map[status] || status;
  };

  const getBranchLabel = (branch?: Branch) => {
    if (!branch) return '-';
    return getLocalized(branch, 'name', i18n.language) || branch.name_uz || '-';
  };

  const getJamgarmaName = (j?: Jamgarma) => {
    if (!j) return '-';
    return getLocalized(j, 'name', i18n.language) || j.name_uz || `Jam'garma #${j.id}`;
  };

  const getSectionLabel = (j?: Jamgarma) => {
    const value = j?.jamgarma_fund_type || j?.section_uz;
    if (!value) return '';
    return SECTION_OPTIONS[value] || value;
  };

  const getGiverLabel = (type: DebtType) => {
    if (type === 'give') return t('debts.giverLabelGive');
    if (type === 'return') return t('debts.giverLabelReturn');
    return t('debts.giverLabelForgive');
  };

  const getReceiverLabel = (type: DebtType) => {
    if (type === 'give') return t('debts.receiverLabelGive');
    if (type === 'return') return t('debts.receiverLabelReturn');
    return t('debts.receiverLabelForgive');
  };

  const getGiverTag = (type: DebtType) => {
    if (type === 'give') return t('debts.giverTagGive');
    if (type === 'return') return t('debts.giverTagReturn');
    return t('debts.giverTagForgive');
  };

  const getReceiverTag = (type: DebtType) => {
    if (type === 'give') return t('debts.receiverTagGive');
    if (type === 'return') return t('debts.receiverTagReturn');
    return t('debts.receiverTagForgive');
  };

  const getTypeLabel = (type: DebtType) => {
    if (type === 'give') return t('debts.typeGive');
    if (type === 'return') return t('debts.typeReturn');
    return t('debts.typeForgive');
  };

  // ─── Transfer Create Logic ─────────────────────────────────────────────────

  // Qaytarish va kechirish — mavjud TASDIQLANGAN qarzni yopadi (1.9, audit 3.7; xodimlar ilovasidagi ishlaydigan
  // usul): backend ikki jamg'armani qarzning o'zidan oladi, shuning uchun qarz tanlanadi (`loan_id`). Ilgari bu
  // yerda jamg'armalar tanlanib, backend kutmaydigan `giver_jamgarma_id` yuborilar va so'rov rad etilardi.
  const approvedLoans = loans.filter((l) => l.status === 'approved');
  const selectedLoan = approvedLoans.find((l) => l.id === Number(form.loan_id));

  // `loans` yozuvida: giver — qarz bergan (lender), receiver — qarz olgan (borrower).
  const giverJamgarma =
    transferType === 'give'
      ? jamgarmas.find((j) => j.id === Number(form.giver_jamgarma_id))
      : transferType === 'return'
        ? selectedLoan?.receiver_jamgarma
        : selectedLoan?.giver_jamgarma;
  const receiverJamgarma =
    transferType === 'give'
      ? jamgarmas.find((j) => j.id === Number(form.receiver_jamgarma_id))
      : transferType === 'return'
        ? selectedLoan?.giver_jamgarma
        : selectedLoan?.receiver_jamgarma;

  // Summa umumiy `parseMoneyAmount` bilan o'qiladi: ilgari «500.000» → 500 bo'lardi,
  // manfiy naqd summa ham o'tib ketardi. Noto'g'ri yozilgan summa yuborilmaydi (1.9, audit 3.17).
  const cashAmountNum = parseMoneyAmount(form.cash_amount) ?? 0;
  const nonCashAmountNum = parseMoneyAmount(form.non_cash_amount) ?? 0;
  const totalAmountNum = cashAmountNum + nonCashAmountNum;
  const cashInvalid = isMoneyInputInvalid(form.cash_amount);
  const nonCashInvalid = isMoneyInputInvalid(form.non_cash_amount);

  // Chegara: qarz berishda — beruvchi jamg'arma balansi, qaytarish/kechirishda — qarz summasi.
  // Balans noma'lum (tanlov ro'yxatidan) bo'lsa — chegarani backend tekshiradi.
  const maxCash = transferType === 'give' ? giverJamgarma?.cash_balance : selectedLoan?.cash_amount;
  const maxNonCash = transferType === 'give' ? giverJamgarma?.non_cash_balance : selectedLoan?.non_cash_amount;
  const cashExceeds = maxCash != null && cashAmountNum > maxCash;
  const nonCashExceeds = maxNonCash != null && nonCashAmountNum > maxNonCash;
  const partiesChosen =
    transferType === 'give' ? !!form.giver_jamgarma_id && !!form.receiver_jamgarma_id : !!form.loan_id;

  const openTypeSelect = () => setView('select-type');

  const startCreate = (type: DebtType) => {
    setTransferType(type);
    resetForm();
    setView('create');
  };

  const backToTypeSelect = () => {
    setView('select-type');
    resetForm();
  };

  const handleTransferSubmit = () => {
    if (
      !partiesChosen ||
      totalAmountNum <= 0 ||
      cashInvalid ||
      nonCashInvalid ||
      cashExceeds ||
      nonCashExceeds
    )
      return;
    setShowConfirm(true);
  };

  const confirmTransfer = () => {
    const base = {
      cash_amount: cashAmountNum,
      non_cash_amount: nonCashAmountNum,
      amount: totalAmountNum,
      notes: form.description,
    };
    if (transferType === 'give') {
      createTransferMutation.mutate({
        ...base,
        lender_jamgarma_id: Number(form.giver_jamgarma_id),
        borrower_jamgarma_id: Number(form.receiver_jamgarma_id),
      });
      return;
    }
    createTransferMutation.mutate({ ...base, loan_id: Number(form.loan_id) });
  };

  // ─── Filtered & Paginated Data ─────────────────────────────────────────────

  // Cashiers (senders) present in the loaded data — options for the filter.
  const cashierOptions = Array.from(
    new Set(transfers.map((tr) => tr.sender_name).filter((n): n is string => !!n)),
  );

  // Branches present among the loaded funds — a transfer's branch, in turn,
  // is derived from its giver/receiver fund's branch (no direct branch_id
  // on the transfer record itself).
  const branchFilterOptions = Array.from(
    new Map(jamgarmas.filter((j) => j.branch).map((j) => [j.branch!.id, j.branch!])).values(),
  );

  const activeFilterCount =
    (filterFund ? 1 : 0) +
    (filterCashier ? 1 : 0) +
    (filterStatus ? 1 : 0) +
    (filterDate ? 1 : 0) +
    (filterBranch ? 1 : 0);

  const clearFilters = () => {
    setFilterFund('');
    setFilterCashier('');
    setFilterStatus('');
    setFilterDate('');
    setFilterBranch('');
    setPage(1);
  };

  // All filtering happens client-side on the already-fetched data.
  const filteredTransfers = (() => {
    const q = search.trim().toLowerCase();
    return transfers.filter((tr) => {
      if (q) {
        const matches =
          tr.description?.toLowerCase().includes(q) ||
          getJamgarmaName(tr.giver_jamgarma).toLowerCase().includes(q) ||
          getJamgarmaName(tr.receiver_jamgarma).toLowerCase().includes(q);
        if (!matches) return false;
      }
      if (filterFund) {
        const fid = Number(filterFund);
        if (tr.giver_jamgarma_id !== fid && tr.receiver_jamgarma_id !== fid) return false;
      }
      if (filterCashier && tr.sender_name !== filterCashier) return false;
      // «Kutilmoqda» jadvalda `sent` holatini ham bildiradi — filtr ham ikkalasini qamrab oladi.
      if (filterStatus && (filterStatus === 'pending' ? !isPendingStatus(tr.status) : tr.status !== filterStatus)) return false;
      if (filterDate && toTashkentDate(tr.created_at) !== filterDate) return false;
      if (filterBranch) {
        const bid = Number(filterBranch);
        if (tr.giver_jamgarma?.branch_id !== bid && tr.receiver_jamgarma?.branch_id !== bid) {
          return false;
        }
      }
      return true;
    });
  })();

  const lastPage = Math.max(1, Math.ceil(filteredTransfers.length / pageSize));
  const safePage = Math.min(page, lastPage);

  const paginatedTransfers = (() => {
    const start = (safePage - 1) * pageSize;
    return filteredTransfers.slice(start, start + pageSize);
  })();

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <section className="finances debts container">
      <PageTitle title={t('aside.debts')} icon="fa-hand-holding-dollar" />

      {/* ── View Transfer Detail Modal ───────────────────────────── */}
      {viewingTransfer && (
        <div className="fin-modal-overlay" onClick={() => setViewingTransfer(null)}>
          <div className="fin-detail-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fin-detail-header">
              <i className="fa-solid fa-right-left fin-detail-icon" />
              <h3>{t('debts.detailsTitle')}</h3>
            </div>
            <div className="fin-detail-rows">
              <div className="fin-detail-row">
                <span>{t('debts.id')}</span>
                <span>{viewingTransfer.id}</span>
              </div>
              <div className="fin-detail-row">
                <span>{t('debts.transferType')}</span>
                <span>{getTypeLabel(viewingTransfer.type)}</span>
              </div>
              <div className="fin-detail-row">
                <span>{getGiverLabel(viewingTransfer.type)}</span>
                <span>{getJamgarmaName(viewingTransfer.giver_jamgarma)}</span>
              </div>
              <div className="fin-detail-row">
                <span>{getReceiverLabel(viewingTransfer.type)}</span>
                <span>{getJamgarmaName(viewingTransfer.receiver_jamgarma)}</span>
              </div>
              <div className="fin-detail-row">
                <span>{t('debts.cashAmount')}</span>
                <span className="fin-text-green">{formatAmount(viewingTransfer.cash_amount)} UZS</span>
              </div>
              <div className="fin-detail-row">
                <span>{t('debts.nonCashAmount')}</span>
                <span className="fin-text-green">
                  {formatAmount(viewingTransfer.non_cash_amount)} UZS
                </span>
              </div>
              <div className="fin-detail-row">
                <span>{t('debts.totalAmount')}</span>
                <span className="fin-text-orange">{formatAmount(viewingTransfer.amount)} UZS</span>
              </div>
              <div className="fin-detail-row">
                <span>{t('debts.status')}</span>
                <span
                  className={
                    viewingTransfer.status === 'approved'
                      ? 'fin-text-green'
                      : viewingTransfer.status === 'rejected'
                        ? 'fin-text-red'
                        : 'fin-text-orange'
                  }
                >
                  {getStatusLabel(viewingTransfer.status)}
                </span>
              </div>
              {viewingTransfer.sender_name && (
                <div className="fin-detail-row">
                  <span>{t('debts.senderPerson')}</span>
                  <span>
                    {viewingTransfer.sender_name}
                    {viewingTransfer.sender_date ? ` (${formatDate(viewingTransfer.sender_date)})` : ''}
                  </span>
                </div>
              )}
              {viewingTransfer.approver_name && (
                <div className="fin-detail-row">
                  <span>{t('debts.approverPerson')}</span>
                  <span>
                    {viewingTransfer.approver_name}
                    {viewingTransfer.approver_date
                      ? ` (${formatDate(viewingTransfer.approver_date)})`
                      : ''}
                  </span>
                </div>
              )}
              {viewingTransfer.rejecter_name && (
                <div className="fin-detail-row">
                  <span>{t('debts.rejecterPerson')}</span>
                  <span>
                    {viewingTransfer.rejecter_name}
                    {viewingTransfer.rejecter_date
                      ? ` (${formatDate(viewingTransfer.rejecter_date)})`
                      : ''}
                  </span>
                </div>
              )}
              {viewingTransfer.description && (
                <div className="fin-detail-row">
                  <span>{t('debts.description')}</span>
                  <span>{viewingTransfer.description}</span>
                </div>
              )}
              <div className="fin-detail-row">
                <span>{t('debts.createdAt')}</span>
                <span>{formatDate(viewingTransfer.created_at)}</span>
              </div>
            </div>
            <div className="fin-modal-actions">
              <button className="fin-btn-cancel" onClick={() => setViewingTransfer(null)}>
                {t('debts.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm Transfer Modal ────────────────────────────────── */}
      {showConfirm && (
        <div className="fin-modal-overlay" onClick={() => setShowConfirm(false)}>
          <div className="fin-modal fin-modal-sm" onClick={(e) => e.stopPropagation()}>
            <p className="fin-confirm-text">{t('debts.confirmTransfer')}</p>
            <div className="fin-modal-actions">
              <button
                className="fin-btn-save"
                onClick={confirmTransfer}
                disabled={createTransferMutation.isPending}
              >
                {createTransferMutation.isPending ? t('debts.saving') : t('debts.confirm')}
              </button>
              <button className="fin-btn-cancel" onClick={() => setShowConfirm(false)}>
                {t('debts.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Tasdiqlash / rad etishdan oldin so'rov (1.9, audit 3.17) ── */}
      <ConfirmModal
        open={pendingAction !== null}
        title={pendingAction?.action === 'reject' ? t('debts.reject') : t('debts.approve')}
        message={
          pendingAction?.action === 'reject'
            ? t('debts.rejectConfirm', "So'rovni rad etasizmi?")
            : t(
                'debts.approveConfirm',
                "So'rovni tasdiqlaysizmi? Tasdiqlangach jamg'armalar balansi o'zgaradi.",
              )
        }
        confirmLabel={pendingAction?.action === 'reject' ? t('debts.reject') : t('debts.approve')}
        cancelLabel={t('debts.cancel')}
        tone={pendingAction?.action === 'reject' ? 'danger' : 'success'}
        busy={approveMutation.isPending || rejectMutation.isPending}
        onConfirm={runPendingAction}
        onCancel={() => setPendingAction(null)}
      />

      {/* ══════════════════════════════════════════════════════════════
          LIST VIEW
         ══════════════════════════════════════════════════════════════ */}
      {view === 'list' && (
        <>
          <div className="fin-toolbar">
            <div className="fin-search-box">
              <input
                placeholder={t('debts.searchPlaceholder')}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
              <i className="fa-solid fa-magnifying-glass" />
            </div>
            <div className="debts-filter-wrap">
              <button
                className={`fin-btn-filter${activeFilterCount ? ' debts-filter-active' : ''}`}
                onClick={() => setShowFilter((v) => !v)}
              >
                <i className="fa-solid fa-filter" />
                {t('debts.filter')}
                {activeFilterCount > 0 && (
                  <span className="debts-filter-badge">{activeFilterCount}</span>
                )}
              </button>

              {showFilter && (
                <>
                  <div
                    className="debts-filter-backdrop"
                    onClick={() => setShowFilter(false)}
                  />
                  <div className="debts-filter-panel">
                    <div className="debts-filter-head">
                      <h4>{t('debts.filter')}</h4>
                      <button
                        className="debts-filter-close"
                        onClick={() => setShowFilter(false)}
                        aria-label={t('debts.close')}
                      >
                        <i className="fa-solid fa-xmark" />
                      </button>
                    </div>

                    <div className="debts-filter-group">
                      <label>{t('debts.branch', 'Filial')}</label>
                      <select
                        value={filterBranch}
                        onChange={(e) => {
                          setFilterBranch(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{t('debts.filterAll')}</option>
                        {branchFilterOptions.map((b) => (
                          <option key={b.id} value={b.id}>
                            {getLocalized(b, 'name', i18n.language)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="debts-filter-group">
                      <label>{t('debts.filterByFund')}</label>
                      <select
                        value={filterFund}
                        onChange={(e) => {
                          setFilterFund(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{t('debts.filterAll')}</option>
                        {jamgarmas.map((j) => (
                          <option key={j.id} value={j.id}>
                            {getJamgarmaName(j)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="debts-filter-group">
                      <label>{t('debts.filterByCashier')}</label>
                      <select
                        value={filterCashier}
                        onChange={(e) => {
                          setFilterCashier(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{t('debts.filterAll')}</option>
                        {cashierOptions.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="debts-filter-group">
                      <label>{t('debts.filterByStatus')}</label>
                      <select
                        value={filterStatus}
                        onChange={(e) => {
                          setFilterStatus(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{t('debts.filterAll')}</option>
                        <option value="pending">{t('debts.statusPending')}</option>
                        <option value="approved">{t('debts.statusApproved')}</option>
                        <option value="rejected">{t('debts.statusRejected')}</option>
                        <option value="cancelled">{t('debts.statusCancelled')}</option>
                      </select>
                    </div>

                    <div className="debts-filter-group">
                      <label>{t('debts.filterByDate')}</label>
                      <input
                        type="date"
                        value={filterDate}
                        onChange={(e) => {
                          setFilterDate(e.target.value);
                          setPage(1);
                        }}
                      />
                    </div>

                    <button className="debts-filter-clear" onClick={clearFilters}>
                      <i className="fa-solid fa-eraser" />
                      {t('debts.filterClear')}
                    </button>
                  </div>
                </>
              )}
            </div>
            {canCreateAny && (
              <button className="fin-btn-add" onClick={openTypeSelect}>
                {t('debts.createTransfer')}
              </button>
            )}
          </div>

          <div className="fin-table-wrapper">
            <table className="fin-table fin-transfers-table debts-transfers-table">
              <thead>
                <tr>
                  <th>{t('debts.id')}</th>
                  <th>{t('debts.giverFund')}</th>
                  <th>{t('debts.receiverFund')}</th>
                  <th>{t('debts.amount')}</th>
                  <th>{t('debts.responsiblePersons')}</th>
                  <th>{t('debts.description')}</th>
                  <th>{t('debts.status')}</th>
                  <th>{t('debts.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {transfersFailed && !transfersLoading && (
                  <LoadErrorState colSpan={8} onRetry={retryTransfers} retrying={transfersRetrying} />
                )}
                {transfersLoading ? (
                  <TableSkeleton rowCount={10} columnCount={8} />
                ) : paginatedTransfers.length > 0 ? (
                  paginatedTransfers.map((tr) => (
                    <tr key={`${tr.type}-${tr.id}`}>
                      <td>{tr.id}</td>

                      {/* Giver fund */}
                      <td>
                        <div className="debts-fund-cell">
                          <span className="debts-fund-name">
                            {getJamgarmaName(tr.giver_jamgarma)}
                          </span>
                          {getSectionLabel(tr.giver_jamgarma) && (
                            <span className="debts-fund-section">
                              {getSectionLabel(tr.giver_jamgarma)}
                            </span>
                          )}
                          <span className="debts-fund-tag">{getGiverTag(tr.type)}</span>
                        </div>
                      </td>

                      {/* Receiver fund */}
                      <td>
                        <div className="debts-fund-cell">
                          <span className="debts-fund-name">
                            {getJamgarmaName(tr.receiver_jamgarma)}
                          </span>
                          {getSectionLabel(tr.receiver_jamgarma) && (
                            <span className="debts-fund-section">
                              {getSectionLabel(tr.receiver_jamgarma)}
                            </span>
                          )}
                          <span className="debts-fund-tag">{getReceiverTag(tr.type)}</span>
                        </div>
                      </td>

                      {/* Amount */}
                      <td>
                        <div className="fin-balance-cards">
                          <span className="fin-balance-card-total fin-text-orange">
                            {formatAmount(tr.amount)} UZS
                          </span>
                          <span className="fin-balance-card fin-balance-card--cash">
                            <i className="fa-solid fa-money-bill" />
                            {formatAmount(tr.cash_amount)} UZS
                          </span>
                          <span className="fin-balance-card fin-balance-card--noncash">
                            <i className="fa-solid fa-credit-card" />
                            {formatAmount(tr.non_cash_amount)} UZS
                          </span>
                        </div>
                      </td>

                      {/* Responsible Persons */}
                      <td className="fin-responsible-cell">
                        {tr.sender_name && (
                          <div className="fin-resp-row">
                            <span className="fin-resp-label">{t('debts.senderPerson')}:</span>
                            <span className="fin-resp-name">{tr.sender_name}</span>
                            {tr.sender_date && (
                              <span className="fin-resp-date">{formatDate(tr.sender_date)}</span>
                            )}
                          </div>
                        )}
                        {tr.approver_name && (
                          <div className="fin-resp-row">
                            <span className="fin-resp-label">{t('debts.approverPerson')}:</span>
                            <span className="fin-resp-name">{tr.approver_name}</span>
                            {tr.approver_date && (
                              <span className="fin-resp-date">{formatDate(tr.approver_date)}</span>
                            )}
                          </div>
                        )}
                        {tr.rejecter_name && (
                          <div className="fin-resp-row">
                            <span className="fin-resp-label">{t('debts.rejecterPerson')}:</span>
                            <span className="fin-resp-name">{tr.rejecter_name}</span>
                            {tr.rejecter_date && (
                              <span className="fin-resp-date">{formatDate(tr.rejecter_date)}</span>
                            )}
                          </div>
                        )}
                        {!tr.sender_name && !tr.approver_name && !tr.rejecter_name && '-'}
                      </td>

                      {/* Description */}
                      <td className="fin-description-cell">{tr.description || '-'}</td>

                      {/* Status */}
                      <td>
                        <StatusBadge tone={statusTone(tr.status)}>
                          {getStatusLabel(tr.status)}
                        </StatusBadge>
                      </td>

                      {/* Actions */}
                      <td>
                        <div className="fin-actions">
                        {canShowType[tr.type] && (
                          <button
                            className="fin-action-btn fin-action-view"
                            onClick={() => setViewingTransfer(tr)}
                            title={t('viewModal.view')}
                          >
                            <i className="fa-solid fa-eye" />
                          </button>
                        )}
                        {isPendingStatus(tr.status) && (
                          <div className="fin-transfer-action-btns">
                            <Protected permission={`${PERMISSION_MODULE[tr.type]}.approve`}>
                              <button
                                className="fin-btn-approve"
                                onClick={() => setPendingAction({ action: 'approve', id: tr.id, type: tr.type })}
                                disabled={approveMutation.isPending}
                              >
                                {t('debts.approve')}
                              </button>
                            </Protected>
                            {/* Rad etish — qarz berish, qaytarish va kechirish so'rovlarining HAMMASIDA (1.9, audit 3.7;
                                xodimlar ilovasidagi kabi). Ilgari faqat qarz berishda bor edi. */}
                            <Protected permission={`${PERMISSION_MODULE[tr.type]}.reject`}>
                              <button
                                className="fin-btn-reject"
                                onClick={() => setPendingAction({ action: 'reject', id: tr.id, type: tr.type })}
                                disabled={rejectMutation.isPending}
                              >
                                {t('debts.reject')}
                              </button>
                            </Protected>
                          </div>
                        )}
                        </div>
                      </td>
                    </tr>
                  ))
                ) : transfersFailed ? null : (
                  <EmptyState colSpan={8} message={t('debts.noTransfers')} />
                )}
              </tbody>
            </table>
          </div>

          {filteredTransfers.length > 0 && (
            <PaginationBar
              page={safePage}
              totalPages={lastPage}
              total={filteredTransfers.length}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          )}
        </>
      )}

      {/* ══════════════════════════════════════════════════════════════
          SELECT TRANSFER TYPE
         ══════════════════════════════════════════════════════════════ */}
      {view === 'select-type' && (
        <div className="fin-modal-overlay" onClick={() => setView('list')}>
          <div className="fin-transfer-type-select" onClick={(e) => e.stopPropagation()}>
            <h3 className="fin-type-select-title">{t('debts.selectTransferType')}</h3>
            {canCreateType.give && (
              <button className="fin-type-btn" onClick={() => startCreate('give')}>
                {t('debts.typeGive')}
              </button>
            )}
            {canCreateType.return && (
              <button className="fin-type-btn" onClick={() => startCreate('return')}>
                {t('debts.typeReturn')}
              </button>
            )}
            {canCreateType.forgive && (
              <button className="fin-type-btn" onClick={() => startCreate('forgive')}>
                {t('debts.typeForgive')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════
          CREATE TRANSFER
         ══════════════════════════════════════════════════════════════ */}
      {view === 'create' && (
        <div className="fin-transfer-create">
          <button className="fin-back-btn" onClick={backToTypeSelect}>
            <i className="fa-solid fa-arrow-left" />
            {t('debts.back')}
          </button>

          <div className="fin-transfer-layout">
            {/* Left: Fund Cards */}
            <div className="fin-transfer-cards">
              {/* Giver Card */}
              <div className="fin-account-card">
                <div className="fin-card-header">
                  <i className="fa-solid fa-circle-info fin-card-icon" />
                  <h4>{t('debts.giverCard')}</h4>
                </div>
                {giverJamgarma ? (
                  <div className="fin-card-details">
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.id')}</span>
                      <span className="fin-card-value">{giverJamgarma.id}</span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.branch')}</span>
                      <span className="fin-card-value">{getBranchLabel(giverJamgarma.branch)}</span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.fundName')}</span>
                      <span className="fin-card-value">{getJamgarmaName(giverJamgarma)}</span>
                    </div>
                    {getSectionLabel(giverJamgarma) && (
                      <div className="fin-card-row">
                        <span className="fin-card-label">{t('debts.section')}</span>
                        <span className="fin-card-value">{getSectionLabel(giverJamgarma)}</span>
                      </div>
                    )}
                    {canViewJamgarmas && (
                      <div className="fin-card-row">
                        <span className="fin-card-label">{t('debts.currentBalance')}</span>
                        <span className="fin-card-value">
                          <span className="fin-balance-card fin-balance-card--cash">
                            <i className="fa-solid fa-money-bill" />
                            {formatAmount(giverJamgarma.cash_balance ?? 0)} UZS
                          </span>{' '}
                          <span className="fin-balance-card fin-balance-card--noncash">
                            <i className="fa-solid fa-credit-card" />
                            {formatAmount(giverJamgarma.non_cash_balance ?? 0)} UZS
                          </span>
                        </span>
                      </div>
                    )}
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.status')}</span>
                      <span
                        className={`fin-card-value ${
                          giverJamgarma.status === 'active' ? 'fin-text-green' : 'fin-text-red'
                        }`}
                      >
                        {giverJamgarma.status === 'active'
                          ? t('debts.statusActive')
                          : giverJamgarma.status === 'frozen'
                            ? t('debts.statusFrozen')
                            : t('debts.statusInactive')}
                      </span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.createdAt')}</span>
                      <span className="fin-card-value">{formatDate(giverJamgarma.created_at)}</span>
                    </div>
                  </div>
                ) : (
                  <p className="fin-card-empty">{t('debts.selectGiverFirst')}</p>
                )}
              </div>

              {/* Receiver Card */}
              <div className="fin-account-card">
                <div className="fin-card-header">
                  <i className="fa-solid fa-circle-info fin-card-icon" />
                  <h4>{t('debts.receiverCard')}</h4>
                </div>
                {receiverJamgarma ? (
                  <div className="fin-card-details">
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.id')}</span>
                      <span className="fin-card-value">{receiverJamgarma.id}</span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.branch')}</span>
                      <span className="fin-card-value">
                        {getBranchLabel(receiverJamgarma.branch)}
                      </span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.fundName')}</span>
                      <span className="fin-card-value">{getJamgarmaName(receiverJamgarma)}</span>
                    </div>
                    {getSectionLabel(receiverJamgarma) && (
                      <div className="fin-card-row">
                        <span className="fin-card-label">{t('debts.section')}</span>
                        <span className="fin-card-value">{getSectionLabel(receiverJamgarma)}</span>
                      </div>
                    )}
                    {canViewJamgarmas && (
                      <div className="fin-card-row">
                        <span className="fin-card-label">{t('debts.currentBalance')}</span>
                        <span className="fin-card-value">
                          <span className="fin-balance-card fin-balance-card--cash">
                            <i className="fa-solid fa-money-bill" />
                            {formatAmount(receiverJamgarma.cash_balance ?? 0)} UZS
                          </span>{' '}
                          <span className="fin-balance-card fin-balance-card--noncash">
                            <i className="fa-solid fa-credit-card" />
                            {formatAmount(receiverJamgarma.non_cash_balance ?? 0)} UZS
                          </span>
                        </span>
                      </div>
                    )}
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.status')}</span>
                      <span
                        className={`fin-card-value ${
                          receiverJamgarma.status === 'active' ? 'fin-text-green' : 'fin-text-red'
                        }`}
                      >
                        {receiverJamgarma.status === 'active'
                          ? t('debts.statusActive')
                          : receiverJamgarma.status === 'frozen'
                            ? t('debts.statusFrozen')
                            : t('debts.statusInactive')}
                      </span>
                    </div>
                    <div className="fin-card-row">
                      <span className="fin-card-label">{t('debts.createdAt')}</span>
                      <span className="fin-card-value">
                        {formatDate(receiverJamgarma.created_at)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="fin-card-empty">{t('debts.selectReceiverFirst')}</p>
                )}
              </div>
            </div>

            {/* Right: Transfer Form */}
            <div className="fin-transfer-form-card">
              <div className="fin-card-header">
                <i className="fa-solid fa-right-left fin-card-icon" />
                <h4>{t('debts.newTransfer')}</h4>
              </div>

              {transferType === 'give' ? (
                <>
                  <div className="fin-form-group">
                    <label>{getGiverLabel(transferType)}</label>
                    <select
                      value={form.giver_jamgarma_id}
                      onChange={(e) => setForm({ ...form, giver_jamgarma_id: e.target.value })}
                    >
                      <option value="">{t('debts.choose')}</option>
                      {jamgarmas.map((j) => (
                        <option key={j.id} value={j.id}>
                          {getJamgarmaName(j)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="fin-form-group">
                    <label>{getReceiverLabel(transferType)}</label>
                    <select
                      value={form.receiver_jamgarma_id}
                      onChange={(e) => setForm({ ...form, receiver_jamgarma_id: e.target.value })}
                    >
                      <option value="">{t('debts.choose')}</option>
                      {jamgarmas
                        .filter((j) => j.id !== Number(form.giver_jamgarma_id))
                        .map((j) => (
                          <option key={j.id} value={j.id}>
                            {getJamgarmaName(j)}
                          </option>
                        ))}
                    </select>
                  </div>
                </>
              ) : (
                <div className="fin-form-group">
                  <label>{t('debts.loanLabel')}</label>
                  <select value={form.loan_id} onChange={(e) => setForm({ ...form, loan_id: e.target.value })}>
                    <option value="">{t('debts.choose')}</option>
                    {approvedLoans.map((loan) => (
                      <option key={loan.id} value={loan.id}>
                        {getBranchLabel(loan.giver_jamgarma?.branch)} · {getJamgarmaName(loan.giver_jamgarma)} →{' '}
                        {getBranchLabel(loan.receiver_jamgarma?.branch)} · {getJamgarmaName(loan.receiver_jamgarma)}:{' '}
                        {formatAmount(loan.amount)} UZS
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="fin-form-group">
                <label>{t('debts.cashAmount')}</label>
                <div className="fin-amount-input-wrap">
                  <MoneyAmountInput
                    value={form.cash_amount}
                    onChange={(cash_amount) => setForm({ ...form, cash_amount })}
                    placeholder="0"
                    className={cashExceeds || cashInvalid ? 'fin-input-error' : ''}
                  />
                  <span className="fin-currency-badge">UZS</span>
                </div>
                {cashExceeds && maxCash != null && (
                  <span className="fin-field-error">
                    {t('debts.amountExceedsBalance')}: {formatAmount(maxCash)} UZS
                  </span>
                )}
                {cashInvalid && (
                  <span className="fin-field-error">
                    {t('debts.amountInvalid', "Summa noto'g'ri yozilgan (masalan: 500 000)")}
                  </span>
                )}
              </div>

              <div className="fin-form-group">
                <label>{t('debts.nonCashAmount')}</label>
                <div className="fin-amount-input-wrap">
                  <MoneyAmountInput
                    value={form.non_cash_amount}
                    onChange={(non_cash_amount) => setForm({ ...form, non_cash_amount })}
                    placeholder="0"
                    className={nonCashExceeds || nonCashInvalid ? 'fin-input-error' : ''}
                  />
                  <span className="fin-currency-badge">UZS</span>
                </div>
                {nonCashExceeds && maxNonCash != null && (
                  <span className="fin-field-error">
                    {t('debts.amountExceedsBalance')}: {formatAmount(maxNonCash)}{' '}
                    UZS
                  </span>
                )}
                {nonCashInvalid && (
                  <span className="fin-field-error">
                    {t('debts.amountInvalid', "Summa noto'g'ri yozilgan (masalan: 500 000)")}
                  </span>
                )}
              </div>

              <div className="fin-form-group">
                <label>{t('debts.totalAmount')}</label>
                <input type="text" readOnly value={`${formatAmount(totalAmountNum)} UZS`} className="fin-readonly-input" />
              </div>

              <div className="fin-form-group">
                <label>{t('debts.description')}</label>
                <textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={4}
                  placeholder={t('debts.descriptionPlaceholder')}
                />
              </div>

              <button
                className="fin-btn-transfer"
                onClick={handleTransferSubmit}
                disabled={
                  !partiesChosen ||
                  totalAmountNum <= 0 ||
                  cashInvalid ||
                  nonCashInvalid ||
                  cashExceeds ||
                  nonCashExceeds
                }
              >
                {t('debts.sendTransfer')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default DebtsPage;
