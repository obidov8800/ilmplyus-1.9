import { Suspense, lazy, useState, type CSSProperties } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import './dashboard.css';
import DashboardFilterBar from './DashboardFilterBar';
import DashboardDetailModal from './DashboardDetailModal';
import DashboardSettingsModal from './DashboardSettingsModal';
import { useAllowedWidgets } from './widgets/useDashboardWidgets';
import useAuthStore from '@/store/useAuthStore';
import useDashboardSettings, {
  ALL_TABS,
  DASHBOARD_SETTINGS_KEY,
  type MainTab,
} from '@/store/useDashboardSettings';
import { fetchDashboardSettings } from './dashboard.service';
import { usePrefetchDashboard } from './usePrefetchDashboard';
import { resolveHomeRoute } from '@/utils/homeRoute';
import type { User } from '@/types/user.types';
import { usePageState } from '@/hooks/usePageState';
import LoadErrorState from '@/components/LoadErrorState';

// Tablar (va ulardagi grafiklar — `recharts`) alohida bo'laklarda: faqat ochilgan tab kodi yuklanadi. Ilgari 5 ta tab
// va grafik kutubxonasi panel bilan birga yuklanardi (1.9, audit 2.5).
const UmumiyTab = lazy(() => import('./UmumiyTab'));
const SotuvTab = lazy(() => import('./SotuvTab'));
const OquvchilarTab = lazy(() => import('./OquvchilarTab'));
const OqituvchilarTab = lazy(() => import('./OqituvchilarTab'));
const MoliyaTab = lazy(() => import('./MoliyaTab'));

function getRoleName(user: User | null): string {
  if (!user) return '';
  if (typeof user.role === 'string') return user.role;
  if (user.role && typeof user.role === 'object') {
    return (user.role as { name: string }).name ?? '';
  }
  return user.roles?.[0]?.name ?? '';
}

const TAB_DOTS: Record<MainTab, string> = {
  umumiy: '#3b82f6',
  sotuv: '#a855f7',
  oquvchi: '#06b6d4',
  oqituvchi: '#6366f1',
  moliya: '#22c55e',
};

const Dashboard = () => {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const permissions = useAuthStore((s) => s.permissions);
  const permissionsLoaded = useAuthStore((s) => s.permissionsLoaded);
  const { tabNames, settingsReady } = useDashboardSettings();

  const [activeTab, setActiveTab] = usePageState<MainTab>('dashboard.activeTab', 'umumiy');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  // Vidjetlarni joylashtirish rejimi (sudrash, o'lcham, olib tashlash/qo'shish) —
  // har bir foydalanuvchi o'zi uchun yoqadi.
  const [editing, setEditing] = useState(false);

  // Sozlamalar so'rovi holati (xato va «Qayta urinish» uchun) — `useDashboardSettings` bilan bir xil kalit, ikkinchi
  // so'rov ketmaydi (1.9, audit 2.6).
  const {
    isError: settingsFailed,
    isFetching: settingsFetching,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: DASHBOARD_SETTINGS_KEY,
    queryFn: fetchDashboardSettings,
    staleTime: 5 * 60 * 1000,
  });

  const roleName = getRoleName(user);
  const isAdmin = roleName === 'admin';

  // Rolga ochiq tablar: kamida bitta ruxsat etilgan vidjeti bor bo'limlar.
  const { tabs: visibleKeys, hasAnyAccess } = useAllowedWidgets();

  const defaultLabels = Object.fromEntries(
    ALL_TABS.map((key) => [key, t(`dashboard.tabs.${key}`)]),
  ) as Record<MainTab, string>;

  const visibleTabs = visibleKeys.map((key) => ({
    key,
    label: (tabNames[key] ?? '').trim() || defaultLabels[key],
    dot: TAB_DOTS[key],
  }));

  const currentTab: MainTab = visibleKeys.includes(activeTab)
    ? activeTab
    : (visibleKeys[0] ?? 'umumiy');

  const currentTabLabel =
    visibleTabs.find((tab) => tab.key === currentTab)?.label ?? defaultLabels[currentTab];

  // Faqat OCHIQ tab ma'lumoti va faqat panelga ruxsat aniqlangach (ruxsatsiz foydalanuvchida hech narsa yuklanmaydi;
  // ilgari sozlamalarni kutmasdan «Umumiy» tabning hamma manbasi tortilardi) (1.9, audit 2.1).
  usePrefetchDashboard(currentTab, hasAnyAccess);

  async function handleExportPdf() {
    const el = document.querySelector<HTMLElement>('.dashboard .dash-tab-content');
    if (!el || exportingPdf) return;
    setExportingPdf(true);
    try {
      const { exportDashboardPdf } = await import('./pdfExport');
      const stamp = new Date().toISOString().slice(0, 10);
      await exportDashboardPdf(el, `${currentTabLabel} - ${stamp}`, currentTabLabel);
    } finally {
      setExportingPdf(false);
    }
  }

  // Analitika paneliga ruxsati yo'q foydalanuvchi — bu sahifa umuman
  // ko'rsatilmaydi. Sozlamalar/ruxsatlar hali yuklanmagan bo'lsa kutamiz
  // (panel bir zumga miltillab ketmasin), yuklangach — foydalanuvchining
  // "bosh sahifasi"ga (ruxsati bor birinchi sahifa) yo'naltiramiz.
  // Sozlamalar yuklanmasa ilgari butunlay bo'sh ekran qolardi (`return null`): endi xato va «Qayta urinish»,
  // kutilayotganda — «yuklanmoqda» (1.9, audit 2.6).
  if (!isAdmin && !hasAnyAccess) {
    if (settingsFailed) {
      return (
        <section className="dashboard container">
          <LoadErrorState onRetry={() => refetchSettings()} retrying={settingsFetching} />
        </section>
      );
    }
    if (!settingsReady || !permissionsLoaded) {
      return <div className="dash-loading">{t('dashboard.common.loading')}</div>;
    }
    return <Navigate to={resolveHomeRoute(permissions)} replace />;
  }

  return (
    <section className="dashboard container">
      <nav className="dash-tabs" aria-label={t('dashboard.tabsAria')}>
        <div className="dash-tabs__list">
          {visibleTabs.map((tab) => (
            <button
              key={tab.key}
              className={`dash-tab${currentTab === tab.key ? ' dash-tab--active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
              style={
                currentTab === tab.key ? ({ '--tab-color': tab.dot } as CSSProperties) : undefined
              }
            >
              <span className="dash-tab__dot" style={{ background: tab.dot }} />
              {tab.label}
            </button>
          ))}
        </div>

        <div className="dash-tabs__actions">
          <button
            className={'dash-settings-btn' + (editing ? ' dash-settings-btn--on' : '')}
            onClick={() => setEditing((v) => !v)}
            title={t('dashboard.widgets.editTitle')}
          >
            <i className={editing ? 'fa-solid fa-check' : 'fa-solid fa-table-cells-large'} />
          </button>
          <button
            className="dash-export-btn"
            onClick={handleExportPdf}
            disabled={exportingPdf}
            title={t('dashboard.exportPdf')}
          >
            <i className={exportingPdf ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-file-pdf'} />
          </button>
          {isAdmin && (
            <button
              className="dash-settings-btn"
              onClick={() => setSettingsOpen(true)}
              title={t('dashboard.settings.btnTitle')}
            >
              <i className="fa-solid fa-gear" />
            </button>
          )}
        </div>
      </nav>

      <DashboardFilterBar />

      {editing && <p className="dash-edit-hint">{t('dashboard.widgets.editHint')}</p>}

      <Suspense fallback={<div className="dash-loading">{t('dashboard.common.loading')}</div>}>
        {currentTab === 'umumiy' && <UmumiyTab editing={editing} />}
        {currentTab === 'sotuv' && <SotuvTab editing={editing} />}
        {currentTab === 'oquvchi' && <OquvchilarTab editing={editing} />}
        {currentTab === 'oqituvchi' && <OqituvchilarTab editing={editing} />}
        {currentTab === 'moliya' && <MoliyaTab editing={editing} />}
      </Suspense>

      {settingsOpen && (
        <DashboardSettingsModal
          onClose={() => setSettingsOpen(false)}
          defaultLabels={defaultLabels}
        />
      )}

      <DashboardDetailModal />
    </section>
  );
};

export default Dashboard;
