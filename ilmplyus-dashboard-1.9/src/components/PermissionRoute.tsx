import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { usePagePermission } from '../hooks/usePermission';
import { useNavAccess } from '../hooks/useNavAccess';
import { useShowPermissionState } from '../hooks/useShowPermission';
import NoAccess from './NoAccess';
import RouteFallback from './RouteFallback';

interface PermissionRouteProps {
  permission?: string;
  /** Bir nechta ruxsatdan biri yetarli bo'lgan sahifalar uchun (masalan taqsimlash formasi: ko'rish | qo'shish | tahrirlash). */
  anyOf?: string[];
}

const PermissionRoute = ({ permission, anyOf }: PermissionRouteProps) => {
  const hasSingle = usePagePermission(permission);
  const { hasPermission: hasNavPermission } = useNavAccess();
  // Bitta yozuv sahifasi (`<modul>.show`) — B-23 qoidasi: bazada `show` bo'lmasa `view` (`useShowPermission`), shunda
  // ko'z tugmasi bilan sahifa bir xil ochiladi. Bazadagi ruxsat nomlari kelguncha kutamiz (1.9, audit 1.2).
  const showModule = !anyOf && permission?.endsWith('.show') ? permission.slice(0, -'.show'.length) : '';
  const showState = useShowPermissionState(showModule);
  const hasPermission = anyOf
    ? anyOf.some((p) => hasNavPermission(p))
    : hasSingle || (!!showModule && showState.allowed);
  const location = useLocation();

  if (!hasPermission && showModule && showState.pending) return <RouteFallback />;

  if (!hasPermission) {
    // `/` (HomeRedirect) bizni shu sahifaga yo'naltirgan bo'lsa, yana `/` ga qaytish cheksiz sikl bo'lardi —
    // bunday holda xabar ko'rsatamiz.
    if ((location.state as { fromHome?: boolean } | null)?.fromHome) return <NoAccess />;
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
};

export default PermissionRoute;
