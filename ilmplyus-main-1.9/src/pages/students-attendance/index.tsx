import React, { useState, useMemo, useCallback, useEffect } from 'react';
import axios from 'axios';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { API, type SilentForbiddenConfig } from '../../api/api';
import { useGroupsData } from '@/pages/groups/useGroupsData';
import { useOptions, type Option } from '@/api/options';
import './studentsAttendance.css';
import { usePermission } from '../../hooks/usePermission';
import { useShowPermission } from '@/hooks/useShowPermission';
import RecordViewModal from '@/components/RecordViewModal/RecordViewModal';
import { useDragScroll } from '../../hooks/useDragScroll';
import useAuthStore from '../../store/useAuthStore';
import ConfirmModal from '../../components/ConfirmModal';
import FormModal from '../../components/FormModal';
import { formatDate, toTashkentDate } from '@/utils/date';
import { getApiErrorMessage } from '@/utils/apiError';
import { getLocalized } from '@/utils/getLocalized';
import { notifyError, notifySuccess, notifyWarning } from '@/utils/notify';
import type { Lesson } from '@/types/lesson.types';
import type {
  Attendance,
  AttendanceMark,
  AttendanceStatus,
  GroupData,
  MonthlyAttendanceResponse,
  StudentsResponse,
} from '@/types/studentsAttendance.types';
import { parseGroupStudentsAttendance, type GroupStudentsAttendance } from './groupStudentsAttendance';
import { usePageState } from '@/hooks/usePageState';
import { GridAvatar, GridDot } from '@/components/AttendanceGrid';
import MonthPicker from '@/components/MonthPicker';
import GroupCard from '@/components/GroupCard';
import LoadErrorState from '@/components/LoadErrorState';
import {
  freezePeriodsOf,
  freezeStateOf,
  isFrozenOn,
  isFrozenStatus,
  isRangeFrozen,
  type FreezePeriod,
} from '@/utils/studentFreeze';
import { joinedDateOf, leftDateOf } from '@/api/groupStatus';
import { useJournalStudents } from '@/hooks/useJournalStudents';

/**
 * Backend status (o'quvchining SHU guruhdagi holati) → badge klassi + to'liq tarjima kaliti. Ko'chirilgan / guruhdan
 * chiqarilgan (oy ichida guruhdan chiqqanlar, faqat tizim qo'yadi) — kulrang, umumiy `.badge-neutral`
 * (primitives.css) (1.9, guruhdagi holat).
 */
const STUDENT_STATUS_META: Record<string, { key: string; cls: string }> = {
  active: { key: 'studentsAttendance.st_active', cls: 'ag-badge--aktiv' },
  Aktiv: { key: 'studentsAttendance.st_active', cls: 'ag-badge--aktiv' },
  frozen: { key: 'studentsAttendance.st_frozen', cls: 'ag-badge--frozen' },
  dropped: { key: 'studentsAttendance.st_dropped', cls: 'ag-badge--dropped' },
  graduated: { key: 'studentsAttendance.st_graduated', cls: 'ag-badge--graduated' },
  Noaktiv: { key: 'studentsAttendance.noaktiv', cls: 'ag-badge--noaktiv' },
  transferred: { key: 'groupStatus.status.transferred', cls: 'badge-neutral' },
  left: { key: 'groupStatus.status.left', cls: 'badge-neutral' },
};

/** Balans backenddan kelganmi (`/options/students` uni faqat `payments.create|students.show` bilan beradi). */
const hasBalance = (student: { balance?: unknown } | null | undefined): boolean =>
  student?.balance !== undefined && student?.balance !== null && student?.balance !== '' && Number.isFinite(Number(student.balance));

/** `1250000` → `1 250 000` (uzilmaydigan bo'shliq bilan). */
const formatMoney = (value: unknown): string =>
  Math.round(Number(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const getStatusMeta = (s?: string): { key: string; cls: string } | undefined => STUDENT_STATUS_META[s ?? ''];

/**
 * FISH: Familiya → Ism → Otasining ismi (bo'lsa).
 * Otasining ismi maydoni backendda `father_name` deb olingan — boshqacha bo'lsa (`middle_name`, `patronymic`),
 * faqat shu yerda almashtiring.
 */
const getFullName = (
  s?: { last_name?: string | null; first_name?: string | null; father_name?: string | null } | null,
): string =>
  [s?.last_name, s?.first_name, s?.father_name]
    .map((v) => (v ?? '').trim())
    .filter(Boolean)
    .join(' ');

/** Hafta kunlari — dushanbadan boshlab (guruh ma'lumoti satri uchun). */
const WEEK_ORDER = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/*
 * "Bugungi dars mavzusini kiriting" oynasi avval faqat ruxsatga
 * (`lessons.start` / `student_attendance.create`) qarab avtomatik ochilardi
 * — bu ruxsatlar odatda adminda ham bo'lgani uchun, admin har qanday
 * guruhni ochsa ham (o'sha guruhning o'qituvchisi bo'lmasa ham) oyna
 * chiqaverardi. Endi qo'shimcha shart: foydalanuvchi "Pedagog xodimlar"
 * bo'limiga tegishli bo'lishi kerak — nomi bo'yicha solishtiriladi, chunki
 * backend departmentlarni kod emas, nom orqali qaytaradi.
 * (`user.departments` — `dashboard-main`dagi bilan bir xil taxmin, ushbu
 * ilovada login qilib tasdiqlanmagan, `types/user.types.ts`ga qarang.)
 */
const TEACHING_DEPARTMENT_NAME = 'pedagog xodimlar';

const isTeachingDepartment = (name: string | undefined | null): boolean =>
  (name ?? '').trim().toLowerCase() === TEACHING_DEPARTMENT_NAME;

const isSameDay = (raw: unknown, today: Date): boolean => {
  const a = toTashkentDate(raw);
  return a !== '' && a === toTashkentDate(today);
};

const DAY_INDEX: Record<string, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 0,
};

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const ATTENDANCE_STATUSES: AttendanceStatus[] = ['present', 'absent', 'late', 'reason'];

/**
 * Baho — 1 dan 5 gacha (besh ballik tizim). Backend kengroq qabul qiladi (`nullable|numeric|min:0|max:100`,
 * ustun integer) — chegara shu yerda. Eski yozuvlarda 100 ballik qiymat (masalan 85) bo'lishi mumkin: u jadvalda
 * o'z holicha ko'rinadi, oynada esa o'zgartirilmaguncha saqlanib qoladi.
 */
const GRADES = [1, 2, 3, 4, 5] as const;
const isScaleGrade = (value: number | null): boolean =>
  value !== null && (GRADES as readonly number[]).includes(value);
const COMMENT_MAX = 500;
const TOPIC_MAX = 255;

/**
 * Dars yaratishda backend `homework_title_uz` ni majburiy qiladi, uy vazifasi esa dars OXIRIDA beriladi.
 * Shu sabab dars boshlanganda vaqtincha shu belgi yoziladi — Darslar sahifasi uni «vazifa hali berilmagan»
 * deb tushunadi (`pages/lessons`: `HOMEWORK_PLACEHOLDER`).
 */
const HOMEWORK_PLACEHOLDER = '—';

/**
 * Katakchani bosganda nima qilinadi:
 *  - `create` — yangi belgi (POST);
 *  - `put`    — mavjud yozuvni o'zgartirish (PUT, backend `student_attendance.update`);
 *  - `upsert` — faqat «qo'shish» ruxsati bor o'qituvchi dars DAVOMIDA xato belgini tuzatadi:
 *               backend `store` shu o'quvchi+sana yozuvi bo'lsa uni yangilaydi (POST).
 */
type CellMode = 'create' | 'put' | 'upsert';

interface SelectedCell {
  studentId: number;
  date: string;
  attendance?: Attendance;
  mode: CellMode;
}

type ApiError = { response?: { status?: number; data?: { message?: unknown } } };

/** Davomat va baho oynasi (bitta o'quvchi, bitta dars kuni). */
const MarkModal = ({
  studentName,
  dateLabel,
  initial,
  onSave,
  onCancel,
  onDelete,
  busy,
  canDelete,
}: {
  studentName: string;
  dateLabel: string;
  initial?: Attendance;
  onSave: (mark: AttendanceMark) => void;
  onCancel: () => void;
  onDelete: () => void;
  busy: boolean;
  canDelete: boolean;
}) => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<AttendanceStatus | undefined>(initial?.status);
  const [grade, setGrade] = useState<number | null>(
    initial?.score !== undefined && initial?.score !== null && Number.isFinite(Number(initial.score))
      ? Number(initial.score)
      : null,
  );
  const [comment, setComment] = useState<string>(initial?.comment_uz ?? '');

  // Eski (100 ballik) baho — yangi tanlanmaguncha o'zgarishsiz saqlanadi.
  const legacyGrade = grade !== null && !isScaleGrade(grade) ? grade : null;
  const canSave = !!status && !busy;

  const handleSave = () => {
    if (!status) return;
    onSave({ status, grade, comment: status === 'reason' ? comment.trim() : '' });
  };

  return (
    <FormModal
      open
      size="sm"
      className="sam"
      title={t('studentsAttendance.mark_title')}
      subtitle={`${studentName} · ${dateLabel}`}
      busy={busy}
      onClose={onCancel}
      onSubmit={handleSave}
      footer={
        <>
          {canDelete && (
            <button
              type="button"
              className="fm-btn fm-btn--danger-text fm-footer__start"
              disabled={busy}
              onClick={onDelete}
            >
              {t('studentsAttendance.delete')}
            </button>
          )}
          <button type="button" className="fm-btn fm-btn--ghost" disabled={busy} onClick={onCancel}>
            {t('studentsAttendance.cancel')}
          </button>
          <button
            type="submit"
            className="fm-btn fm-btn--primary"
            disabled={!canSave}
            title={!status ? t('studentsAttendance.status_required') : undefined}
          >
            {busy ? t('studentsAttendance.saving') : t('studentsAttendance.save')}
          </button>
        </>
      }
    >
      <div className="fm-field">
        <span className="fm-label">
          {t('studentsAttendance.davomat')}
          <span className="fm-req">*</span>
        </span>
        <div className="sam-statuses" role="radiogroup" aria-label={t('studentsAttendance.davomat')}>
          {ATTENDANCE_STATUSES.map((opt) => (
            <button
              key={opt}
              type="button"
              role="radio"
              aria-checked={status === opt}
              className={`sam-status sam-status--${opt}${status === opt ? ' is-active' : ''}`}
              disabled={busy}
              onClick={() => setStatus(opt)}
            >
              <span className={`legend-dot dot-${opt}`} />
              {t(`studentsAttendance.${opt}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="fm-field">
        <span className="fm-label">
          {t('studentsAttendance.baho')}
          <span className="fm-label__note">({t('studentsAttendance.grade_hint')})</span>
        </span>
        <div className="sam-grades" role="radiogroup" aria-label={t('studentsAttendance.baho')}>
          {GRADES.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={grade === value}
              className={`sam-grade sam-grade--${value}${grade === value ? ' is-active' : ''}`}
              disabled={busy}
              // Tanlangan bahoni qayta bosish — bahoni olib tashlaydi.
              onClick={() => setGrade(grade === value ? null : value)}
            >
              {value}
            </button>
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={grade === null}
            className={`sam-grade sam-grade--none${grade === null ? ' is-active' : ''}`}
            disabled={busy}
            onClick={() => setGrade(null)}
          >
            {t('studentsAttendance.no_grade')}
          </button>
        </div>
        {legacyGrade !== null && (
          <span className="fm-hint">{t('studentsAttendance.grade_legacy', { value: legacyGrade })}</span>
        )}
      </div>

      {status === 'reason' && (
        <div className="fm-field">
          <label className="fm-label" htmlFor="sam-reason">
            {t('studentsAttendance.reason_label')}
          </label>
          <textarea
            id="sam-reason"
            className="fm-textarea sam-reason"
            value={comment}
            maxLength={COMMENT_MAX}
            disabled={busy}
            placeholder={t('studentsAttendance.reason_placeholder')}
            onChange={(e) => setComment(e.target.value)}
          />
        </div>
      )}
    </FormModal>
  );
};

const StudentsAttendance: React.FC = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const lang = i18n.language;

  // ── Ikki holat ──
  //  1) Guruh tanlanmagan (menyudan «Davomat») — «Guruhni tanlang» KARTALAR sahifasi (avvalgidek): [filial], kurs,
  //     o'qituvchi saralashlari va guruh kartalari (`GroupCard`).
  //  2) Kartani bosganda (`?groupId=`) — davomat jadvali, tepada to'q ko'k panel. Paneldagi filial / kurs / o'qituvchi
  //     OCHILGAN GURUHNIKI bo'lib turadi (masalan «Biologiya · Abullayev Azizbek · AF-BI-BOSH03»), guruh ro'yxatida —
  //     shu kurs va o'qituvchining guruhlari.
  // Guruhlar — `useGroupsData`, qamrov `student_attendance`: hammasini ko'rish ruxsati bo'lmasa (o'qituvchi) — faqat
  // o'z guruhlari.
  const {
    groups: allGroups,
    isPending: groupsPending,
    ownOnly,
    isError: groupsFailed,
    refetch: refetchGroups,
    isRefetching: groupsRefetching,
  } = useGroupsData({
    params: { limit: 1000 },
    scope: 'student_attendance',
  });
  // Maktabga tayyorlov (preschool) guruhlar davomati alohida bo'limda (`/preschool-attendance`): backend oddiy davomatni
  // preschool guruhga belgilashni rad etadi. Preschool guruh o'quv yiliga bog'langan (`academic_year_id`).
  const groups = useMemo(() => allGroups.filter((g) => g.academic_year_id == null), [allGroups]);
  const [storedBranchId, setBranchId] = usePageState('students-attendance.branchId', '');
  const [storedCourseId, setCourseId] = usePageState('students-attendance.courseId', '');
  const [storedTeacherId, setTeacherId] = usePageState('students-attendance.teacherId', '');
  // Tanlangan guruh — manzilda (`?groupId=`): kartalar, Guruhlar sahifasi, bildirishnoma va havolalar shu bilan ochadi.
  const urlGroupId = searchParams.get('groupId') ?? '';
  const groupId = urlGroupId;
  const openedGroup = useMemo(
    () => (urlGroupId ? groups.find((g) => String(g.id) === urlGroupId) : undefined),
    [groups, urlGroupId],
  );
  // O'qituvchi (faqat O'Z guruhlari — `ownOnly`): filial/kurs/o'qituvchi tanlovlari chiqmaydi, faqat guruhini tanlab
  // davomat qiladi. Oldin saqlangan saralash ham qo'llanmaydi (guruh ro'yxati yashirin filtr bilan qisqarmasin).
  // Guruh ochilganda — paneldagi tanlovlar shu guruhniki (kartalar sahifasidagi saralash o'zgarmay qoladi: «Guruhlar»
  // / «Orqaga» bosilsa kartalar o'sha saralash bilan qaytadi).
  const idOf = (item?: { id?: number } | null) => (item?.id != null ? String(item.id) : '');
  const branchId = ownOnly ? '' : openedGroup ? idOf(openedGroup.branch) : storedBranchId;
  const courseId = ownOnly ? '' : openedGroup ? idOf(openedGroup.course) : storedCourseId;
  const teacherId = ownOnly ? '' : openedGroup ? idOf(openedGroup.teacher) : storedTeacherId;

  /** `[id, nomi]` ro'yxati — takrorsiz, alifbo bo'yicha. */
  const uniqueOptions = useCallback(
    (list: Array<[number | undefined, string]>) => {
      const map = new Map<number, string>();
      list.forEach(([id, name]) => {
        if (id != null) map.set(id, name || String(id));
      });
      return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], lang));
    },
    [lang],
  );
  // Har bir tanlov oldingisiga bog'liq: kurslar — tanlangan filialdagilar, o'qituvchilar — tanlangan kursdagilar.
  const byBranch = useMemo(
    () => groups.filter((g) => !branchId || String(g.branch?.id ?? '') === branchId),
    [groups, branchId],
  );
  const byCourse = useMemo(
    () => byBranch.filter((g) => !courseId || String(g.course?.id ?? '') === courseId),
    [byBranch, courseId],
  );
  const filteredGroups = useMemo(
    () =>
      byCourse
        .filter((g) => !teacherId || String(g.teacher?.id ?? '') === teacherId)
        .sort((a, b) => a.name.localeCompare(b.name, lang, { numeric: true })),
    [byCourse, teacherId, lang],
  );
  const branchOptions = useMemo(
    () => uniqueOptions(groups.map((g): [number | undefined, string] => [g.branch?.id, getLocalized(g.branch, 'name', lang)])),
    [groups, lang, uniqueOptions],
  );
  const courseOptions = useMemo(
    () => uniqueOptions(byBranch.map((g): [number | undefined, string] => [g.course?.id, getLocalized(g.course, 'name', lang)])),
    [byBranch, lang, uniqueOptions],
  );
  const teacherOptions = useMemo(
    () =>
      uniqueOptions(
        byCourse.map((g): [number | undefined, string] => [
          g.teacher?.id,
          [g.teacher?.last_name, g.teacher?.first_name].filter(Boolean).join(' ') || g.teacher?.full_name || '',
        ]),
      ),
    [byCourse, uniqueOptions],
  );

  // Guruh almashtirish (paneldagi ro'yxat) — tarixda yangi qadam ochilmaydi; kartadan kelingani (`fromGroupList`)
  // saqlanadi, shunda «Guruhlar» tugmasi tarixda orqaga qaytadi.
  const selectGroup = (id: string) =>
    setSearchParams(id ? { groupId: id } : {}, { replace: true, state: id ? location.state : undefined });
  /** Kartalar sahifasiga qaytish: kartadan kelingan bo'lsa — tarixda orqaga (saralash tiklanadi), aks holda shu joyda. */
  const backToGroups = () => {
    if ((location.state as { fromGroupList?: boolean } | null)?.fromGroupList) navigate(-1);
    else selectGroup('');
  };
  const matchingGroups = (b: string, c: string, tc: string) =>
    groups.filter(
      (g) =>
        (!b || idOf(g.branch) === b) && (!c || idOf(g.course) === c) && (!tc || idOf(g.teacher) === tc),
    );
  /**
   * Filial / kurs / o'qituvchi tanlovi. Pastdagi tanlov yangi saralashda guruhsiz qolsa — bo'shatiladi (masalan boshqa
   * kursda shu o'qituvchining guruhi yo'q). Guruh ochiq bo'lsa (panel): yangi saralashda bitta guruh qolsa — o'sha
   * ochiladi, aks holda kartalar sahifasiga (shu saralash bilan) qaytiladi.
   */
  const changeFilter = (level: 'branch' | 'course' | 'teacher', value: string) => {
    const next = { branch: branchId, course: courseId, teacher: teacherId, [level]: value };
    if (level === 'branch' && next.course && !matchingGroups(next.branch, next.course, '').length) next.course = '';
    if (level !== 'teacher' && next.teacher && !matchingGroups(next.branch, next.course, next.teacher).length)
      next.teacher = '';
    setBranchId(next.branch);
    setCourseId(next.course);
    setTeacherId(next.teacher);
    if (!urlGroupId) return;
    const list = matchingGroups(next.branch, next.course, next.teacher);
    selectGroup(list.length === 1 ? String(list[0].id) : '');
  };

  // Sahifaning o'zi `student_attendance.view` bilan cheklangan (marshrutda).
  // Bu yerdagilar esa ICHKI amallarni cheklaydi — backend marshrutlari bilan BIR XIL:
  //  - lessons.create — bugungi dars yozuvini yaratish (`POST /lessons`);
  //  - lessons.edit — darsni boshlash/tugatish (`POST /lessons/{id}/start|end`; alohida `start/end`
  //    ruxsati bazada YO'Q);
  //  - student_attendance.create — yangi davomat/baho (`POST /student_attendance`). Backend buni faqat
  //    BOSHLANGAN (ongoing) dars sanasiga qabul qiladi va shu o'quvchi+sana yozuvi bo'lsa uni yangilaydi;
  //  - student_attendance.update — mavjud yozuvni o'zgartirish (`PUT`). DIQQAT: Rollar sahifasidagi
  //    «Tahrirlash» (`.edit`) ni backend marshruti tekshirmaydi — `permissionDeps` ikkalasini birga beradi;
  //  - student_attendance.delete — yozuvni o'chirish.
  const canEditLesson = usePermission('lessons.edit');
  const canCreateLesson = usePermission('lessons.create');
  const canCreateAttendance = usePermission('student_attendance.create');
  const canEditAttendance = usePermission('student_attendance.edit');
  const canUpdateAttendance = usePermission('student_attendance.update');
  const canBackdateAttendance = usePermission('student_attendance.backdate');
  const canDeleteAttendance = usePermission('student_attendance.delete');
  const hasAttendanceEditPermission = canEditAttendance || canUpdateAttendance;
  const canEndLesson = canEditLesson && !hasAttendanceEditPermission;

  // Tahrirlash ruxsati (`student_attendance.update`; Rollar sahifasida «Tahrirlash» bilan birga belgilanadi) bo'lsa —
  // o'qituvchi ham — istalgan O'TGAN dars sanasidagi MAVJUD davomat/bahoni o'zgartira oladi (backend `PUT` da dars
  // holatini tekshirmaydi; begona guruh — 403). Ilgari bunga guruhlarni yaratish/tahrirlash ruxsati ham kerak edi.
  // O'tgan kunga yangi belgi faqat `backdate` + `create` bilan ochiladi; kelajak sanalar yopiq.

  // Jadval keng bo'lganda sichqoncha bilan ushlab surish.
  const { ref: tableScrollRef, onMouseDown: onTableScrollMouseDown } =
    useDragScroll<HTMLDivElement>();

  // "Dars mavzusini kiriting" oynasi ruxsatdan tashqari — faqat pedagog
  // xodim kirganda avtomatik ochilishi uchun.
  const currentUser = useAuthStore((s) => s.user);
  const isTeachingStaff = (currentUser?.departments ?? []).some((d) =>
    isTeachingDepartment(d.name_uz),
  );

  const [currentYear, setCurrentYear] = usePageState('students-attendance.currentYear', new Date().getFullYear());
  const [currentMonth, setCurrentMonth] = usePageState('students-attendance.currentMonth', new Date().getMonth());
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [startTopic, setStartTopic] = useState('');
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [autoPrompted, setAutoPrompted] = useState(false);
  const [selectedCell, setSelectedCell] = useState<SelectedCell | null>(null);
  // Faqat o'qish uchun oynalar (1.9, audit 1.1): tahrirlash huquqi yo'q odam belgini bossa — holati, bahosi va izohi
  // (nega kelmagani; ilgari faqat sichqoncha ustiga kelganda, telefonda umuman ko'rinmasdi); o'quvchi ismi bosilsa —
  // shu sahifada kelgan ma'lumot va shu oy davomati (`students.show`, B-23).
  const [viewMark, setViewMark] = useState<{ studentId: number; date: string; attendance: Attendance } | null>(null);
  const [viewStudentId, setViewStudentId] = useState<number | null>(null);
  const canShowStudent = useShowPermission('students');

  const todayStr = useMemo(() => toTashkentDate(new Date()), []);

  // Guruh o'quvchilari VA oylik davomat — ruxsatdan qat'i nazar HAR DOIM guruhning o'z endpointidan, bitta so'rovda:
  //  `GET /groups/{id}/students-attendance?month=&year=` → `{ students: [{ ...o'quvchi, attendances: [...] }] }`.
  //  (Ilgari `students.view` → `/students`, `groups.show` → `/groups/{id}/students`, aks holda `/options/students`
  //  va alohida `/student_attendance/monthly` so'rovi bor edi.)
  const canShowGroup = usePermission('groups.show');
  const canViewLessons = usePermission('lessons.view');
  const {
    data: groupAttendance,
    isError: groupAttendanceError,
    isFetching: groupAttendanceFetching,
    refetch: refetchGroupAttendance,
  } = useQuery<GroupStudentsAttendance>({
    queryKey: ['student_attendance', 'group', groupId, currentYear, currentMonth],
    queryFn: () =>
      API.get(`/groups/${groupId}/students-attendance`, {
        params: { month: currentMonth + 1, year: currentYear },
      }).then((res) => parseGroupStudentsAttendance(res.data, Number(groupId))),
    enabled: !!groupId,
    // Oy almashtirilganda jadval bo'shab qolmasin — yangi javob kelguncha oldingisi ko'rinadi. Faqat SHU guruhniki:
    // ilgari guruh almashtirilganda ham oldingi guruh o'quvchilari ko'rinib turardi va bosilgan belgi yangi guruh
    // nomidan yozilardi (1.9, audit 3.14).
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === groupId ? prev : undefined),
  });
  const journalStudents = useJournalStudents(
    groupAttendance?.students,
    groupId,
    `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-01`,
  );
  const studentsData: StudentsResponse | undefined = groupAttendance && { data: journalStudents };
  const attendanceData: MonthlyAttendanceResponse | undefined = groupAttendance?.attendance;
  // Muzlatish davrlari (`utils/studentFreeze`): muzlatilgan kunlarda doira chiqmaydi (davomat belgilanmaydi).
  const freezeMap = useMemo(() => {
    const map = new Map<number, FreezePeriod[]>();
    (studentsData?.data ?? []).forEach((s) => map.set(s.id, freezePeriodsOf(s as unknown as Record<string, unknown>)));
    return map;
  }, [studentsData?.data]);
  const freezeOf = useCallback((id: number) => freezeMap.get(id) ?? [], [freezeMap]);
  const monthStart = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-01`;
  const monthEnd = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(
    new Date(currentYear, currentMonth + 1, 0).getDate(),
  ).padStart(2, '0')}`;
  // Familiya → Ism → Otasining ismi bo'yicha alifbo tartibida. Butun oy muzlatilgan o'quvchi (muzlatilgan oydan
  // keyingi oylar) ro'yxatda chiqmaydi — shu oyda davomat belgisi bo'lsa chiqadi (yozuv yashirinib qolmasin).
  // Ro'yxat qoidasi (2026-12-16):
  //  - ko'chirilgan / guruhdan chiqarilgan o'quvchi (`transferred` / `left`) chiqqan oyida FAQAT shu oyda davomati
  //    bo'lsa ko'rinadi — eski davomati va «Ko'chirilgan · 16.12» bilan; davomati bo'lmasa chiqmaydi. O'quvchilar soniga
  //    kirmaydi. Hali o'qigan oldingi oylarda — odatdagidek. Tashlab ketgan / bitirganlar avvalgidek;
  //  - guruhga ko'rilayotgan oydan KEYIN qo'shilgan o'quvchi chiqmaydi (o'sha oyda davomati bo'lsa — chiqadi).
  const { sortedStudents, currentCount } = useMemo(() => {
    const hasMarks = (id: number) =>
      (groupAttendance?.attendance[id] ?? []).some((x) => String(x.date).slice(0, 7) === monthStart.slice(0, 7));
    const isMovedOut = (s: { status?: string }) => {
      if (s.status !== 'transferred' && s.status !== 'left') return false;
      const left = leftDateOf(s);
      return !left || left <= monthEnd;
    };
    const visible = journalStudents.filter(
      (s) =>
        hasMarks(s.id) ||
        (!isRangeFrozen(freezeOf(s.id), monthStart, monthEnd, todayStr) &&
          !isMovedOut(s) &&
          (joinedDateOf(s) ?? '') <= monthEnd),
    );
    const moved = visible.filter(isMovedOut);
    return {
      sortedStudents: [...visible].sort(
        (x, y) => getFullName(x).localeCompare(getFullName(y), 'uz', { sensitivity: 'base' }) || x.id - y.id,
      ),
      currentCount: visible.length - moved.length,
    };
  }, [groupAttendance?.attendance, journalStudents, freezeOf, monthStart, monthEnd, todayStr]);
  // Guruhda bo'lgan oraliq: qo'shilgan sanadan oldin va chiqqan sanadan (`left_at`) boshlab katak yopiq. Chiqqandan
  // keyingi belgi faqat ko'rinadi; qo'shilgandan oldin (xato) qo'yilgan belgini tuzatish mumkin (1.9, guruhdagi holat).
  const { leftMap, joinedMap } = useMemo(() => {
    const left = new Map<number, string>();
    const joined = new Map<number, string>();
    journalStudents.forEach((s) => {
      const leftAt = leftDateOf(s);
      const joinedAt = joinedDateOf(s);
      if (leftAt) left.set(s.id, leftAt);
      if (joinedAt) joined.set(s.id, joinedAt);
    });
    return { leftMap: left, joinedMap: joined };
  }, [journalStudents]);
  const isLeftOn = useCallback(
    (id: number, dateStr: string) => {
      const left = leftMap.get(id);
      return !!left && dateStr >= left;
    },
    [leftMap],
  );
  const isBeforeJoin = useCallback(
    (id: number, dateStr: string) => {
      const joined = joinedMap.get(id);
      return !!joined && dateStr < joined;
    },
    [joinedMap],
  );

  // Guruh tafsiloti (nomi, dars kunlari): `groups.show` bo'lsa `/groups/{id}`, bo'lmasa tanlov ro'yxatidan.
  const { data: fullGroupData } = useQuery<GroupData>({
    queryKey: ['group', groupId],
    queryFn: () => API.get(`/groups/${groupId}`).then((res) => res.data.data ?? res.data),
    enabled: !!groupId && canShowGroup,
  });
  const { data: groupOptionRows = [] } = useOptions('groups', undefined, { enabled: !!groupId && !canShowGroup });
  const groupData: GroupData | undefined = canShowGroup
    ? fullGroupData
    : (() => {
        const o = groupOptionRows.find((row) => String(row.id) === String(groupId)) as
          | (Option & { days?: string[]; start_time?: string; end_time?: string })
          | undefined;
        return o
          ? ({ id: o.id, name: o.label, days: o.days ?? [], start_time: o.start_time, end_time: o.end_time } as unknown as GroupData)
          : undefined;
      })();

  // Davomat faqat "ongoing" dars paytida qo'yiladi — bugungi darsni topamiz.
  // `silentError: true` — `lessons.view` ruxsati yo'q bo'lsa, butun sahifani
  // "buzilgandek" ko'rsatadigan qizil xabar chiqmaydi; sahifa shunchaki
  // dars-holatiga bog'liq imkoniyatlarsiz (start/end) ishlashda davom etadi.
  const {
    data: lessonsData,
    isSuccess: lessonsLoaded,
    isFetching: lessonsFetching,
  } = useQuery<Lesson[]>({
    queryKey: ['lessons', groupId],
    queryFn: () => {
      const config: SilentForbiddenConfig = {
        params: { group_id: groupId, per_page: 200 },
        skip403Toast: true,
      };
      return API.get('/lessons', config).then((res) => {
        const arr = Array.isArray(res.data) ? res.data : (res.data?.data ?? []);
        return arr as Lesson[];
      });
    },
    // Darslar (bugungi dars holati) — faqat rolda «Darslar» ruxsati bo'lsa.
    enabled: !!groupId && canViewLessons,
    retry: false,
  });

  const todayLesson = useMemo(
    () =>
      (lessonsData ?? []).find(
        (l) => Number(l.group_id) === Number(groupId) && isSameDay(l.date, new Date()),
      ),
    [lessonsData, groupId],
  );
  const lessonStatus = todayLesson?.status;
  const lessonActive = lessonStatus === 'ongoing';
  // Darslar ro'yxati hali kelmagan (yoki yangilanayotgan) paytda bugungi dars «yo'q» deb ko'rinib, «Darsni boshlash»
  // oynasi ochilar va ikkinchi dars yaratilishi mumkin edi. Endi ro'yxat yuklangach ochiladi (1.9, audit 3.14).
  const lessonsReady = !canViewLessons || (lessonsLoaded && !lessonsFetching);

  // Darsni boshlash: yozuv bo'lsa — `lessons.edit` (start); bo'lmasa avval yaratiladi — `lessons.create` ham kerak.
  const canStartLesson =
    canEditLesson && !hasAttendanceEditPermission && (todayLesson ? true : canCreateLesson);

  // Bugun guruhning dars kunimi? (group.days asosida)
  const todayIsLessonDay = useMemo(() => {
    if (!groupData?.days) return false;
    const todayDow = new Date().getDay();
    return groupData.days.some((d) => DAY_INDEX[d.toLowerCase()] === todayDow);
  }, [groupData]);

  // Dars vaqti — guruhning start_time/end_time (masalan "15:00-16:30").
  const lessonTime = useMemo(() => {
    const g = groupData as Record<string, unknown> | undefined;
    const fmt = (v: unknown) => (typeof v === 'string' ? v.slice(0, 5) : '');
    const start = fmt(g?.start_time);
    const end = fmt(g?.end_time);
    if (!start && !end) return '';
    return end ? `${start}-${end}` : start;
  }, [groupData]);

  /**
   * Xato xabari — sahifaning O'ZI ko'rsatadi (so'rovlar `silentError` bilan ketadi, aks holda bitta xato uchun
   * ikkita bildirishnoma chiqardi: umumiy «• score: The score field…» va sahifaniki).
   */
  const showError = (error: unknown, fallbackKey: string) => {
    // Ish vaqtidan tashqarida bekor qilingan so'rov — xabari allaqachon chiqqan.
    if (axios.isCancel(error)) return;
    const response = (error as ApiError)?.response;
    const raw = typeof response?.data?.message === 'string' ? response.data.message : '';
    // Ruxsat middleware'ining inglizcha matni o'rniga tushunarli xabar; backendning o'zbekcha sababi
    // («Bu guruh sizga biriktirilmagan.») o'z holicha chiqadi.
    const message =
      response?.status === 403 && (!raw || /right permissions|unauthorized|forbidden/i.test(raw))
        ? t('studentsAttendance.no_permission')
        : getApiErrorMessage(error, t(fallbackKey));
    notifyError(message, t('studentsAttendance.notif_error_title'));
  };

  const showSuccess = (messageKey: string) =>
    notifySuccess(t(messageKey), t('studentsAttendance.notif_success_title'));

  const silent: SilentForbiddenConfig = { silentError: true };

  const invalidateAttendanceQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['student_attendance'] });
    // balansi davomatdan keyin o'zgaradi — o'quvchilar ro'yxatini ham yangilaymiz
    queryClient.invalidateQueries({ queryKey: ['students', groupId] });
    queryClient.invalidateQueries({ queryKey: ['group', groupId] });
  };

  /** Dars holati o'zgardi — shu sahifadagi ro'yxat ham, Darslar sahifasining keshi ham (`['lessons', …]`) yangilanadi. */
  const refreshLessons = () => queryClient.invalidateQueries({ queryKey: ['lessons'] });

  /** Dars allaqachon boshlangan/tugatilgan (409) — oyna yopiladi, holat qayta o'qiladi. */
  const closeStartOnConflict = (error: unknown) => {
    if ((error as ApiError)?.response?.status === 409) setStartModalOpen(false);
  };

  const startLessonMutation = useMutation({
    mutationFn: (id: number) => API.post(`/lessons/${id}/start`, undefined, silent),
    onSuccess: () => {
      setStartModalOpen(false);
      showSuccess('studentsAttendance.lesson_started');
    },
    onError: (error) => {
      closeStartOnConflict(error);
      showError(error, 'studentsAttendance.lesson_start_error');
    },
    // Xato bo'lsa ham (masalan 409 — allaqachon boshlangan) holatni yangilaymiz.
    onSettled: () => refreshLessons(),
  });

  // Bugungi dars yozuvi bo'lmasa — avval yaratamiz (mavzu bilan), so'ng boshlaymiz.
  const createAndStartMutation = useMutation({
    mutationFn: async (topic: string) => {
      const form = new FormData();
      form.append('group_id', String(groupId));
      form.append('date', todayStr);
      form.append('topic_uz', topic);
      // Backend `homework_title_uz` ni majburiy qiladi — uy vazifasi dars tugaganda Darslar sahifasida beriladi.
      form.append('homework_title_uz', HOMEWORK_PLACEHOLDER);
      const res = await API.post('/lessons', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        ...silent,
      });
      const created = (res.data?.data ?? res.data) as Lesson | undefined;
      if (created?.id) {
        await API.post(`/lessons/${created.id}/start`, undefined, silent);
      }
      return created;
    },
    onSuccess: () => {
      setStartModalOpen(false);
      setStartTopic('');
      showSuccess('studentsAttendance.lesson_started');
    },
    onError: (error) => {
      closeStartOnConflict(error);
      showError(error, 'studentsAttendance.lesson_start_error');
    },
    // Dars yaratilib, boshlash xato bergan bo'lsa ham — yozuv ro'yxatda paydo bo'ladi, qayta bosilganda faqat boshlanadi.
    onSettled: () => refreshLessons(),
  });

  const startBusy = startLessonMutation.isPending || createAndStartMutation.isPending;

  const handleConfirmStart = () => {
    if (startBusy || !lessonsReady) return;
    if (todayLesson) {
      startLessonMutation.mutate(todayLesson.id);
    } else if (startTopic.trim()) {
      createAndStartMutation.mutate(startTopic.trim());
    }
  };

  // Dars boshlanishi kerak bo'lgan holat (bugun dars kuni, hali ongoing/completed emas).
  const startNeeded =
    lessonsReady &&
    Boolean(todayLesson || todayIsLessonDay) &&
    lessonStatus !== 'ongoing' &&
    lessonStatus !== 'completed';

  // Guruh tanlangach / ma'lumot yuklangach — start modalini bir marta avtomatik ochamiz.
  // Effekt emas, render fazasida (ConfirmModal'dagi kabi) — cascading render bo'lmasligi uchun.
  // FAQAT darsni boshlash ruxsati bo'lganlar uchun — aks holda modal ochilib,
  // backend so'rovni rad etib (403) "Ruxsat yo'q" xabari chiqib qolardi. Va
  // FAQAT pedagog xodim uchun — aks holda shu ruxsatga ega admin/boshqa
  // xodim har qanday guruhni ochganida ham "mavzu kiriting" oynasi
  // bexosdan chiqaverardi.
  if (startNeeded && !autoPrompted && canStartLesson && isTeachingStaff) {
    setAutoPrompted(true);
    setStartModalOpen(true);
  }

  const endLessonMutation = useMutation({
    mutationFn: (id: number) => API.post(`/lessons/${id}/end`, undefined, silent),
    onSuccess: (_res, id) => {
      showSuccess('studentsAttendance.lesson_ended');
      // Dars tugagach — uy vazifasini biriktirish uchun darslar sahifasiga o'tamiz,
      // guruh + o'sha sana bilan modal avtomatik ochiladi. (Faqat MUVAFFAQIYATDA: ilgari xato bo'lsa ham
      // o'tib ketar, dars esa tugamagan holda qolardi.)
      navigate(`/lessons?groupId=${groupId}&date=${todayStr}&openHomework=1&lessonId=${id}`);
    },
    onError: (error) => showError(error, 'studentsAttendance.lesson_end_error'),
    onSettled: () => {
      setConfirmEndOpen(false);
      refreshLessons();
      invalidateAttendanceQueries();
    },
  });

  const createMutation = useMutation({
    mutationFn: (data: Attendance) => API.post('/student_attendance', data, silent),
    onSuccess: () => {
      invalidateAttendanceQueries();
      setSelectedCell(null);
    },
    onError: (error) => showError(error, 'studentsAttendance.attendance_error'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, ...data }: Pick<Attendance, 'status' | 'score' | 'comment_uz'> & { id: number }) =>
      API.put(`/student_attendance/${id}`, data, silent),
    onSuccess: () => {
      invalidateAttendanceQueries();
      setSelectedCell(null);
    },
    onError: (error) => showError(error, 'studentsAttendance.attendance_error'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => API.delete(`/student_attendance/${id}`, silent),
    onSuccess: () => {
      invalidateAttendanceQueries();
      setSelectedCell(null);
    },
    onError: (error) => showError(error, 'studentsAttendance.attendance_error'),
  });

  // Jadval kunlari + shu oyda belgi (davomat/baho) bor sanalar. Ilgari faqat guruhning HOZIRGI dars kunlari
  // olinardi: jadval o'zgarsa, eski kunlardagi davomat va baholar ko'rinmay qolardi (1.9, audit 3.14).
  const lessonDatesInMonth = useMemo(() => {
    const totalDays = new Date(currentYear, currentMonth + 1, 0).getDate();
    const lessonDays = (groupData?.days ?? []).map((d: string) => DAY_INDEX[d.toLowerCase()]);
    const monthPrefix = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-`;
    const markedDays = new Set<number>();
    Object.values(attendanceData ?? {}).forEach((list) =>
      (list ?? []).forEach((a) => {
        const date = String(a.date);
        if (date.startsWith(monthPrefix)) markedDays.add(Number(date.slice(8, 10)));
      }),
    );
    const result: number[] = [];
    for (let day = 1; day <= totalDays; day++) {
      const date = new Date(currentYear, currentMonth, day);
      if (lessonDays.includes(date.getDay()) || markedDays.has(day)) {
        result.push(day);
      }
    }
    return result;
  }, [currentYear, currentMonth, groupData, attendanceData]);

  const dateOf = useCallback(
    (day: number) =>
      `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    [currentYear, currentMonth],
  );

  const getWeekday = useCallback(
    (day: number) => {
      const date = new Date(currentYear, currentMonth, day);
      return t(`studentsAttendance.weekdays.${WEEKDAY_KEYS[date.getDay()]}`);
    },
    [currentYear, currentMonth, t],
  );

  /**
   * Katakcha bosilganda qaysi amal bajariladi (yoki `null` — yopiq):
   *  - bo'sh katak: bugungi boshlangan dars yoki `backdate` + `create` ruxsati bilan o'tgan sana;
   *  - mavjud belgi: `update` (tahrirlash) ruxsati bilan — bugungi va istalgan o'tgan sana;
   *    faqat `create` ruxsati bilan — bugungi dars davomida qayta saqlash (xatoni tuzatish).
   */
  const cellModeOf = useCallback(
    (dateStr: string, hasRecord: boolean): CellMode | null => {
      const liveToday = lessonActive && dateStr === todayStr;
      if (!hasRecord) {
        if (dateStr < todayStr) {
          return canBackdateAttendance && canCreateAttendance ? 'create' : null;
        }
        return canCreateAttendance && liveToday ? 'create' : null;
      }
      if (canUpdateAttendance && dateStr <= todayStr) return 'put';
      if (canCreateAttendance && liveToday) return 'upsert';
      return null;
    },
    [lessonActive, todayStr, canCreateAttendance, canUpdateAttendance, canBackdateAttendance],
  );

  const findAttendance = useCallback(
    (studentId: number, dateStr: string) =>
      (attendanceData?.[studentId] || []).find((a) => String(a.date).startsWith(dateStr)),
    [attendanceData],
  );

  const handleCellClick = useCallback(
    (studentId: number, day: number) => {
      const dateStr = dateOf(day);
      if (isFrozenOn(freezeOf(studentId), dateStr, todayStr)) {
        notifyWarning(t('studentFreeze.cellBlocked'));
        return;
      }
      // Guruhdan chiqqan kun: belgilash ochilmaydi; oldin qo'yilgan belgi faqat o'qish uchun ko'rinadi
      // (1.9, guruhdagi holat).
      if (isLeftOn(studentId, dateStr)) {
        const existing = findAttendance(studentId, dateStr);
        if (existing) setViewMark({ studentId, date: dateStr, attendance: existing });
        else notifyWarning(t('groupStatus.cellLeft'));
        return;
      }
      const attendance = findAttendance(studentId, dateStr);
      if (!attendance && isBeforeJoin(studentId, dateStr)) {
        notifyWarning(t('groupStatus.cellBefore'));
        return;
      }
      const mode = cellModeOf(dateStr, !!attendance);
      if (!mode) {
        // Belgi bor, lekin o'zgartirib bo'lmaydi — faqat o'qish uchun oynada ko'rsatiladi (1.9, audit 1.1).
        if (attendance) {
          setViewMark({ studentId, date: dateStr, attendance });
          return;
        }
        // Yopiq katak — sababini aytamiz (ilgari bosilganda hech narsa bo'lmasdi).
        if (dateStr === todayStr && canCreateAttendance) {
          if (lessonStatus === 'completed') notifyWarning(t('studentsAttendance.lesson_closed'));
          else if (!lessonActive && (todayLesson || todayIsLessonDay)) notifyWarning(t('studentsAttendance.start_first'));
        } else if (
          dateStr < todayStr &&
          !attendance &&
          canCreateAttendance &&
          !canBackdateAttendance
        ) {
          notifyWarning(t('studentsAttendance.past_empty'));
        }
        return;
      }
      setSelectedCell({ studentId, date: dateStr, attendance, mode });
    },
    [dateOf, freezeOf, isLeftOn, isBeforeJoin, findAttendance, cellModeOf, todayStr, canCreateAttendance, canUpdateAttendance, canBackdateAttendance, lessonStatus, lessonActive, todayLesson, todayIsLessonDay, t],
  );

  // Telefonda har o'quvchi kartasidagi kunlar qatori gorizontal aylanadi — bugungi kun ko'rinib tursin.
  const todayDay = useMemo(() => {
    const [y, m, d] = todayStr.split('-').map(Number);
    return y === currentYear && m === currentMonth + 1 ? d : null;
  }, [todayStr, currentYear, currentMonth]);
  const studentCount = studentsData?.data?.length ?? 0;
  useEffect(() => {
    if (todayDay === null) return;
    const center = (scroller: HTMLElement | null, target: HTMLElement | null) => {
      if (!scroller || !target) return;
      const offset = target.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
      scroller.scrollLeft += offset - (scroller.clientWidth - target.clientWidth) / 2;
    };
    const table = tableScrollRef.current;
    if (table && table.scrollWidth > table.clientWidth) {
      center(table, table.querySelector<HTMLElement>('th.ag-day.is-today'));
    }
  }, [todayDay, studentCount, lessonDatesInMonth, tableScrollRef]);

  const handleSaveAttendance = (mark: AttendanceMark) => {
    if (!selectedCell) return;
    // `score`/`comment_uz` — `null` ham yuboriladi: PUT'da so'rovda YO'Q maydon o'zgarmay qolardi
    // (bahoni o'chirib bo'lmasdi, «sababli»dan boshqa holatga o'tganda eski sabab qolib ketardi).
    const values = {
      status: mark.status,
      score: mark.grade,
      comment_uz: mark.comment || null,
    };

    if (selectedCell.mode === 'put' && selectedCell.attendance?.id) {
      updateMutation.mutate({ id: selectedCell.attendance.id, ...values });
    } else {
      createMutation.mutate({
        student_id: selectedCell.studentId,
        group_id: Number(groupId),
        date: selectedCell.date,
        ...values,
      });
    }
  };

  const handleDeleteAttendance = () => {
    if (selectedCell?.attendance?.id) {
      deleteMutation.mutate(selectedCell.attendance.id);
    }
  };

  const monthKeys = [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sept',
    'oct',
    'nov',
    'dec',
  ];

  const selectedStudent = selectedCell
    ? studentsData?.data?.find((s) => s.id === selectedCell.studentId)
    : undefined;
  const selectedStudentName = getFullName(selectedStudent);
  const selectedDateLabel = selectedCell
    ? `${formatDate(selectedCell.date)}, ${t(
        `studentsAttendance.weekdays.${WEEKDAY_KEYS[new Date(`${selectedCell.date}T00:00:00`).getDay()]}`,
      )}`
    : '';
  const markBusy = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const groupName = groupData?.name ?? '';
  const todayLessonTopic = todayLesson ? getLocalized(todayLesson, 'topic', i18n.language) : '';

  // ── Guruh ma'lumoti satri (maktab davomatidagi `pj-info` kabi) ──
  // `/groups/{id}` (`groups.show`) kurs, bosqich, o'qituvchi, xona va filialni beradi; ruxsat bo'lmasa (`/options/groups`)
  // faqat nomi, kunlari va vaqti bor — bo'sh maydonlar ko'rsatilmaydi.
  const named = (value: string) => (value && value !== '-' ? value : '');
  const groupObj = (groupData ?? {}) as Record<string, unknown>;
  const groupCourse = named(groupObj.course ? getLocalized(groupObj.course, 'name', lang) : '');
  const groupLevel = named(groupObj.level ? getLocalized(groupObj.level, 'name', lang) : '');
  const groupRoom = named(groupObj.room ? getLocalized(groupObj.room, 'name', lang) : '');
  // Xona sig'imi — backend `room.capacity` da beradi (`groups.show` bo'lsa). Yo'q/noto'g'ri bo'lsa ko'rsatilmaydi.
  // Maydon nomi boshqacha bo'lsa (`seats`, `max_students`) — faqat shu yerda almashtiring.
  const groupRoomCapacity = (() => {
    const room = groupObj.room as { capacity?: unknown } | null | undefined;
    const raw = room?.capacity;
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  })();
  const groupTeacher = (() => {
    const teacher = groupObj.teacher as { last_name?: string; first_name?: string; full_name?: string } | null | undefined;
    if (!teacher) return '';
    return [teacher.last_name, teacher.first_name].filter(Boolean).join(' ') || teacher.full_name || '';
  })();
  const groupDays = (groupData?.days ?? [])
    .map((d) => String(d).toLowerCase())
    .filter((d) => d in DAY_INDEX)
    .sort((a, b) => WEEK_ORDER.indexOf(a) - WEEK_ORDER.indexOf(b))
    .map((d) => t(`studentsAttendance.weekdays.${WEEKDAY_KEYS[DAY_INDEX[d]]}`))
    .join(', ');

  // Bugungi dars holati — faqat «Darslar» ruxsati bo'lsa ma'lum (`lessons.view`).
  const lessonChip: { cls: string; text: string } | null = !canViewLessons
    ? null
    : lessonStatus === 'ongoing'
      ? { cls: 'is-live', text: t('studentsAttendance.lesson_ongoing', 'Dars davom etmoqda') }
      : lessonStatus === 'completed'
        ? { cls: 'is-done', text: t('studentsAttendance.lesson_completed') }
        : todayLesson || todayIsLessonDay
          ? { cls: 'is-wait', text: t('studentsAttendance.lesson_not_started', 'Dars hali boshlanmagan') }
          : { cls: 'is-none', text: t('studentsAttendance.no_lesson_today') };

  const studentsLoaded = !!groupAttendance;
  // Jurnal so'rovi xato bilan tugadi — ilgari «Yuklanmoqda…» cheksiz turib qolardi (1.9, audit 2.6).
  const journalFailed = groupAttendanceError && !groupAttendance;

  /** Oy almashtirish (yil chegarasidan o'tadi). */
  const shiftMonth = (delta: number) => {
    const d = new Date(currentYear, currentMonth + delta, 1);
    setCurrentYear(d.getFullYear());
    setCurrentMonth(d.getMonth());
  };

  // Guruh tanlovi: saralangan guruhlar; havola bilan ochilgan guruh saralashga tushmasa ham ro'yxatda ko'rinib turadi.
  const groupSelectOptions: Array<[string, string]> = filteredGroups.map((g) => [String(g.id), g.name]);
  if (groupId && !groupSelectOptions.some(([id]) => id === groupId)) {
    const current = groups.find((g) => String(g.id) === groupId);
    groupSelectOptions.unshift([groupId, current?.name ?? groupName ?? `#${groupId}`]);
  }

  /** Katak sarlavhasi: «Keldi · Baho: 5 · sabab». */
  const cellTitle = (att: Attendance | undefined) =>
    att
      ? [
          t(`studentsAttendance.${att.status}`),
          att.score !== undefined && att.score !== null ? `${t('studentsAttendance.baho')}: ${att.score}` : '',
          att.comment_uz ?? '',
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

  /**
   * O'quvchi holati belgisi (Aktiv / Muzlatilgan / …). Muzlatish sanasi ma'lum bo'lsa — holat bugungi sanaga qarab:
   * hozir muzlatilgan → «Muzlatilgan · 10.12» (backend holati hali «active» bo'lsa ham); muzlatish tugagan yoki hali
   * boshlanmagan → «Aktiv». Sana va davr — sichqoncha ustiga kelganda.
   * Holat — o'quvchining SHU guruhdagi holati (`status`, backend 2026-12-15 dan); noma'lum holatda backend nomi
   * (`status_label`), guruhdan chiqqanda — qaysi sanadan (sichqoncha ustida) (1.9, guruhdagi holat).
   */
  const statusBadge = (student: { id: number; status?: string; status_label?: string | null; plain_move?: boolean }) => {
    const periods = freezeOf(student.id);
    const freeze = freezeStateOf(periods, todayStr);
    const frozenNow = freeze?.state === 'frozen';
    const status = frozenNow
      ? 'frozen'
      : periods.some((p) => p.from) && isFrozenStatus(student.status)
        ? 'active'
        : student.status;
    const known = getStatusMeta(status);
    const label = !known && student.status_label?.trim() ? student.status_label.trim() : null;
    const meta = known ?? (label ? { key: '', cls: 'badge-neutral' } : STUDENT_STATUS_META.active);
    const period = freeze?.period;
    const left = leftMap.get(student.id);
    // Ko'chirilgan / chiqarilgan — sanasi bilan («Ko'chirilgan · 16.12», sanasiz o'tkazish — «O'tdi · 16.12»).
    const movedAt = status === 'transferred' || status === 'left' ? left : undefined;
    const title = !freeze
      ? left
        ? t('groupStatus.cellLeftSince', { date: formatDate(left) })
        : undefined
      : freeze.state === 'scheduled'
        ? t('studentFreeze.scheduled', { date: formatDate(period?.from) })
        : !period?.from
          ? t('studentFreeze.frozenNoDate')
          : period.until
            ? t('studentFreeze.frozenUntil', { from: formatDate(period.from), until: formatDate(period.until) })
            : t('studentFreeze.frozenSince', { date: formatDate(period.from) });
    return (
      <span className={`ag-badge ${meta.cls}`} title={title}>
        {student.plain_move ? t('groupStatus.status.moved') : (label ?? t(meta.key))}
        {movedAt && <span className="ag-badge__date">· {formatDate(movedAt).slice(0, 5)}</span>}
        {frozenNow && period?.from && <span className="ag-badge__date">· {formatDate(period.from).slice(0, 5)}</span>}
      </span>
    );
  };

  /** ID + oxirgi to'lov sanasi + balans (o'ng ustun va telefondagi karta pastida) — asl jadvaldagi kabi. */
  const balanceBlock = (student: (typeof sortedStudents)[number]) => {
    const lastPayment = formatDate(student.last_payment_date, '');
    return (
      <>
        <span className="ag-bal__line ag-bal__id">
          {t('studentsAttendance.id')}: {student.id}
        </span>
        {lastPayment && (
          <span className="ag-bal__line ag-bal__muted" title={t('studentsAttendance.oxirgi_tolov_sanasi')}>
            {lastPayment}
          </span>
        )}
        {/* Balans faqat backend bergan bo'lsa (`payments.create|students.show` — `/options/students` `extra_if`):
            o'qituvchida maydon kelmaydi — ilgari «Balans: NaN» chiqardi. */}
        {hasBalance(student) && (
          <span
            className={`ag-bal__line ag-bal__sum ${Number(student.balance) < 0 ? 'ag-bal__sum--debt' : 'ag-bal__sum--ok'}`}
          >
            {t('studentsAttendance.balance')}: {formatMoney(student.balance)}
          </span>
        )}
      </>
    );
  };

  // Guruh tanlanmagan — «Guruhni tanlang» kartalar sahifasi (1.7 dagi kabi). Kartani bosganda shu guruh davomati
  // (panelda guruhning kursi, o'qituvchisi va o'zi tanlangan holda) ochiladi.
  if (!groupId) {
    const filterSelect = (
      level: 'branch' | 'course' | 'teacher',
      label: string,
      value: string,
      allLabel: string,
      options: Array<[number, string]>,
    ) => (
      <label className="group-selector-filter">
        <span>{label}</span>
        <select value={value} onChange={(e) => changeFilter(level, e.target.value)}>
          <option value="">{allLabel}</option>
          {options.map(([id, name]) => (
            <option key={id} value={String(id)}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
    return (
      <div className="attendance-container container">
        <div className="group-selector-wrapper">
          <h3 className="group-selector-title">{t('studentsAttendance.select_group', 'Guruhni tanlang')}</h3>
          {!ownOnly && (
            <div className="group-selector-filters">
              {branchOptions.length > 1 &&
                filterSelect(
                  'branch',
                  t('preschool.attendance.branch'),
                  branchId,
                  t('preschool.attendance.allBranches'),
                  branchOptions,
                )}
              {filterSelect(
                'course',
                t('studentsAttendance.filter_course', 'Kurs bo‘yicha'),
                courseId,
                t('studentsAttendance.all_courses', 'Barcha kurslar'),
                courseOptions,
              )}
              {filterSelect(
                'teacher',
                t('studentsAttendance.filter_teacher', 'O‘qituvchi bo‘yicha'),
                teacherId,
                t('studentsAttendance.all_teachers', 'Barcha o‘qituvchilar'),
                teacherOptions,
              )}
            </div>
          )}
          {groupsPending ? (
            <div className="group-selector-no-results">{t('studentsAttendance.loading', 'Yuklanmoqda…')}</div>
          ) : groupsFailed ? (
            // Guruhlar so'rovi yiqildi — «Guruh topilmadi» emas (1.9, audit 2.6).
            <LoadErrorState onRetry={refetchGroups} retrying={groupsRefetching} />
          ) : filteredGroups.length ? (
            <div className="group-cards-grid">
              {filteredGroups.map((g) => (
                <GroupCard key={g.id} group={g} />
              ))}
            </div>
          ) : (
            <div className="group-selector-no-results">
              {groups.length === 0
                ? t('studentsAttendance.no_groups', 'Guruh topilmadi')
                : t('studentsAttendance.no_filtered_groups', 'Bu saralash bo‘yicha guruh topilmadi')}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`attendance-container container sa-page${
        canStartLesson || canEndLesson ? ' has-lesson-controls' : ''
      }`}
    >
      <div className="sa-board">
        {/* To'q ko'k panel — maktab davomati (`PreschoolJournal`) bilan bir xil: oy almashtirish, filtrlar, belgilar izohi */}
        <div className="sa-top">
          <div className="sa-top-left">
            <button
              type="button"
              className="sa-nav-btn"
              aria-label={t('preschool.attendance.prevMonth')}
              onClick={() => shiftMonth(-1)}
            >
              <i className="fa-solid fa-chevron-left" aria-hidden="true" />
            </button>
            {/* Oy tanlash oynasi — Xodim davomatidagi bilan bir xil (brauzerning oy oynasi emas). */}
            <MonthPicker
              year={currentYear}
              month={currentMonth + 1}
              onChange={(y, m) => {
                setCurrentYear(y);
                setCurrentMonth(m - 1);
              }}
              label={`${t(`studentsAttendance.months.${monthKeys[currentMonth]}`)} ${currentYear}`}
              buttonClassName="sa-period__label"
              ariaLabel={t('preschool.attendance.month')}
            />
            <button
              type="button"
              className="sa-nav-btn"
              aria-label={t('preschool.attendance.nextMonth')}
              onClick={() => shiftMonth(1)}
            >
              <i className="fa-solid fa-chevron-right" aria-hidden="true" />
            </button>

            {/* Filial — faqat guruhlar bir nechta filialda bo'lsa (bitta filial xodimida ortiqcha tanlov chiqmaydi).
                O'qituvchida (ownOnly) filial, kurs va o'qituvchi tanlovlari yo'q — faqat guruh. */}
            {!ownOnly && branchOptions.length > 1 && (
              <div className="sa-filter">
                <select
                  value={branchId}
                  title={t('preschool.attendance.branch')}
                  aria-label={t('preschool.attendance.branch')}
                  onChange={(e) => changeFilter('branch', e.target.value)}
                >
                  <option value="">{t('preschool.attendance.allBranches')}</option>
                  {branchOptions.map(([id, name]) => (
                    <option key={id} value={String(id)}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {!ownOnly && (
              <>
                <div className="sa-filter">
                  <select
                    value={courseId}
                    title={t('studentsAttendance.filter_course', 'Kurs bo‘yicha')}
                    aria-label={t('studentsAttendance.filter_course', 'Kurs bo‘yicha')}
                    onChange={(e) => changeFilter('course', e.target.value)}
                  >
                    <option value="">{t('studentsAttendance.all_courses', 'Barcha kurslar')}</option>
                    {courseOptions.map(([id, name]) => (
                      <option key={id} value={String(id)}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sa-filter">
                  <select
                    value={teacherId}
                    title={t('studentsAttendance.filter_teacher', 'O‘qituvchi bo‘yicha')}
                    aria-label={t('studentsAttendance.filter_teacher', 'O‘qituvchi bo‘yicha')}
                    onChange={(e) => changeFilter('teacher', e.target.value)}
                  >
                    <option value="">{t('studentsAttendance.all_teachers', 'Barcha o‘qituvchilar')}</option>
                    {teacherOptions.map(([id, name]) => (
                      <option key={id} value={String(id)}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div className="sa-filter">
              <select
                value={groupId}
                title={t('studentsAttendance.group')}
                aria-label={t('studentsAttendance.group')}
                onChange={(e) => (e.target.value ? selectGroup(e.target.value) : backToGroups())}
              >
                <option value="">{t('studentsAttendance.select_group', 'Guruhni tanlang')}</option>
                {groupSelectOptions.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="sa-legend">
            {ATTENDANCE_STATUSES.map((status) => (
              <span key={status} className="sa-legend__item">
                <span className={`sa-legend__box sa-legend__box--${status}`} aria-hidden="true" />
                {t(`studentsAttendance.${status}`)}
              </span>
            ))}
          </div>
        </div>

        <div className="sa-content">
          <div className="sa-info">
            <button type="button" className="sa-back" onClick={backToGroups}>
              <i className="fa-solid fa-chevron-left" aria-hidden="true" />
              {t('studentsAttendance.back_to_groups', 'Guruhlar')}
            </button>
            <span className="sa-info__group">
              <strong>{groupName || '…'}</strong>
              {[groupCourse, groupLevel].filter(Boolean).map((part) => (
                <span key={part}> · {part}</span>
              ))}
            </span>
            {groupTeacher && (
              <span title={t('studentsAttendance.teacher', 'O‘qituvchi')}>
                <i className="fa-solid fa-user" aria-hidden="true" /> {groupTeacher}
              </span>
            )}
            {(groupDays || lessonTime) && (
              <span title={t('groupCard.days', 'Dars kunlari')}>
                <i className="fa-solid fa-calendar-week" aria-hidden="true" />{' '}
                {[groupDays, lessonTime].filter(Boolean).join(' · ')}
              </span>
            )}
            {groupRoom && (
              <span title={t('groupCard.room', 'Xona')}>
                <i className="fa-solid fa-door-open" aria-hidden="true" /> {groupRoom}
                {groupRoomCapacity !== null && (
                  <span title={t('studentsAttendance.room_capacity', 'Xona sig‘imi')}>
                    {' · '}
                    {t('studentsAttendance.room_capacity_value', {
                      count: groupRoomCapacity,
                      defaultValue: '{{count}} o‘rin',
                    })}
                  </span>
                )}
              </span>
            )}
            {studentsData?.data && (
              <span title={t('groupCard.studentsTitle', 'O‘quvchilar')}>
                <i className="fa-solid fa-users" aria-hidden="true" /> {currentCount}{' '}
                {t('studentsAttendance.students_short')}
              </span>
            )}
            {lessonChip && (
              <span className={`sa-lesson-chip ${lessonChip.cls}`}>
                {t('studentsAttendance.today_lesson', 'Bugungi dars')}: {lessonChip.text}
                {lessonStatus === 'ongoing' && todayLessonTopic && todayLessonTopic !== '-' && (
                  <b> · {todayLessonTopic}</b>
                )}
              </span>
            )}
          </div>

          {journalFailed ? (
            <LoadErrorState
              onRetry={() => refetchGroupAttendance()}
              retrying={groupAttendanceFetching}
            />
          ) : !studentsLoaded ? (
            <div className="sa-empty">{t('studentsAttendance.loading', 'Yuklanmoqda…')}</div>
          ) : sortedStudents.length === 0 ? (
            <div className="sa-empty">{t('studentsAttendance.no_students', 'Guruhda o‘quvchi yo‘q')}</div>
          ) : (
            <>
              {/* Telefonda ham shu BITTA jadval (kartalar emas): FISH chapda qotadi, kunlar suriladi, bugun o'rtada. */}
              <div className="ag-wrap" ref={tableScrollRef} onMouseDown={onTableScrollMouseDown}>
                <table className="ag-table">
                  <thead>
                    <tr>
                      <th className="ag-name">FISH</th>
                      <th className="ag-status">{t('studentsAttendance.statusCol')}</th>
                      {lessonDatesInMonth.map((day) => (
                        <th
                          key={day}
                          className={`ag-day${day === todayDay ? ' is-today' : ''}`}
                          title={day === todayDay ? t('studentsAttendance.today') : undefined}
                        >
                          <span className="ag-day__wd">{getWeekday(day)}</span>
                          <span className="ag-day__num">{day}</span>
                        </th>
                      ))}
                      <th className="ag-balance">{t('studentsAttendance.oquvchi_balansi')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedStudents.map((student) => {
                      const fullName = getFullName(student);
                      return (
                        <tr key={student.id}>
                          {/* Oy ichida guruhdan chiqqan — ism xira (maktab davomatidagi kabi) (1.9, guruhdagi holat). */}
                          <td className={`ag-name${leftMap.has(student.id) ? ' ag-name--left' : ''}`}>
                            <div className="ag-student">
                              <GridAvatar name={fullName} />
                              <span className="ag-student__text">
                                {canShowStudent ? (
                                  <span
                                    className="ag-student__name sa-student-link"
                                    role="button"
                                    tabIndex={0}
                                    title={t('viewModal.view')}
                                    onClick={() => setViewStudentId(student.id)}
                                    onKeyDown={(e) => e.key === 'Enter' && setViewStudentId(student.id)}
                                  >
                                    {fullName}
                                  </span>
                                ) : (
                                  <span className="ag-student__name">{fullName}</span>
                                )}
                                {student.phone && <span className="ag-student__sub">{student.phone}</span>}
                                {/* Faqat ko'rilayotgan oy ichida qo'shilgan bo'lsa — nega oldingi kunlar yopiqligi. */}
                                {(joinedMap.get(student.id) ?? '') > monthStart && (
                                  <span className="ag-student__sub">
                                    {t('groupStatus.joinedOn', { date: formatDate(joinedMap.get(student.id)) })}
                                  </span>
                                )}
                              </span>
                            </div>
                          </td>
                          {/* Holat — FISH va davomat orasida alohida ustun (ilgari ism yonida edi). */}
                          <td className="ag-status">{statusBadge(student)}</td>
                          {lessonDatesInMonth.map((day) => {
                            const dateStr = dateOf(day);
                            const att = findAttendance(student.id, dateStr);
                            // Muzlatilgan kun: belgilash doirasi chiqmaydi (oldin qo'yilgan belgi bo'lsa — faqat
                            // ko'rinadi, o'zgartirib bo'lmaydi).
                            const frozen = isFrozenOn(freezeOf(student.id), dateStr, todayStr);
                            // Guruhdan chiqqan kun (`left_at` dan): bo'sh katak bosilmaydi (guruhda bo'lmagan kun
                            // ko'rinishi), belgi bo'lsa — faqat ko'rish uchun (1.9, guruhdagi holat).
                            const left = !frozen && isLeftOn(student.id, dateStr);
                            const leftTitle = left
                              ? t('groupStatus.cellLeftSince', { date: formatDate(leftMap.get(student.id)) })
                              : '';
                            // Guruhga hali qo'shilmagan kun.
                            const before = !left && isBeforeJoin(student.id, dateStr);
                            const outsideTitle = before
                              ? t('groupStatus.cellBeforeSince', { date: formatDate(joinedMap.get(student.id)) })
                              : leftTitle;
                            const locked = frozen || left || cellModeOf(dateStr, !!att) === null;
                            const cellClass = [day === todayDay ? 'is-today' : '', frozen ? 'is-frozen' : '']
                              .filter(Boolean)
                              .join(' ');
                            return (
                              <td key={day} className={cellClass || undefined}>
                                {(left || before) && !att ? (
                                  <span
                                    className="ag-outside"
                                    title={outsideTitle}
                                    aria-label={`${fullName} · ${formatDate(dateStr)} · ${outsideTitle}`}
                                  >
                                    –
                                  </span>
                                ) : frozen && !att ? (
                                  <span
                                    className="ag-frozen"
                                    title={t('studentFreeze.cell')}
                                    aria-label={`${fullName} · ${formatDate(dateStr)} · ${t('studentFreeze.cell')}`}
                                  >
                                    <i className="fa-solid fa-snowflake" aria-hidden="true" />
                                  </span>
                                ) : (
                                  <GridDot
                                    status={att?.status}
                                    grade={att?.score}
                                    locked={locked}
                                    label={`${fullName} · ${formatDate(dateStr)}`}
                                    title={
                                      frozen
                                        ? t('studentFreeze.cell')
                                        : left || before
                                          ? [cellTitle(att), outsideTitle].filter(Boolean).join(' · ')
                                          : cellTitle(att)
                                    }
                                    onClick={() => handleCellClick(student.id, day)}
                                  />
                                )}
                              </td>
                            );
                          })}
                          <td className="ag-balance">{balanceBlock(student)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

            </>
          )}
        </div>
      </div>

      {/* Darsni boshlash/tugatish paneli — `lessons.edit` (bugungi dars yozuvi bo'lmasa `lessons.create` ham)
          ruxsati kerak. Davomatni tahrirlash huquqi bor foydalanuvchidan dars boshqaruv tugmalari yashiriladi. */}
      {(canStartLesson || canEndLesson) && (
        <div className="lesson-control-fixed">
          {canStartLesson && startNeeded && (
            <button
              className="lesson-btn btn-start"
              onClick={() => setStartModalOpen(true)}
              disabled={startBusy}
            >
              {t('studentsAttendance.darsni_boshlash')}
              {lessonTime && <span>{lessonTime}</span>}
            </button>
          )}
          {!todayLesson && !todayIsLessonDay && (
            <button className="lesson-btn btn-disabled" disabled>
              {t('studentsAttendance.no_lesson_today')}
            </button>
          )}
          {canEndLesson && lessonStatus === 'ongoing' && (
            <button
              className="lesson-btn btn-end"
              onClick={() => setConfirmEndOpen(true)}
              disabled={endLessonMutation.isPending}
            >
              {t('studentsAttendance.darsni_tamomlash')}
              {lessonTime && <span>{lessonTime}</span>}
            </button>
          )}
          {lessonStatus === 'completed' && (
            <button className="lesson-btn btn-disabled" disabled>
              {t('studentsAttendance.lesson_completed')}
            </button>
          )}
        </div>
      )}

      <FormModal
        open={startModalOpen}
        size="sm"
        className="sa-start"
        title={t('studentsAttendance.start_lesson_title')}
        subtitle={[groupName, lessonTime].filter(Boolean).join(' · ') || undefined}
        busy={startBusy}
        onClose={() => setStartModalOpen(false)}
        onSubmit={handleConfirmStart}
        footer={
          <>
            <button
              type="button"
              className="fm-btn fm-btn--ghost"
              disabled={startBusy}
              onClick={() => setStartModalOpen(false)}
            >
              {t('studentsAttendance.cancel')}
            </button>
            <button
              type="submit"
              className="fm-btn fm-btn--primary"
              disabled={startBusy || !lessonsReady || (!todayLesson && !startTopic.trim())}
            >
              {startBusy ? t('studentsAttendance.starting') : t('studentsAttendance.start')}
            </button>
          </>
        }
      >
        <p className="fm-text">{t('studentsAttendance.start_lesson_desc')}</p>

        {todayLesson ? (
          todayLessonTopic &&
          todayLessonTopic !== '-' && (
            <div className="sa-start__topic">
              <span className="sa-start__topic-label">{t('studentsAttendance.lesson_topic_label')}</span>
              <span className="sa-start__topic-value">{todayLessonTopic}</span>
            </div>
          )
        ) : (
          <div className="fm-field">
            <label className="fm-label" htmlFor="sa-start-topic">
              {t('studentsAttendance.lesson_topic_label')}
              <span className="fm-req">*</span>
            </label>
            <input
              id="sa-start-topic"
              className="fm-input"
              value={startTopic}
              maxLength={TOPIC_MAX}
              disabled={startBusy}
              autoFocus
              autoComplete="off"
              placeholder={t('studentsAttendance.topic_placeholder')}
              onChange={(e) => setStartTopic(e.target.value)}
            />
          </div>
        )}
      </FormModal>

      <ConfirmModal
        open={confirmEndOpen}
        title={t('studentsAttendance.end_lesson_title')}
        message={t('studentsAttendance.end_confirm_desc')}
        confirmLabel={t('studentsAttendance.end_confirm_btn')}
        cancelLabel={t('studentsAttendance.cancel')}
        tone="danger"
        busy={endLessonMutation.isPending}
        onConfirm={() => todayLesson && endLessonMutation.mutate(todayLesson.id)}
        onCancel={() => setConfirmEndOpen(false)}
      />

      {viewMark && (
        <RecordViewModal
          title={t('viewModal.title.attendanceMark', 'Davomat belgisi')}
          onClose={() => setViewMark(null)}
          fields={[
            {
              label: 'FISH',
              value: getFullName(studentsData?.data?.find((s) => s.id === viewMark.studentId)),
            },
            { label: t('studentsAttendance.view.date', 'Sana'), value: formatDate(viewMark.date, '') },
            { label: t('studentsAttendance.davomat'), value: t(`studentsAttendance.${viewMark.attendance.status}`) },
            { label: t('studentsAttendance.baho'), value: viewMark.attendance.score ?? '' },
            { label: t('studentsAttendance.reason_label'), value: viewMark.attendance.comment_uz, wide: true },
          ]}
        />
      )}

      {viewStudentId !== null &&
        (() => {
          const student = studentsData?.data?.find((s) => s.id === viewStudentId);
          if (!student) return null;
          const marks = (attendanceData?.[student.id] ?? []).filter(
            (a) => String(a.date).slice(0, 7) === monthStart.slice(0, 7),
          );
          const countOf = (status: AttendanceStatus) => marks.filter((a) => a.status === status).length;
          const reasons = marks
            .filter((a) => a.comment_uz)
            .sort((a, b) => String(a.date).localeCompare(String(b.date)))
            .map((a) => `${formatDate(String(a.date).slice(0, 10))} — ${a.comment_uz}`);
          return (
            <RecordViewModal
              title={t('viewModal.title.student', 'O‘quvchi ma’lumotlari')}
              onClose={() => setViewStudentId(null)}
              fields={[
                { label: 'FISH', value: getFullName(student) },
                { label: t('studentsAttendance.id'), value: student.id },
                { label: t('registrationModal.fields.phone'), value: student.phone },
                { label: t('studentsAttendance.statusCol'), value: statusBadge(student) },
                {
                  label: t('studentsAttendance.balance'),
                  value: hasBalance(student) ? formatMoney(student.balance) : '',
                },
                {
                  label: t('studentsAttendance.oxirgi_tolov_sanasi'),
                  value: formatDate(student.last_payment_date, ''),
                },
                {
                  label: `${t('studentsAttendance.davomat')} · ${t(`studentsAttendance.months.${monthKeys[currentMonth]}`)} ${currentYear}`,
                  value: ATTENDANCE_STATUSES.map(
                    (status) => `${t(`studentsAttendance.${status}`)}: ${countOf(status)}`,
                  ).join(' · '),
                  wide: true,
                },
                {
                  label: t('studentsAttendance.reason_label'),
                  value: reasons.length ? (
                    <>
                      {reasons.map((line) => (
                        <div key={line}>{line}</div>
                      ))}
                    </>
                  ) : (
                    ''
                  ),
                  wide: true,
                },
              ]}
            />
          );
        })()}

      {selectedCell && (
        <MarkModal
          key={`${selectedCell.studentId}-${selectedCell.date}`}
          studentName={selectedStudentName}
          dateLabel={selectedDateLabel}
          initial={selectedCell.attendance}
          onSave={handleSaveAttendance}
          onCancel={() => setSelectedCell(null)}
          onDelete={handleDeleteAttendance}
          busy={markBusy}
          canDelete={canDeleteAttendance && !!selectedCell.attendance?.id}
        />
      )}
    </div>
  );
};

export default StudentsAttendance;
