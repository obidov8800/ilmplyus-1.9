import { useTranslation } from 'react-i18next';
import './LoadErrorState.css';

interface LoadErrorStateProps {
  /** Jadval ichida — shu ustunlar soniga cho'zilgan qator (`<tr>`). Berilmasa oddiy blok chiziladi. */
  colSpan?: number;
  /** «Qayta urinish» — odatda `useQuery` ning `refetch`i. Berilmasa tugma chiqmaydi. */
  onRetry?: () => void;
  /** Qayta so'rov ketayotganda tugma o'chiq turadi (`isFetching`). */
  retrying?: boolean;
  /** Maxsus matn (standart: «Ma'lumotni yuklab bo'lmadi»). */
  message?: string;
}

/**
 * So'rov xato bilan tugaganda «ma'lumot yo'q» / «0» o'rniga ko'rsatiladi — foydalanuvchi bo'sh ro'yxatni haqiqiy
 * holat deb o'ylamasin, qayta urinib ko'ra olsin (1.9, audit 2.6). `EmptyState` qo'yiladigan joyga qo'yiladi.
 */
export default function LoadErrorState({ colSpan, onRetry, retrying = false, message }: LoadErrorStateProps) {
  const { t } = useTranslation();
  const body = (
    <div className="les-box" role="alert">
      <i className="fa-solid fa-triangle-exclamation les-icon" aria-hidden="true" />
      <p className="les-text">{message ?? t('common.loadFailed', 'Ma’lumotni yuklab bo‘lmadi')}</p>
      {onRetry && (
        <button type="button" className="les-retry" onClick={() => onRetry()} disabled={retrying}>
          <i className={`fa-solid fa-rotate-right${retrying ? ' fa-spin' : ''}`} aria-hidden="true" />
          {t('common.retry', 'Qayta urinish')}
        </button>
      )}
    </div>
  );
  if (colSpan === undefined) return body;
  return (
    <tr>
      <td colSpan={colSpan} className="empty-state-cell les-cell">
        {body}
      </td>
    </tr>
  );
}
