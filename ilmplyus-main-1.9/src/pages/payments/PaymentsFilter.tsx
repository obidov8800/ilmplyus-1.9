import { useTranslation } from 'react-i18next';
import { useOptions } from '@/api/options';
import { KNOWN_METHODS, compareMethods, useCommissions } from '@/api/commissions';
import { normalizePaymentMethod, paymentMethodLabel } from '@/utils/paymentMethod';
import DateRangeInput from '@/components/DateRangeInput';
import {
  EMPTY_PAYMENT_FILTERS,
  countPaymentFilters,
  worksInBranch,
  type PaymentFilters,
} from './payments.filters';

interface PaymentsFilterProps {
  filters: PaymentFilters;
  onChange: (filters: PaymentFilters) => void;
  onClose: () => void;
}

/** Jadval sarlavhasi o'rnida chiqadigan saralash qatori. */
export default function PaymentsFilter({ filters, onChange, onClose }: PaymentsFilterProps) {
  const { t } = useTranslation();
  const activeCount = countPaymentFilters(filters);

  const { data: branches = [] } = useOptions('branches');
  const { data: groups = [] } = useOptions('groups');
  const { data: teachers = [] } = useOptions('teachers');
  const { data: cashiers = [] } = useOptions('users');

  // To'lov turlari barcha filiallar uchun umumiy. Options faqat faol usullarni
  // beradi — nofaol qilingan usuldagi eski to'lovlarni ham filtrlash uchun
  // asosiy usullar (`KNOWN_METHODS`) doim qo'shiladi.
  const { data: commissions = [] } = useCommissions();

  const methods = [
    ...new Set([
      ...KNOWN_METHODS,
      ...commissions.map((c) => normalizePaymentMethod(c.payment_method)),
    ]),
  ].sort(compareMethods);

  // Filial tanlangan bo'lsa, guruh, o'qituvchi va kassirlar ham faqat o'sha filialdan.
  const visibleGroups = filters.branch
    ? groups.filter((g) => g.branch_id === filters.branch)
    : groups;

  const visibleTeachers = teachers.filter((tch) => worksInBranch(tch, filters.branch));

  const visibleCashiers = filters.branch
    ? cashiers.filter((c) => c.branch_id === filters.branch)
    : cashiers;

  // Oddiy funksiya: `useCallback` bilan React Compiler uni optimallashtira olmasdi (lint xatosi).
  const handleBranchChange = (value: string) => {
    const branch = value ? Number(value) : null;
    // Filial almashsa, boshqa filialning guruhi/o'qituvchisi/kassiri tanlovda qolib ketmasin.
    // To'lov turi saqlanadi — u barcha filiallar uchun umumiy.
    const groupStillValid =
      !branch || groups.some((g) => g.id === filters.group && g.branch_id === branch);
    const teacherStillValid =
      !branch || teachers.some((tch) => tch.id === filters.teacher && worksInBranch(tch, branch));
    const cashierStillValid =
      !branch || cashiers.some((c) => c.id === filters.cashier && c.branch_id === branch);
    onChange({
      ...filters,
      branch,
      group: groupStillValid ? filters.group : null,
      teacher: teacherStillValid ? filters.teacher : null,
      cashier: cashierStillValid ? filters.cashier : null,
    });
  };

  return (
    <div className="pf-bar" role="group" aria-label={t('payments.filterBtn')}>
      <div className="pf-field">
        <label className="pf-label" htmlFor="pf-branch">
          {t('payments.table.branch')}
        </label>
        <select
          id="pf-branch"
          className="pf-select"
          value={filters.branch ?? ''}
          onChange={(e) => handleBranchChange(e.target.value)}
        >
          <option value="">{t('payments.filter.selectBranch')}</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
      </div>

      <div className="pf-field">
        <label className="pf-label" htmlFor="pf-group">
          {t('payments.table.group')}
        </label>
        <select
          id="pf-group"
          className="pf-select"
          value={filters.group ?? ''}
          onChange={(e) =>
            onChange({ ...filters, group: e.target.value ? Number(e.target.value) : null })
          }
        >
          <option value="">{t('payments.filter.selectGroup')}</option>
          {visibleGroups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.label}
            </option>
          ))}
        </select>
      </div>

      <div className="pf-field">
        <label className="pf-label" htmlFor="pf-teacher">
          {t('payments.table.teacher')}
        </label>
        <select
          id="pf-teacher"
          className="pf-select"
          value={filters.teacher ?? ''}
          onChange={(e) =>
            onChange({ ...filters, teacher: e.target.value ? Number(e.target.value) : null })
          }
        >
          <option value="">{t('payments.filter.selectTeacher')}</option>
          {visibleTeachers.map((tch) => (
            <option key={tch.id} value={tch.id}>
              {tch.label}
            </option>
          ))}
        </select>
      </div>

      <div className="pf-field">
        <label className="pf-label" htmlFor="pf-method">
          {t('payments.modal.paymentType')}
        </label>
        <select
          id="pf-method"
          className="pf-select"
          value={filters.method}
          onChange={(e) => onChange({ ...filters, method: e.target.value })}
        >
          <option value="">{t('payments.filter.selectMethod')}</option>
          {methods.map((m) => (
            <option key={m} value={m}>
              {paymentMethodLabel(m)}
            </option>
          ))}
        </select>
      </div>

      <div className="pf-field">
        <label className="pf-label" htmlFor="pf-cashier">
          {t('payments.table.cashier')}
        </label>
        <select
          id="pf-cashier"
          className="pf-select"
          value={filters.cashier ?? ''}
          onChange={(e) =>
            onChange({ ...filters, cashier: e.target.value ? Number(e.target.value) : null })
          }
        >
          <option value="">{t('payments.filter.selectCashier')}</option>
          {visibleCashiers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

      {/* Sana oralig'i bitta maydonda: kalendarda bitta kun yoki «sanadan — sanagacha»; ikkala chegara ham kiradi. */}
      <div className="pf-field pf-field--range">
        <label className="pf-label" htmlFor="pf-date-range">
          {t('payments.filter.dateRange')}
        </label>
        <DateRangeInput
          id="pf-date-range"
          from={filters.dateFrom}
          to={filters.dateTo}
          onChange={({ from, to }) => onChange({ ...filters, dateFrom: from, dateTo: to })}
          aria-label={t('payments.filter.dateRange')}
        />
      </div>

      <button
        type="button"
        className="pf-reset-btn"
        onClick={() => onChange(EMPTY_PAYMENT_FILTERS)}
        disabled={activeCount === 0}
      >
        {t('filterDropdown.clear')}
      </button>

      <button
        type="button"
        className="pf-close-btn"
        onClick={onClose}
        aria-label={t('payments.filter.close')}
      >
        ×
      </button>
    </div>
  );
}
