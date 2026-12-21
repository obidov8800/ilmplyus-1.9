import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { API } from '@/api/api';
import { formatSum } from '@/api/preschool';
import { useCreateMutation } from '@/hooks/useMutations';
import { paymentMethodLabel } from '@/utils/paymentMethod';
import { LID_STATUS } from '@/types/lid.types';
import { advanceLidStatus } from '@/pages/lid/lid.service';
import type { Payment, SavePaymentPayload } from '@/types/payment.types';
import AccessNotice from '@/components/AccessNotice';
import PaymentModal from './PaymentModal';
import './payments.css';

interface SavedPayment {
  /** Backend bergan to'lov ID si (javob `{ data: {...} }` yoki to'g'ridan-to'g'ri obyekt bo'lishi mumkin). */
  id?: number;
  amount: number;
  method: string;
  studentName?: string;
}

/**
 * «To'lov kiritish» — alohida sahifa (`/payments/new`).
 *
 * Nega oyna emas: bitta o'quvchiga ikki xil to'lov turidan (masalan naqd + karta) to'lov kiritilganda oyna har safar
 * yopilib, o'quvchini qaytadan qidirishga to'g'ri kelardi. Endi saqlangach shu sahifada qolinadi — o'quvchi tanlangan
 * holda, faqat summa va to'lov turi tozalanadi. Sahifadan chiqib «Orqaga» bosilsa ham forma shu holatda qaytadi
 * (`usePageState`).
 */
export default function PaymentCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Ro'yxatdan kelingan bo'lsa «Ro'yxatga qaytish» tarixda orqaga qaytadi — ro'yxatning filtr/sahifasi saqlanadi.
  const fromList = (useLocation().state as { fromList?: boolean } | null)?.fromList === true;
  const [saved, setSaved] = useState<SavedPayment[]>([]);

  const createMutation = useCreateMutation<Payment, Error, SavePaymentPayload>(
    (payload) => API.post('/payments', payload).then((r) => r.data),
    [['payments']],
  );

  const handleSave = (payload: SavePaymentPayload) =>
    createMutation.mutateAsync(payload).then(
      (created) => {
        // Javob shakli: `{...to'lov}`, `{ data: {...} }`, `{ payment: {...} }` yoki `{ data: { payment: {...} } }`.
        type Wrapped = { id?: number; data?: Wrapped; payment?: Wrapped };
        const raw = created as unknown as Wrapped | undefined;
        const payment = [raw, raw?.data, raw?.payment, raw?.data?.payment].find((p) => p?.id != null) as
          | Payment
          | undefined;
        // To'lov lidan yaratilgan o'quvchi uchun bo'lsa (`student.lid_id`), o'sha lid «To'lov» ustuniga o'tadi.
        advanceLidStatus(payment?.student?.lid_id, LID_STATUS.PAID);
        setSaved((prev) => [
          { id: payment?.id, amount: payload.amount, method: payload.payment_method, studentName: payload.full_name },
          ...prev,
        ]);
        return created;
      },
      (error) => {
        // Backend oylik narxdan oshiq to'lovni rad etsa — oylik panel yangi qoldiq bilan qayta yuklanadi.
        queryClient.invalidateQueries({ queryKey: ['payments', 'preschool-months'] });
        throw error;
      },
    );

  const banner =
    saved.length > 0 ? (
      <div className="payment-saved-banner" role="status">
        <div className="payment-saved-banner__title">
          <i className="fa-solid fa-circle-check" aria-hidden="true" /> {t('payments.newPage.savedTitle')}
        </div>
        <ul className="payment-saved-banner__list">
          {saved.map((s, i) => (
            <li key={s.id ?? `i${i}`}>
              {s.id != null && (
                <span className="payment-saved-banner__id">
                  {t('payments.table.id')}: {s.id}
                </span>
              )}
              {s.studentName ? `${s.studentName} — ` : ''}
              <b>
                {formatSum(s.amount)} {t('payments.modal.currency')}
              </b>{' '}
              ({paymentMethodLabel(s.method)})
            </li>
          ))}
        </ul>
        <div className="payment-saved-banner__hint">{t('payments.newPage.savedHint')}</div>
      </div>
    ) : null;

  return (
    <section className="payment-create-page container">
      <AccessNotice kind="branch" />
      <PaymentModal
        variant="page"
        opened
        onClose={() => (fromList ? navigate(-1) : navigate('/payments'))}
        onSave={handleSave}
        isSaving={createMutation.isPending}
        banner={banner}
      />
    </section>
  );
}
