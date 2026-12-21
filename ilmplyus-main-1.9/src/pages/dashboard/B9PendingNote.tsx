import { useTranslation } from 'react-i18next';

/**
 * Mavjud ma'lumotdan hisoblab bo'lmaydigan ko'rsatkich o'rnida — soxta 0 yoki bo'sh grafik
 * o'rniga qisqa izoh. B-9 (`DASHBOARD_B9_READY`) gacha ishlatiladi (1.9, audit 3.18).
 */
export default function B9PendingNote({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <div className="dash-card">
      <h3 className="dash-card__title">{title}</h3>
      <div className="dash-empty">
        {t(
          'dashboard.pendingBackend',
          "Bu ko'rsatkich server tomonida hisoblash tayyor bo'lgach chiqadi",
        )}
      </div>
    </div>
  );
}
