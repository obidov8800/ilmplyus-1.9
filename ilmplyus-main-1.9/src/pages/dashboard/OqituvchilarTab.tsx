import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import WidgetTab, { type WidgetSource } from './widgets/WidgetTab';
import type { SectionIds } from './widgets/registry';
import { PieChart, Pie, Cell, Tooltip } from 'recharts';
import {
  fetchEmployeesData,
  fetchGroupsData,
  fetchRoomsData,
  fetchAttendancesData,
  staffAttendanceRange,
  attendanceDayStatus,
  attendanceRecordDate,
} from './dashboard.service';
import { dateToIso } from '@/utils/date';
import { useGatedQuery } from './useGatedQuery';
import { useDashFilter, pickBranchId } from './useDashboardFilter';
import { useDashboardDetail, type DetailColumn, type DetailRow } from './useDashboardDetail';
import type { Room } from '@/types/group.types';
import { usePageState } from '@/hooks/usePageState';

const DAYS_EN = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function getDateByOffset(offset: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d;
}

function isoDate(d: Date) {
  return d.toISOString().split('T')[0];
}

type AttStatus = 'present' | 'late' | 'absent' | 'reason' | 'none';
const ATT_COLORS: Record<AttStatus, string> = {
  present: '#22c55e',
  late: '#f59e0b',
  absent: '#ef4444',
  reason: '#3b82f6',
  none: '#e2e8f0',
};

const LEAVE_COLORS = ['#f59e0b', '#3b82f6', '#ef4444'];

export default function OqituvchilarTab({ editing }: { editing: boolean }) {
  const { t } = useTranslation();
  const [dayOffset, setDayOffset] = usePageState<0 | -1 | null>('dashboard.dayOffset', 0);
  const [roomFilter, setRoomFilter] = usePageState<'all' | 'bosh' | 'band'>('dashboard.roomFilter', 'all');

  const ATT_LEGEND = [
    { label: t('dashboard.oqituvchi.attLegend.came'),   color: '#22c55e' },
    { label: t('dashboard.oqituvchi.attLegend.late'),   color: '#f59e0b' },
    { label: t('dashboard.oqituvchi.attLegend.absent'), color: '#ef4444' },
    { label: t('dashboard.oqituvchi.attLegend.reason'), color: '#3b82f6' },
  ];

  const DAYS_UZ = [
    t('dashboard.oqituvchi.days.mon'),
    t('dashboard.oqituvchi.days.tue'),
    t('dashboard.oqituvchi.days.wed'),
    t('dashboard.oqituvchi.days.thu'),
    t('dashboard.oqituvchi.days.fri'),
    t('dashboard.oqituvchi.days.sat'),
  ];

  // So'rov natijalari to'liq saqlanadi — vidjet yuklanayotgan/yuklanmagan holati uchun (pastda `sources`).
  const employeesQ = useGatedQuery(['dash-employees'], fetchEmployeesData, 'users.view');
  const groupsQ = useGatedQuery(['dash-groups'], fetchGroupsData, 'groups.view');
  const roomsQ = useGatedQuery(['dash-rooms'], fetchRoomsData, 'rooms.view');
  const attRange = useMemo(() => staffAttendanceRange(), []);
  const attendancesQ = useGatedQuery(
    ['dash-attendances', attRange.from, attRange.to],
    () => fetchAttendancesData(attRange.from, attRange.to),
    'attendance.view',
  );
  const { data: allEmployees = [] } = employeesQ;
  const { data: groupsData } = groupsQ;
  const { data: rooms = [] } = roomsQ;
  const { data: attendances = [], isSuccess: attendancesLoaded } = attendancesQ;

  const flt = useDashFilter();

  // Filial bo'yicha — xodimlar (`branch_id`) va guruhlar. Davr filtri bu tabga
  // qo'llanmaydi: matritsa "joriy hafta" bo'yicha loyihalangan.
  const employees = useMemo(() => {
    if (!flt.hasBranchFilter) return allEmployees;
    return allEmployees.filter((e) => {
      const bid = pickBranchId(e);
      return bid == null || bid === flt.branchId;
    });
  }, [allEmployees, flt]);
  const groups = useMemo(
    () => (groupsData?.list ?? []).filter((g) => flt.branchOk(g)),
    [groupsData, flt],
  );

  const totalEmployees = employees.length;
  const totalGroupHours = groups.reduce((s, g) => s + (g.duration ?? 0) * (g.days?.length ?? 0), 0);
  const avgHours = totalEmployees > 0 ? Math.round(totalGroupHours / totalEmployees) : 0;

  // `/attendances` — har Face ID o'tishi alohida hodisa, status esa massiv (`['late']`,
  // «sababli» — `excused`). Ilgari hodisa `status === 'present'` deb solishtirilardi: davomat
  // doim 0%, hammaga «Sababli» chiqardi. Endi hodisalar xodim+kun bo'yicha bitta kunlik
  // holatga yig'iladi (eng «og'iri»), hisob shu kunlar bo'yicha (1.9, audit 3.18).
  const dayStatusMap = useMemo(() => {
    const raw = new Map<string, (string | string[] | null | undefined)[]>();
    for (const a of attendances) {
      const empId = a.employee_id ?? a.user_id;
      const date = attendanceRecordDate(a);
      if (empId == null || !date) continue;
      const key = `${empId}|${date}`;
      const list = raw.get(key) ?? [];
      list.push(a.status);
      raw.set(key, list);
    }
    const map = new Map<string, Exclude<AttStatus, 'none'>>();
    raw.forEach((statuses, key) => {
      const status = attendanceDayStatus(statuses);
      if (status) map.set(key, status);
    });
    return map;
  }, [attendances]);

  const weekDates = useMemo(
    () => DAYS_EN.map((_, i) => dateToIso(getDateByOffset(-((new Date().getDay() + 6) % 7) + i))),
    [],
  );

  const thisWeekStatuses = useMemo(() => {
    const week = new Set(weekDates);
    const list: Exclude<AttStatus, 'none'>[] = [];
    dayStatusMap.forEach((status, key) => {
      if (week.has(key.split('|')[1])) list.push(status);
    });
    return list;
  }, [dayStatusMap, weekDates]);

  // Ma'lumot yo'q (ruxsat yo'q / hafta bo'sh) — soxta 0% emas, «—».
  const attPct = useMemo(() => {
    if (!thisWeekStatuses.length) return null;
    const present = thisWeekStatuses.filter((s) => s === 'present' || s === 'late').length;
    return Math.round((present / thisWeekStatuses.length) * 100);
  }, [thisWeekStatuses]);

  const lateCount = attendancesLoaded
    ? thisWeekStatuses.filter((s) => s === 'late').length
    : null;

  const empMatrix = useMemo(() => {
    // Ilgari faqat birinchi 10 xodim ko'rsatilardi — matritsa butun jamoani
    // aks ettirmasdi. Endi barcha xodim (ichki himoya: 200 tagacha; uzun ro'yxat
    // jadval ichida scroll bo'ladi).
    return employees.slice(0, 200).map((emp) => {
      const weekDays: AttStatus[] = weekDates.map(
        (dateStr) => dayStatusMap.get(`${emp.id}|${dateStr}`) ?? 'none',
      );
      const empGroups = groups.filter((g) => g.teacher?.id === emp.id);
      const workload = empGroups.reduce((s, g) => s + (g.duration ?? 0) * (g.days?.length ?? 0), 0);
      const presentCount = weekDays.filter((s) => s === 'present' || s === 'late').length;
      const totalDays = weekDays.filter((s) => s !== 'none').length;
      // Belgisi yo'q xodim — `null` («—»); ilgari 0% bo'lib, «Sababli» deb ko'rsatilardi.
      const pct = totalDays > 0 ? Math.round((presentCount / totalDays) * 100) : null;
      const courseName = empGroups[0]?.course?.name_uz || empGroups[0]?.course?.name || '—';
      return { emp, weekDays, workload, pct, courseName, groups: empGroups };
    });
  }, [employees, groups, dayStatusMap, weekDates]);

  // «Ushbu oy kesimi» — joriy oyning xodim-kunlari (hodisa emas).
  const leaveData = useMemo(() => {
    const monthPrefix = dateToIso(new Date()).slice(0, 7);
    let late = 0;
    let reason = 0;
    let absent = 0;
    dayStatusMap.forEach((status, key) => {
      if (!key.split('|')[1].startsWith(monthPrefix)) return;
      if (status === 'late') late++;
      else if (status === 'reason') reason++;
      else if (status === 'absent') absent++;
    });
    return [
      { name: t('dashboard.oqituvchi.leaveKeys.late'),   value: late },
      { name: t('dashboard.oqituvchi.leaveKeys.reason'), value: reason },
      { name: t('dashboard.oqituvchi.leaveKeys.absent'), value: absent },
    ];
  }, [dayStatusMap, t]);

  const selectedDate = dayOffset !== null ? getDateByOffset(dayOffset) : new Date();
  const selectedDayEn =
    DAYS_EN[selectedDate.getDay() === 0 ? 6 : selectedDate.getDay() - 1] ?? 'monday';

  const roomStatuses = useMemo<{ room: Room; isBusy: boolean; group?: (typeof groups)[0] }[]>(
    () =>
      rooms.map((r) => {
        const grp = groups.find((g) => g.room?.id === r.id && g.days?.includes(selectedDayEn));
        return { room: r, isBusy: !!grp, group: grp };
      }),
    [rooms, groups, selectedDayEn],
  );

  const filteredRooms = useMemo(() => {
    if (roomFilter === 'bosh') return roomStatuses.filter((r) => !r.isBusy);
    if (roomFilter === 'band') return roomStatuses.filter((r) => r.isBusy);
    return roomStatuses;
  }, [roomStatuses, roomFilter]);

  const openDetail = useDashboardDetail((s) => s.openDetail);
  const openStaffDetail = () =>
    openDetail({
      title: t('dashboard.oqituvchi.matrixTitle'),
      csvName: 'xodimlar-davomat',
      rows: empMatrix.map(({ emp, workload, pct, courseName }) => ({
        name: `${emp.first_name ?? ''} ${emp.last_name ?? ''}`.trim() || '—',
        spec: courseName || '—',
        pct,
        workload,
      })) as unknown as DetailRow[],
      searchText: (r) => `${r.name} ${r.spec}`,
      initialSort: { key: 'pct', dir: 'desc' },
      columns: [
        { key: 'name', label: t('dashboard.oqituvchi.teacherCol') },
        { key: 'spec', label: t('dashboard.oqituvchi.speciality') },
        {
          key: 'pct',
          label: t('dashboard.oqituvchi.indicator'),
          align: 'right',
          render: (r) => (r.pct == null ? '—' : `${r.pct}%`),
          sortValue: (r) => (r.pct == null ? -1 : (r.pct as number)),
        },
        {
          key: 'workload',
          label: t('dashboard.oqituvchi.workloadCol'),
          align: 'right',
          render: (r) => `${r.workload} ${t('dashboard.common.soat')}`,
          sortValue: (r) => r.workload as number,
        },
      ] as DetailColumn[],
    });

  // Eski dizayndagi har bir karta/diagramma/jadval — alohida vidjet (`widgets/registry.ts`).
  const nodes: Record<SectionIds<'oqituvchi'>, ReactNode> = {
    'oqituvchi.totalTeachers': (
      <div
        className="dash-stat-card"
        style={{ background: 'linear-gradient(135deg,#6366f1,#818cf8)', color: '#fff' }}
      >
        <p className="dash-stat-card__label" style={{ color: 'rgba(255,255,255,0.8)' }}>
          {t('dashboard.oqituvchi.totalTeachers')}
        </p>
        <p className="dash-stat-card__value" style={{ color: '#fff' }}>
          {totalEmployees}
        </p>
      </div>
    ),
    'oqituvchi.avgWorkload': (
      <div className="dash-stat-card">
        <div className="dash-stat-card__bg dash-stat-card__bg--blue" />
        <p className="dash-stat-card__label">{t('dashboard.oqituvchi.avgWorkload')}</p>
        <p className="dash-stat-card__value">{avgHours} {t('dashboard.common.soat')}</p>
      </div>
    ),
    'oqituvchi.staffAttendance': (
      <div className="dash-stat-card">
        <div className="dash-stat-card__bg dash-stat-card__bg--green" />
        <p className="dash-stat-card__label">{t('dashboard.oqituvchi.staffAttendance')}</p>
        <p className="dash-stat-card__value dash-stat-card__value--green">
          {attPct == null ? '—' : `${attPct}%`}
        </p>
      </div>
    ),
    'oqituvchi.weeklyLate': (
      <div className="dash-stat-card" style={{ borderLeft: '4px solid #f59e0b' }}>
        <div className="dash-stat-card__bg dash-stat-card__bg--red" />
        <p className="dash-stat-card__label">{t('dashboard.oqituvchi.weeklyLate')}</p>
        <p className="dash-stat-card__value" style={{ color: '#f59e0b' }}>
          {lateCount == null ? '—' : `${lateCount} ${t('dashboard.common.ta')}`}
        </p>
      </div>
    ),
    'oqituvchi.matrix': (
      <div className="dash-card">
        <div className="dash-card__title-row">
          <h3 className="dash-card__title">{t('dashboard.oqituvchi.matrixTitle')}</h3>
          {empMatrix.length > 0 && (
            <button className="dash-detail-btn" onClick={openStaffDetail}>
              <i className="fa-solid fa-up-right-from-square" /> {t('dashboard.detail.btn')}
            </button>
          )}
        </div>
        {empMatrix.length > 0 ? (
          <>
            <div className="oqit-table-wrap">
            <table className="oqit-table">
              <thead>
                <tr>
                  <th>{t('dashboard.oqituvchi.teacherCol')}</th>
                  <th>{t('dashboard.oqituvchi.speciality')}</th>
                  <th>{t('dashboard.oqituvchi.dayAtt')}</th>
                  <th>{t('dashboard.oqituvchi.indicator')}</th>
                  <th>{t('dashboard.oqituvchi.workloadCol')}</th>
                </tr>
              </thead>
              <tbody>
                {empMatrix.map(({ emp, weekDays, workload, pct, courseName }) => {
                  const initials = `${emp.first_name?.[0] ?? ''}${emp.last_name?.[0] ?? ''}`;
                  return (
                    <tr key={emp.id}>
                      <td>
                        <div className="oqit-emp-cell">
                          <span className="oqit-emp-cell__avatar">{initials}</span>
                          <span>
                            {emp.first_name} {emp.last_name}
                          </span>
                        </div>
                      </td>
                      <td className="oqit-table__sub">{courseName}</td>
                      <td>
                        <div className="oqit-dots">
                          {weekDays.map((s, i) => (
                            <span
                              key={i}
                              className="oqit-dot"
                              style={{ background: ATT_COLORS[s] }}
                              title={DAYS_UZ[i]}
                            />
                          ))}
                        </div>
                      </td>
                      <td>
                        {pct != null ? (
                          <span
                            className="oquv-badge"
                            style={{
                              background: pct >= 90 ? '#dcfce7' : pct >= 70 ? '#fef9c3' : '#fee2e2',
                              color: pct >= 90 ? '#16a34a' : pct >= 70 ? '#ca8a04' : '#dc2626',
                            }}
                          >
                            {pct}%
                          </span>
                        ) : (
                          <span className="oquv-badge" style={{ background: '#f1f5f9', color: '#64748b' }}>
                            —
                          </span>
                        )}
                      </td>
                      <td className="oqit-table__sub">
                        {workload} {t('dashboard.common.soat')}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
            <div className="oqit-legend">
              {ATT_LEGEND.map((l) => (
                <span key={l.label} className="oqit-legend__item">
                  <span className="oqit-dot" style={{ background: l.color }} />
                  {l.label}
                </span>
              ))}
            </div>
          </>
        ) : (
          <div className="dash-empty">{t('dashboard.common.noData')}</div>
        )}
      </div>
    ),
    'oqituvchi.leave': (
      <div className="dash-card">
        <h3 className="dash-card__title">{t('dashboard.oqituvchi.leaveTitle')}</h3>
        <p className="dash-card__sub">{t('dashboard.oqituvchi.leaveSub')}</p>
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <PieChart width={220} height={220}>
            <Pie
              data={leaveData}
              cx={105}
              cy={105}
              innerRadius={60}
              outerRadius={95}
              dataKey="value"
              paddingAngle={2}
            >
              {leaveData.map((_, i) => (
                <Cell key={i} fill={LEAVE_COLORS[i]} />
              ))}
            </Pie>
            <Tooltip formatter={(v: number | undefined, name: string | undefined) => [`${v ?? 0} ta`, name ?? '']} />
          </PieChart>
        </div>
        <ul className="demo-legend" style={{ marginTop: 8 }}>
          {leaveData.map((d, i) => (
            <li key={i} className="demo-legend__item">
              <span className="demo-legend__dot" style={{ background: LEAVE_COLORS[i] }} />
              {d.name}
            </li>
          ))}
        </ul>
      </div>
    ),
    'oqituvchi.roomsGrid': (
      <div className="dash-card">
        <div className="rooms-header">
          <div>
            <h3 className="dash-card__title" style={{ margin: 0 }}>
              <i className="fa-solid fa-building" style={{ marginRight: 8, color: '#6366f1' }} />
              {t('dashboard.oqituvchi.roomsTitle')}
            </h3>
            <p className="dash-card__sub">{t('dashboard.oqituvchi.roomsSub')}</p>
          </div>
          <div className="rooms-controls">
            <div className="rooms-day-btns">
              <button
                className={`rooms-day-btn${dayOffset === 0 ? ' rooms-day-btn--active' : ''}`}
                onClick={() => setDayOffset(0)}
              >
                {t('dashboard.oqituvchi.today')}
              </button>
              <button
                className={`rooms-day-btn${dayOffset === -1 ? ' rooms-day-btn--active' : ''}`}
                onClick={() => setDayOffset(-1)}
              >
                {t('dashboard.oqituvchi.yesterday')}
              </button>
              <button
                className={`rooms-day-btn${dayOffset === null ? ' rooms-day-btn--active' : ''}`}
                onClick={() => setDayOffset(null)}
              >
                <i className="fa-solid fa-calendar" /> {t('dashboard.oqituvchi.other')}
              </button>
            </div>
            <div className="rooms-filter-btns">
              {(['all', 'bosh', 'band'] as const).map((f) => (
                <button
                  key={f}
                  className={`rooms-filter-btn${roomFilter === f ? ' rooms-filter-btn--active' : ''}`}
                  onClick={() => setRoomFilter(f)}
                >
                  {f === 'all'
                    ? t('dashboard.oqituvchi.all')
                    : f === 'bosh'
                    ? t('dashboard.oqituvchi.free')
                    : t('dashboard.oqituvchi.busy')}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredRooms.length > 0 ? (
          <div className="rooms-grid">
            {filteredRooms.map(({ room, isBusy, group }) => (
              <div key={room.id} className={`room-card${isBusy ? ' room-card--band' : ''}`}>
                <div className="room-card__top">
                  <span className="room-card__name">
                    <i className="fa-solid fa-building" />
                    {room.name_uz || room.name}
                  </span>
                  <span
                    className={`room-card__badge${isBusy ? ' room-card__badge--band' : ' room-card__badge--bosh'}`}
                  >
                    {isBusy ? t('dashboard.oqituvchi.busyLabel') : t('dashboard.oqituvchi.freeLabel')}
                  </span>
                </div>
                {isBusy && group ? (
                  <>
                    <p className="room-card__course">
                      {group.course?.name_uz || group.course?.name}
                    </p>
                    <p className="room-card__teacher">
                      <i className="fa-solid fa-user" />
                      {group.teacher
                        ? `${group.teacher.first_name?.[0] ?? ''}. ${group.teacher.last_name}`
                        : '—'}
                    </p>
                  </>
                ) : (
                  <p className="room-card__free">{t('dashboard.oqituvchi.freePlan')}</p>
                )}
                <div className="room-card__prog-track">
                  <div
                    className="room-card__prog-fill"
                    style={{
                      width: isBusy ? '100%' : '20%',
                      background: isBusy ? '#ef4444' : '#22c55e',
                    }}
                  />
                </div>
                <div className="room-card__footer">
                  <span>
                    <i className="fa-regular fa-calendar" /> {isoDate(selectedDate)}
                  </span>
                  {isBusy && group && (
                    <span>
                      <i className="fa-regular fa-clock" /> {group.start_time}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="dash-empty">{t('dashboard.common.noRooms')}</div>
        )}
      </div>
    ),
  };

  // Yuklanayotganda «…», yuklanmasa «Qayta urinish» — soxta «0» emas (1.9, audit 2.6).
  const sources: Partial<Record<SectionIds<'oqituvchi'>, WidgetSource[]>> = {
    'oqituvchi.totalTeachers': [employeesQ],
    'oqituvchi.avgWorkload': [employeesQ, groupsQ],
    'oqituvchi.staffAttendance': [attendancesQ],
    'oqituvchi.weeklyLate': [attendancesQ],
    'oqituvchi.matrix': [employeesQ, groupsQ, attendancesQ],
    'oqituvchi.leave': [attendancesQ],
    'oqituvchi.roomsGrid': [roomsQ, groupsQ],
  };

  return <WidgetTab tab="oqituvchi" nodes={nodes} sources={sources} editing={editing} />;
}
