import { Navigate, Outlet } from 'react-router-dom';
import useAuthStore from '../store/useAuthStore';
import { useShowPermissionState } from '../hooks/useShowPermission';
import RouteFallback from './RouteFallback';

interface PermissionRouteProps {
  /** Bitta majburiy ruxsat. */
  permission?: string;
  /**
   * Bir nechta resursni birlashtirgan sahifalar uchun — ro'yxatdagi
   * ruxsatlardan kamida bittasi bo'lsa marshrut ochiladi.
   */
  anyOf?: string[];
}

const PermissionRoute = ({ permission, anyOf }: PermissionRouteProps) => {
  const permissions = useAuthStore((state) => state.permissions);
  const permissionsLoaded = useAuthStore((state) => state.permissionsLoaded);
  // Bitta yozuv sahifasi (`<modul>.show`) — B-23 qoidasi: bazada `show` bo'lmasa `view` (`useShowPermission`), shunda
  // ko'z tugmasi bilan sahifa bir xil ochiladi. Bazadagi ruxsat nomlari kelguncha kutamiz (1.9, audit 1.2).
  const showModule = !anyOf && permission?.endsWith('.show') ? permission.slice(0, -'.show'.length) : '';
  const showState = useShowPermissionState(showModule);

  // F5 dan keyin ruxsatlar kelguncha sahifa o'rni bo'sh turardi — endi yuklanish belgisi (1.9, audit 2.6).
  if (!permissionsLoaded) {
    return <RouteFallback />;
  }

  const required = anyOf ?? (permission ? [permission] : []);
  const hasPermission =
    required.length === 0 || required.some((p) => permissions.includes(p)) || (!!showModule && showState.allowed);

  if (!hasPermission && showModule && showState.pending) return <RouteFallback />;

  if (!hasPermission) {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
};

export default PermissionRoute;
