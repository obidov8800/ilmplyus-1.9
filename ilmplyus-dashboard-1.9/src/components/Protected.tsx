import React from 'react';
import { usePermission } from '../hooks/usePermission';
import { useShowPermission } from '../hooks/useShowPermission';

interface ProtectedProps {
  permission: string;
  children: React.ReactNode;
  fallback?: React.ReactNode;
  scopePermissions?: string[];
}

export const Protected: React.FC<ProtectedProps> = ({
  permission,
  children,
  fallback = null,
  scopePermissions,
}) => {
  // «Ko'rish» (`<modul>.show`) — B-23 qoidasi: bazada `show` bo'lmasa `view` tekshiriladi (`useShowPermission`).
  // Aks holda bazada yo'q `show` (masalan `branches.show`) bilan o'ralgan tugma hech kimga chiqmasdi (1.9, audit 1.2).
  const showModule = !scopePermissions && permission.endsWith('.show') ? permission.slice(0, -'.show'.length) : '';
  const canShowModule = useShowPermission(showModule);
  const hasGlobalPermission = usePermission(permission);

  if (scopePermissions) {
    const hasLocalPermission = scopePermissions.includes(permission);
    if (!hasLocalPermission) return <>{fallback}</>;
    return <>{children}</>;
  }

  if (!(showModule ? canShowModule : hasGlobalPermission)) return <>{fallback}</>;

  return <>{children}</>;
};
