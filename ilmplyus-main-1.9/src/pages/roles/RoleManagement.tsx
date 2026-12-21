import { useCallback, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { fetchPermissions, fetchRoles, syncRolePermissions } from './roles.service';
import type { Role, Permission } from './roles.service';
import './roles.css';
import './roleReadOnly.css';
import InfoHint from '@/components/InfoHint';
import { GENERAL_RULES_HINT, buildGroupHint } from '@/permissions/permissionCatalog';
import {
  indexPermissions,
  isHiddenPermission,
  isKeptHiddenPermission,
  namesOf,
  rowEntries,
  type ModuleRow,
} from '@/permissions/permissionPolicy';
import { finalizeForSave } from '@/permissions/permissionDeps';
import PermissionMatrix from './PermissionMatrix';
import { usePermission } from '@/hooks/usePermission';
import { useShowPermission } from '@/hooks/useShowPermission';
import { actionLabel, moduleLabel } from './permissionLabels';

const renderInfo = (row: ModuleRow) => (
  <InfoHint wide text={buildGroupHint(row.module, rowEntries(row).map((entry) => entry.action))} />
);

/** Faqat ko'rish rejimida matritsa o'zgarishlarni qabul qilmaydi. */
const ignoreChange = () => {};

const RoleManagement = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Rol ro'yxati `roles.view` bilan ko'rinadi; rolning ruxsatlarini ochish — `roles.show` (B-23: bazada bo'lmasa
  // `roles.view`), saqlash — faqat `roles.edit`. Ilgari rol bosilsa ruxsatlar ochilar va «Saqlash» ham hammaga
  // chiqardi (1.9, audit 1.2).
  const canShowRole = useShowPermission('roles');
  const canEditRoles = usePermission('roles.edit');
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  // Foydalanuvchi o'zgartirgan tanlov; `null` — o'zgartirilmagan, rolning saqlangan ruxsatlari ko'rsatiladi (pastda).
  // 1.9 (audit 3.2): ilgari tanlov rol bosilgan PAYTDA ruxsatlar ro'yxati bo'yicha olinardi — ro'yxat hali yuklanmagan
  // bo'lsa hamma katak bo'sh chiqar, «Saqlash» esa rolni ruxsatsiz qoldirardi.
  const [draft, setDraft] = useState<Set<string> | null>(null);

  const { data: roles = [], isLoading: rolesLoading } = useQuery<Role[]>({
    queryKey: ['roles'],
    queryFn: fetchRoles,
  });

  const canViewPermissions = usePermission('permissions.view');
  const {
    data: permissions = [],
    isLoading: permsLoading,
    isError: permsError,
  } = useQuery<Permission[]>({
    queryKey: ['permissions', canViewPermissions],
    queryFn: () => fetchPermissions(canViewPermissions),
  });
  // Ruxsatlar ro'yxati to'liq kelmaguncha matritsa ham, «Saqlash» ham yopiq: bo'sh ro'yxat bilan saqlansa rol
  // butunlay ruxsatsiz qolardi.
  const permissionsReady = !permsLoading && !permsError && permissions.length > 0;

  const syncMutation = useMutation({
    mutationFn: ({ roleId, ids }: { roleId: number; ids: number[] }) => syncRolePermissions(roleId, ids),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles'] });
    },
  });

  // `show` ruxsati yo'q bo'lsa rol tanlanmaydi — ruxsatlar paneli ochilmaydi (1.9, audit 1.2).
  const selectedRole = canShowRole ? roles.find((r) => r.id === selectedRoleId) : undefined;
  const { entries, byName } = useMemo(() => indexPermissions(permissions), [permissions]);
  const exists = useCallback((name: string) => byName.has(name), [byName]);

  // Rolning saqlangan ruxsatlari (barchasi) va matritsada ko'rinadiganlari (yashirin/eskirganlarsiz).
  const roleNames = useMemo(() => namesOf(selectedRole?.permissions), [selectedRole]);
  const visibleOf = useCallback(
    (names: Set<string>) => new Set([...names].filter((name) => byName.has(name) && !isHiddenPermission(name))),
    [byName],
  );
  const savedSelected = useMemo(() => visibleOf(roleNames), [visibleOf, roleNames]);
  const selected = draft ?? savedSelected;
  // Saqlanmagan o'zgarishlar: qo'shilgan + olib tashlangan ruxsatlar.
  const changes =
    [...selected].filter((name) => !savedSelected.has(name)).length +
    [...savedSelected].filter((name) => !selected.has(name)).length;

  const handleRoleSelect = (role: Role) => {
    if (!canShowRole) return;
    setSelectedRoleId(role.id);
    setDraft(null);
  };

  const handleSave = () => {
    // Saqlash faqat `roles.edit` bilan — tugma yashirilgan, bu yerda ham to'siladi (1.9, audit 1.2).
    if (selectedRoleId === null || !permissionsReady || !canEditRoles) return;
    // `lookups.view` avtomatik, eskirganlar tushadi, yashirin `permissions.*` saqlanib qoladi.
    const kept = [...roleNames].filter(isKeptHiddenPermission);
    const final = finalizeForSave([...selected, ...kept], exists);
    const ids = [...final].map((name) => byName.get(name)?.id).filter((id): id is number => typeof id === 'number');
    syncMutation.mutate({ roleId: selectedRoleId, ids });
  };

  return (
    <section className="roles container">
      <div className="roles-header">
        <h1>
          Rollar va Ruxsatlar
          {/* Undov (!) — ruxsatlar qanday ishlashi haqida umumiy qoidalar. */}
          <InfoHint wide text={GENERAL_RULES_HINT} />
        </h1>
      </div>

      <div className="roles-layout">
        <div className="roles-sidebar">
          <h2>Rollar</h2>
          {rolesLoading ? (
            <p className="roles-loading">Yuklanmoqda...</p>
          ) : (
            <ul className="roles-list">
              {roles.map((role) => (
                <li
                  key={role.id}
                  className={`roles-list__item ${selectedRole?.id === role.id ? 'active' : ''}${
                    canShowRole ? '' : ' roles-list__item--static'
                  }`}
                  onClick={canShowRole ? () => handleRoleSelect(role) : undefined}
                >
                  <span className="roles-list__icon">
                    <i className="fa-solid fa-user-shield" />
                  </span>
                  <span className="roles-list__name">{role.name}</span>
                  <span className="roles-list__badge">{role.permissions.length}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="roles-permissions">
          {selectedRole ? (
            <>
              <div className="roles-permissions__header">
                <div>
                  <h2>{selectedRole.name}</h2>
                  <p>{selected.size} ta ruxsat tanlangan</p>
                </div>
              </div>

              {permsLoading ? (
                <p className="roles-loading">Yuklanmoqda...</p>
              ) : !permissionsReady ? (
                <p className="roles-loading" role="alert">
                  Ruxsatlar ro‘yxati yuklanmadi — sahifani yangilang. Shu holatda saqlab bo‘lmaydi.
                </p>
              ) : (
                // `roles.edit` yo'q bo'lsa matritsa faqat o'qish uchun: o'zgarish qabul qilinmaydi, katakchalar va
                // shablonlar bosilmaydi (`roleReadOnly.css`), tablar ishlayveradi (1.9, audit 1.2).
                <div className={canEditRoles ? undefined : 'role-matrix-readonly'}>
                  <PermissionMatrix
                    entries={entries}
                    selected={selected}
                    onChange={canEditRoles ? setDraft : ignoreChange}
                    saved={savedSelected}
                    moduleLabel={moduleLabel}
                    actionLabel={actionLabel}
                    renderInfo={renderInfo}
                  />
                </div>
              )}

              {!canEditRoles ? (
                <p className="roles-loading">
                  {t(
                    'roles.readOnlyHint',
                    'Faqat ko‘rish: ruxsatlarni o‘zgartirish uchun «Tahrirlash» (roles.edit) ruxsati kerak.',
                  )}
                </p>
              ) : (
                <div className="pm-savebar" role="region" aria-label="Saqlash paneli">
                  <div className="pm-savebar__info">
                    {changes > 0 ? (
                      <span className="pm-savebar__dirty">
                        <b>{changes} ta o‘zgarish saqlanmagan</b>
                      </span>
                    ) : (
                      <span>O‘zgarish yo‘q</span>
                    )}
                    {' · '}jami {selected.size} ta ruxsat belgilangan
                  </div>
                  {changes > 0 && (
                    <button type="button" className="pm-btn" onClick={() => setDraft(null)} disabled={syncMutation.isPending}>
                      Bekor qilish
                    </button>
                  )}
                  <button
                    type="button"
                    className="roles-save-btn"
                    onClick={handleSave}
                    disabled={syncMutation.isPending || !permissionsReady}
                  >
                    {syncMutation.isPending ? (
                      <>
                        <i className="fa-solid fa-spinner fa-spin" /> Saqlanmoqda...
                      </>
                    ) : (
                      <>
                        <i className="fa-solid fa-floppy-disk" /> Saqlash
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          ) : !canShowRole ? (
            <div className="roles-empty">
              <i className="fa-solid fa-lock" />
              <p>{t('roles.showDeniedTitle', 'Ruxsatlar yopiq')}</p>
              <span>
                {t(
                  'roles.showDeniedHint',
                  'Rolning ruxsatlarini ko‘rish uchun «Ko‘rish» (roles.show) ruxsati kerak.',
                )}
              </span>
            </div>
          ) : (
            <div className="roles-empty">
              <i className="fa-solid fa-hand-pointer" />
              <p>Rolni tanlang</p>
              <span>Ruxsatlarni boshqarish uchun chap tomondagi roldan birini tanlang</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

export default RoleManagement;
