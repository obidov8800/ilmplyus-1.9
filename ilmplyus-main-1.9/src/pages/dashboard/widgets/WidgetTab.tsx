import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { MainTab } from '@/store/useDashboardSettings';
import useAuthStore from '@/store/useAuthStore';
import LoadErrorState from '@/components/LoadErrorState';
import WidgetGrid from '../WidgetGrid';
import { SectionNodesContext } from './sectionContext';
import { useDashboardWidgets } from './useDashboardWidgets';
import { WIDGET_REGISTRY } from './registry';

/** Vidjet manbasi — `useQuery` natijasi (yoki bir nechta so'rovning yig'indisi) dan kerakli maydonlar. */
export interface WidgetSource {
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  data?: unknown;
  error?: unknown;
  refetch: () => unknown;
}

const isForbidden = (error: unknown) =>
  (error as { response?: { status?: number } } | null)?.response?.status === 403;

/** Manba umuman kelmadi (keshda eski ma'lumot ham yo'q). 403 — «ruxsat yo'q», qayta urinish foyda bermaydi. */
const sourceFailed = (q: WidgetSource) => q.isError && q.data === undefined && !isForbidden(q.error);

/**
 * Manbasi yuklanayotgan yoki yuklanmagan vidjet o'rniga — o'sha kartaning sarlavhasi bilan «…» yoki «Yuklanmadi,
 * qayta urinish». Ilgari bunday paytda karta haqiqiy raqamdek «0 so'm», «0 o'quvchi» ko'rsatardi (1.9, audit 2.6).
 * Hamma manba tayyor bo'lsa — `null` (vidjetning o'zi chiziladi).
 */
function sourceStateNode(
  id: string,
  list: WidgetSource[],
  waitingPermissions: boolean,
  t: TFunction,
): ReactNode | null {
  const failed = list.filter(sourceFailed);
  const loading = waitingPermissions || list.some((q) => q.isLoading);
  if (!failed.length && !loading) return null;

  const def = WIDGET_REGISTRY.find((w) => w.id === id);
  const title = def ? t(def.titleKey) : '';
  // 3 ustunli bloklar — statistika kartasi, qolganlari — sarlavhali karta (diagramma, jadval).
  const isStat = (def?.defaultCols ?? 12) <= 3;

  const body = failed.length ? (
    <LoadErrorState
      onRetry={() => failed.forEach((q) => void q.refetch())}
      retrying={failed.some((q) => q.isFetching)}
    />
  ) : isStat ? (
    <p className="dash-stat-card__value">…</p>
  ) : (
    <div className="dash-empty">{t('dashboard.common.loading')}</div>
  );

  return isStat ? (
    <div className="dash-stat-card">
      <p className="dash-stat-card__label">{title}</p>
      {body}
    </div>
  ) : (
    <div className="dash-card">
      <h3 className="dash-card__title">{title}</h3>
      {body}
    </div>
  );
}

interface WidgetTabProps {
  tab: MainTab;
  /** Tab komponenti hisoblagan bloklar (vidjet id → eski dizayndagi JSX). */
  nodes: Record<string, ReactNode>;
  /**
   * Vidjet id → u o'qiydigan so'rovlar. Ulardan biri yuklanayotgan bo'lsa «…», yuklanmagan bo'lsa «Qayta urinish»
   * ko'rsatiladi (1.9, audit 2.6). Ro'yxatda yo'q vidjet doim o'zi chiziladi.
   */
  sources?: Partial<Record<string, WidgetSource[]>>;
  /** Joylashtirish rejimi (sudrash, o'lcham, olib tashlash/qo'shish). */
  editing: boolean;
}

/**
 * Eski (5 tabli) dizayndagi tab mazmunini vidjet gridida chiqaradi. Ma'lumot va holat
 * tab komponentida qoladi (eskidagidek), shu yerda faqat bloklarning joylashuvi:
 * tartib, kenglik, balandlik, olib tashlash — har foydalanuvchi uchun, har tab uchun.
 */
export default function WidgetTab({ tab, nodes, sources, editing }: WidgetTabProps) {
  const { t } = useTranslation();
  const widgets = useDashboardWidgets(tab);
  // Ruxsatlar hali kelmagan bo'lsa so'rovlar yuborilmagan (`useGatedQuery`) — bu payt ham «0» emas, «…».
  const permissionsLoaded = useAuthStore((s) => s.permissionsLoaded);

  const shown: Record<string, ReactNode> = sources
    ? Object.fromEntries(
        Object.entries(nodes).map(([id, node]) => {
          const list = sources[id];
          const state = list ? sourceStateNode(id, list, !permissionsLoaded, t) : null;
          return [id, state ?? node];
        }),
      )
    : nodes;

  return (
    <SectionNodesContext.Provider value={shown}>
      {/* `dash-tab-content` — PDF eksport shu konteynerni oladi. */}
      <div className="dash-tab-content">
        {/* `key` — tab almashganda surish/cho'zish/"qo'shish" holati tozalanadi. */}
        <WidgetGrid key={tab} api={widgets} editing={editing} />
      </div>
    </SectionNodesContext.Provider>
  );
}
