import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API, type SilentForbiddenConfig } from '@/api/api';
import {
  checkJoinDates,
  fetchGroupStatus,
  groupStatusKey,
  joinedDateOf,
  membershipTone,
  type GroupStatusOverview,
} from '@/api/groupStatus';
import FormModal from '@/components/FormModal';
import JoinDates from '@/components/JoinDates';
import PhoneInput from '@/components/PhoneInput';
import SearchPicker from '@/components/SearchPicker';
import StudentGroupStatusModal from '@/components/StudentGroupStatus';
import GroupTransferModal from '@/components/GroupTransfer';
import { usePermission } from '@/hooks/usePermission';
import { getFieldError } from '@/utils/apiError';
import { formatDate, toTashkentDate } from '@/utils/date';
import { formatPersonName } from '@/utils/initials';
import { formatPhone, isEmptyPhone, isValidPhone, toApiPhone } from '@/utils/phone';
import { notifySuccess, notifyWarning } from '@/utils/notify';
import type { Group } from '@/types/group.types';
import { useGroupsData } from '../groups/useGroupsData';
import {
  groupErrorsOf,
  groupIdsOf,
  groupStatusChanged,
  invalidateAfterGroupStatus,
  sameIds,
  statusOf,
  studentStatusOf,
  updateStudentRecord,
  warningsOf,
  type RecordResponse,
  type Student,
  type StudentEditPayload,
  type StudentStatus,
} from './api';

/** Guruhi yo'q o'quvchiga qo'lda qo'yiladigan holatlar — muzlatish faqat guruh bo'yicha (1.9, guruhdagi holat). */
const NO_GROUP_STATUSES: StudentStatus[] = ['active', 'dropped', 'graduated'];

// Tekshiruv so'rovi — xato bo'lsa ham toast chiqmaydi (asosiy saqlash allaqachon o'tgan).
const QUIET: SilentForbiddenConfig = { skip403Toast: true, silentError: true };

interface Props {
  student: Student;
  onClose: () => void;
}

interface FormState {
  last_name: string;
  first_name: string;
  father_name: string;
  phone: string;
  status: StudentStatus | '';
}

/*
 * O'quvchini tahrirlash (xodim ilovasi): faqat F.I.Sh (familiya, ism, sharif), telefon, holat va guruhlar.
 * Saqlashda `PUT /student-records/{id}` ga faqat O'ZGARGAN maydonlar ketadi; guruh o'zgarsa —
 * `groups: [{ group_id, from_group_id? }]` (to'liq yangi ro'yxat). Backend qoidasi: faqat BITTA guruh almashsa —
 * o'tkazish (shartnoma ham moslanadi); bir vaqtda 2+ guruh o'zgarsa — oddiy chiqarish/qo'shish, o'tkazish faqat
 * «o'tkazish» rejimida aniq belgilanganda. Ko'chirish (sana bilan) — alohida oyna, `GroupTransferModal`. Saqlangandan keyin `data.groups` (hozirgi guruhlar) tekshiriladi, `warnings` ko'rsatiladi.
 *
 * Holat (1.9, guruhdagi holat): guruhdagi o'quvchining holati har guruh uchun alohida — formada umumiy holat faqat
 * ko'rinadi, o'zgartirish «Guruhdagi holat» oynasida; `status` yuborilmaydi (2+ guruhda backend 422 qaytaradi va
 * profilni saqlamaydi). Guruhi yo'q o'quvchi — Faol / Tashlab ketgan / Bitirgan (muzlatish yo'q), faqat o'zgarsa
 * yuboriladi. Muzlatish sanasi (`status_date`) endi bu formada yo'q.
 */
const StudentEditModal = ({ student, onClose }: Props) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canShowStudent = usePermission('students.show');

  const initialForm = useMemo<FormState>(
    () => ({
      last_name: student.last_name ?? '',
      first_name: student.first_name ?? '',
      father_name: student.father_name ?? '',
      phone: formatPhone(student.phone),
      status: studentStatusOf(student),
    }),
    [student],
  );
  // Bazadagi guruhlar; sana bilan ko'chirilgach shu ham yangilanadi.
  const [initialGroupIds, setInitialGroupIds] = useState<number[]>(() => (student.groups ?? []).map((g) => Number(g.id)));

  const [form, setForm] = useState<FormState>(initialForm);
  const [groupIds, setGroupIds] = useState<number[]>(initialGroupIds);
  // «Qaysi guruhdan» da tanlangan guruh — keyingi tanlangan guruh uning o'rniga qo'yiladi.
  const [replacingGroupId, setReplacingGroupId] = useState<number | null>(null);
  // Yangi guruh → o'quvchining ASL guruhi (zanjir BOSH13 → BOSH08 → BOSH10 bo'lsa ham manba BOSH13).
  const [transferFrom, setTransferFrom] = useState<Record<number, number>>({});
  // Guruhi bor o'quvchida tanlangan guruh nima qiladi: 'transfer' — eskisining O'RNIGA (standart), 'add' — yana bir
  // guruh. Ilgari tanlov doim qo'shardi va ⇄ bosilmasa o'quvchi ikkala guruhda qolardi.
  const [groupMode, setGroupMode] = useState<'transfer' | 'add'>('transfer');
  // KO'CHIRISH (sana bilan) oynasi: `null` — yopiq, `fromId` — yonidagi kalendar tugmasi bosilgan guruh. Formadan alohida, darhol yuboriladi.
  const [datedTransfer, setDatedTransfer] = useState<{ fromId: number | null } | null>(null);
  const [groupErrors, setGroupErrors] = useState<string[]>([]);
  /** Yangi qo'shilayotgan guruhlarning qo'shilgan sanasi (`group_id` → sana); tanlanmasa — bugun. */
  const [joinDates, setJoinDates] = useState<Record<number, string>>({});
  const [phoneError, setPhoneError] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  /* ── Holat (1.9, guruhdagi holat) ──
     Guruhdagi o'quvchi (formada yoki bazada guruhi bor) — umumiy holat faqat ko'rinadi; «Guruhdagi holat» oynasi shu
     oyna ustida ochiladi. Oynada holat o'zgarsa umumiy holat keshdan (`groupStatusKey`) yangilanadi. */
  const [statusError, setStatusError] = useState('');
  const [groupStatusOpen, setGroupStatusOpen] = useState(false);
  // Oyna shu tahrirlashda ochilganmi — shundan keyingina keshdagi umumiy holat ishlatiladi (eski kesh emas).
  const [groupStatusUsed, setGroupStatusUsed] = useState(false);
  const { data: groupStatus } = useQuery({
    queryKey: groupStatusKey(student.id),
    queryFn: () => fetchGroupStatus(student.id),
    // Faqat keshni kuzatadi — so'rovni «Guruhdagi holat» oynasining o'zi yuboradi.
    enabled: false,
  });
  const liveOverall = groupStatusUsed ? groupStatus?.student : null;
  const overallStatus = studentStatusOf({
    status: liveOverall?.status ?? student.status,
    is_active: liveOverall?.is_active ?? student.is_active,
  });
  // Guruhdagi o'quvchi: formada guruh tanlangan YOKI bazada guruhi bor (hammasini olib tashlash bilan birga holatni
  // yuborish — backend tartibi noma'lum, xavfli).
  const inGroups = groupIds.length > 0 || initialGroupIds.length > 0;

  /* ── Guruhlar ro'yxati: `groups.view` bo'lsa `/groups`, bo'lmasa `/options/groups` (useGroupsData) ── */
  const { groups: allGroups, isPending: groupsLoading } = useGroupsData({ staleTime: 60 * 1000 });

  const groupChoices = useMemo(() => {
    const shortName = (name?: string | null) => (name && name !== '-' ? formatPersonName(name, { mode: 'short' }) : '');
    const time = (from?: unknown, to?: unknown) =>
      typeof from === 'string' && typeof to === 'string' && from && to ? `${from.slice(0, 5)}–${to.slice(0, 5)}` : '';
    const days = (list?: unknown) =>
      Array.isArray(list)
        ? list.map((d) => t(`groups.days.${String(d).toLowerCase()}Short`, { defaultValue: String(d) })).join(', ')
        : '';
    return (allGroups as (Group & { branch_id?: number | null })[])
      .filter((g) => {
        const gBranch = g.branch_id ?? g.branch?.id;
        return !student.branch_id || gBranch == null || Number(gBranch) === Number(student.branch_id);
      })
      .map((g) => ({
        id: Number(g.id),
        name: String(g.name),
        label: [
          g.name,
          shortName(g.teacher?.full_name || [g.teacher?.last_name, g.teacher?.first_name].filter(Boolean).join(' ')),
          time(g.start_time, g.end_time),
          days(g.days),
        ]
          .filter(Boolean)
          .join(' · '),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [allGroups, student.branch_id, t]);

  const groupPickerOptions = useMemo(
    () => groupChoices.filter((g) => !groupIds.includes(g.id)).map((g) => ({ value: g.id, label: g.label })),
    [groupChoices, groupIds],
  );
  const groupNameOf = (id: number) =>
    student.groups?.find((g) => Number(g.id) === id)?.name ?? groupChoices.find((g) => g.id === id)?.name ?? `#${id}`;
  const groupTitleOf = (id: number) => groupChoices.find((g) => g.id === id)?.label;

  // O'tkazish rejimi — o'quvchining bazada guruhi bo'lsa. Bitta guruh bo'lsa manba o'sha; bir nechta bo'lsa —
  // foydalanuvchi qaysi guruhdan o'tkazishni tanlaydi («Qaysi guruhdan»).
  const canTransfer = initialGroupIds.length > 0 && groupIds.length > 0;
  const transferMode = canTransfer && groupMode === 'transfer';
  const transferSourceId = replacingGroupId ?? (transferMode && groupIds.length === 1 ? groupIds[0] : null);
  const needsTransferSource = transferMode && transferSourceId == null;

  // Ko'chirish (sana bilan) darhol yuboriladi — formada saqlanmagan guruh o'zgarishi bo'lsa aralashib ketmasin.
  const canDatedTransfer = initialGroupIds.length > 0 && sameIds(groupIds, initialGroupIds);
  /** Ko'chirish sanasining quyi chegarasi: qo'shilgan (muzlatishdan qaytgan bo'lsa — qaytgan) kun; noma'lum — `null`. */
  const joinedOf = (id: number) => joinedDateOf(student.groups?.find((g) => Number(g.id) === id));
  const transferSources = initialGroupIds.map((id) => ({
    id,
    name: groupNameOf(id),
    joinedAt: joinedOf(id),
  }));
  /** Ko'chirildi: formadagi guruh ham almashadi, boshqa saqlanmagan maydonlar (ism, telefon…) joyida qoladi. */
  const onDatedTransferred = (from: number, to: number) => {
    const swap = (ids: number[]) => ids.map((id) => (id === from ? to : id));
    setGroupIds(swap);
    setInitialGroupIds(swap);
    setGroupErrors([]);
    setDatedTransfer(null);
  };

  const changeGroupMode = (mode: 'transfer' | 'add') => {
    setGroupMode(mode);
    setReplacingGroupId(null);
  };

  const pickGroup = (id: number) => {
    if (!id || needsTransferSource) return;
    setGroupErrors([]);
    if (transferSourceId != null) {
      const old = transferSourceId;
      setGroupIds((prev) => prev.map((g) => (g === old ? id : g)));
      setTransferFrom((prev) => {
        const origin = prev[old] ?? (initialGroupIds.includes(old) ? old : undefined);
        const next = Object.fromEntries(
          Object.entries(prev).filter(([to, from]) => Number(to) !== old && from !== origin),
        ) as Record<number, number>;
        if (origin != null) next[id] = origin;
        return next;
      });
    } else {
      setGroupIds((prev) => [...prev, id]);
    }
    setReplacingGroupId(null);
  };
  const removeGroup = (id: number) => {
    setGroupErrors([]);
    setGroupIds((prev) => prev.filter((g) => g !== id));
    setTransferFrom((prev) => Object.fromEntries(Object.entries(prev).filter(([to]) => Number(to) !== id)));
    if (replacingGroupId === id) setReplacingGroupId(null);
  };

  // Aniq belgilangan o'tkazishlar (manba «qaytarish» bilan qaytarilsa — o'tkazish emas).
  const explicitTransfers = groupIds.flatMap((to) => {
    const from = transferFrom[to];
    return from != null && initialGroupIds.includes(from) && !groupIds.includes(from) && !initialGroupIds.includes(to)
      ? [{ from, to }]
      : [];
  });
  const looseRemoved = initialGroupIds.filter(
    (id) => !groupIds.includes(id) && !explicitTransfers.some((tr) => tr.from === id),
  );
  const looseAdded = groupIds.filter(
    (id) => !initialGroupIds.includes(id) && !explicitTransfers.some((tr) => tr.to === id),
  );
  // Faqat bitta guruh almashsa — bu o'tkazish (backend qoidasi); 2+ bo'lsa — oddiy chiqarish va qo'shish.
  const groupTransfers =
    explicitTransfers.length === 0 && looseRemoved.length === 1 && looseAdded.length === 1
      ? [{ from: looseRemoved[0], to: looseAdded[0] }]
      : explicitTransfers;
  const removedGroupIds = looseRemoved.filter((id) => !groupTransfers.some((tr) => tr.from === id));
  const transferredFromIds = groupTransfers.map((tr) => tr.from);
  const addedGroupIds = looseAdded.filter((id) => !groupTransfers.some((tr) => tr.to === id));

  /** «Qaytarish»: o'tkazilgan guruh yangisining O'RNIGA qaytadi (ikkalasi qolmaydi), chiqarilgani — ro'yxatga. */
  const restoreGroup = (id: number) => {
    setGroupErrors([]);
    setReplacingGroupId(null);
    const to = groupTransfers.find((tr) => tr.from === id)?.to;
    if (to == null) {
      setGroupIds((prev) => [...prev, id]);
      return;
    }
    setGroupIds((prev) => prev.map((g) => (g === to ? id : g)));
    setTransferFrom((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => Number(key) !== to)));
  };

  /* ── Saqlash ── */
  /** Qo'shilayotgan guruhning sanasi: bugun bo'lsa yuborilmaydi (backend o'zi bugunni qo'yadi). */
  const joinDatePart = (id: number) => {
    const date = joinDates[id];
    return addedGroupIds.includes(id) && date && date !== toTashkentDate(new Date()) ? { joined_at: date } : {};
  };
  const buildPayload = (): StudentEditPayload => {
    const payload: StudentEditPayload = {};
    (['last_name', 'first_name', 'father_name'] as const).forEach((key) => {
      if (form[key].trim() !== initialForm[key].trim()) payload[key] = form[key].trim();
    });
    if (toApiPhone(form.phone) !== toApiPhone(initialForm.phone)) payload.phone = toApiPhone(form.phone);
    // Umumiy holat — faqat guruhi yo'q o'quvchiga va faqat o'zgargan bo'lsa (1.9, guruhdagi holat).
    if (!inGroups && form.status && form.status !== initialForm.status) payload.status = form.status;
    if (!sameIds(groupIds, initialGroupIds)) {
      payload.groups = groupIds.map((id) => {
        const tr = groupTransfers.find((x) => x.to === id);
        return tr ? { group_id: id, from_group_id: tr.from } : { group_id: id, ...joinDatePart(id) };
      });
    }
    return payload;
  };

  const saveMutation = useMutation({
    mutationFn: async (payload: StudentEditPayload) => {
      const res = await updateStudentRecord(student.id, payload);
      // Holat: javobdagi holat boshqacha bo'lsa — backend qabul qilmagan (javobda holat bo'lmasa tekshirilmaydi).
      const returnedStatus = statusOf(res);
      const statusRejected = !!payload.status && !!returnedStatus && returnedStatus !== payload.status;
      // Guruhlar: javobdagi `data.groups` (hozirgi guruhlar) yuborilgan ro'yxat bilan solishtiriladi; bo'lmasa —
      // `GET /student-records/{id}` (ruxsat bo'lsa). `groups.joined` bo'yicha emas — o'tkazishda u bo'sh keladi.
      // Tekshiruv uchun `GET /student-records/{id}` — kerak bo'lsa, bir marta.
      let fetched: Promise<RecordResponse> | null = null;
      const fetchRecord = () =>
        (fetched ??= canShowStudent
          ? API.get(`/student-records/${student.id}`, QUIET).then((r) => r.data as RecordResponse, () => undefined)
          : Promise.resolve(undefined));
      let groupsRejected = false;
      // O'tkazishda eski guruhdan chiqmay qolganlari (server ikkala guruhda qoldirgan bo'lsa).
      let notLeftIds: number[] = [];
      if (payload.groups) {
        let saved = groupIdsOf(res);
        if (saved == null) saved = groupIdsOf(await fetchRecord());
        groupsRejected = saved != null && !sameIds(saved, payload.groups.map((g) => g.group_id));
        notLeftIds = payload.groups.flatMap((g) =>
          g.from_group_id != null && saved?.includes(g.from_group_id) ? [g.from_group_id] : [],
        );
      }
      // `warnings` + holat o'zgargan bo'lsa `status_change.warnings` (1.9, guruhdagi holat).
      const joinCheck = await checkJoinDates(student.id, groupsRejected ? [] : (payload.groups ?? []));
      return { statusRejected, groupsRejected, notLeftIds, joinCheck, warnings: warningsOf(res) };
    },
    onSuccess: ({ statusRejected, groupsRejected, notLeftIds, joinCheck, warnings }, payload) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      if (payload.groups) queryClient.invalidateQueries({ queryKey: ['groups'] });
      if (notLeftIds.length) {
        notifyWarning(t('students.groupField.notLeft', { name: notLeftIds.map(groupNameOf).join(', ') }));
      } else if (groupsRejected) notifyWarning(t('students.groupField.notSaved'));
      if (statusRejected) notifyWarning(t('students.statusNotApplied'));
      // Sanasiz o'tkazish — «O'tdi: BOSH13 → BOSH16» (sana bilan ko'chirish — `GroupTransferModal`, «Ko'chirildi»).
      const moved = (payload.groups ?? []).flatMap((g) =>
        g.from_group_id != null ? [`${groupNameOf(g.from_group_id)} → ${groupNameOf(g.group_id)}`] : [],
      );
      if (!groupsRejected && !statusRejected) {
        notifySuccess(
          moved.length
            ? t('students.groupField.moved', { list: moved.join(', ') })
            : t('students.savedChanges'),
        );
      }
      joinCheck.wrong.forEach((w) =>
        notifyWarning(
          t('students.groupField.joinDateNotSaved', { name: groupNameOf(w.group_id), date: formatDate(w.savedDate) }),
        ),
      );
      if (joinCheck.unknown) notifyWarning(t('students.groupField.joinDateUnknown'));
      warnings.forEach((w) => notifyWarning(w, t('students.warningTitle')));
      onClose();
    },
    // Guruh xatolari (422) — «Guruh» maydoni ostida, guruh nomi bilan; holat xatosi (`errors.status`) — «Holat»
    // ostida (1.9, guruhdagi holat). Umumiy toast api.ts da chiqadi.
    onError: (error, payload) => {
      setStatusError(getFieldError(error, 'status') ?? '');
      const sentIds = payload.groups?.map((g) => g.group_id) ?? [];
      setGroupErrors(
        groupErrorsOf(error).map(({ index, message }) =>
          index != null && sentIds[index] != null ? `${groupNameOf(sentIds[index])}: ${message}` : message,
        ),
      );
    },
  });

  const submit = () => {
    setSubmitted(true);
    if (!form.last_name.trim() || !form.first_name.trim()) return;
    // Telefon faqat o'zgartirilgan bo'lsa tekshiriladi — bazadagi eski noto'g'ri raqam boshqa maydonni saqlashga
    // to'sqinlik qilmasin. Bo'sh qoldirish mumkin emas (o'zgargan bo'lsa).
    const phoneChanged = toApiPhone(form.phone) !== toApiPhone(initialForm.phone);
    if (phoneChanged && (isEmptyPhone(form.phone) || !isValidPhone(form.phone))) {
      setPhoneError(true);
      return;
    }
    setStatusError('');
    const payload = buildPayload();
    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }
    saveMutation.mutate(payload);
  };

  const busy = saveMutation.isPending;
  const nameMissing = (key: 'last_name' | 'first_name') => submitted && !form[key].trim();

  /**
   * «Guruhdagi holat» oynasi yopildi (1.9, guruhdagi holat): holat o'zgargan bo'lsa — keshlar yangilanadi; hozirgi
   * guruhlar to'plami o'zgargan bo'lsa (tashlab ketdi / bitirdi / qayta tiklash) formadagi guruhlar eskirgan — bu
   * oyna ham yopiladi (eskirgan ro'yxat bilan saqlab, chiqqan guruhga qayta qo'shib yubormaslik uchun).
   */
  const closeGroupStatus = () => {
    setGroupStatusOpen(false);
    if (!groupStatusChanged(queryClient, student)) return;
    invalidateAfterGroupStatus(queryClient);
    const current = queryClient
      .getQueryData<GroupStatusOverview>(groupStatusKey(student.id))
      ?.memberships.filter((m) => m.is_current)
      .map((m) => m.group_id);
    if (current && !sameIds(current, initialGroupIds)) onClose();
  };

  return (
    <>
      <FormModal
        open
        title={t('students.editTitle')}
        subtitle={student.full_name || [student.last_name, student.first_name].filter(Boolean).join(' ')}
        size="lg"
        busy={busy}
        // Ustidagi «Guruhdagi holat» yoki «Ko'chirish» oynasi ochiq bo'lsa, Escape faqat o'shani yopadi.
        onClose={groupStatusOpen || datedTransfer ? () => undefined : onClose}
        onSubmit={submit}
        footer={
          <>
            <button className="fm-btn fm-btn--ghost" type="button" onClick={onClose} disabled={busy}>
              {t('students.cancel')}
            </button>
            <button className="fm-btn fm-btn--primary" type="submit" disabled={busy}>
              {busy ? t('students.saving') : t('students.save')}
            </button>
          </>
        }
      >
        <p className="stu-edit-note">{t('students.staffEditNote')}</p>

        <div className="stu-grid">
          <label className="fm-field">
            <span className="fm-label">
              {t('students.lastName')} <span className="fm-req">*</span>
            </span>
            <input
              className={`fm-input${nameMissing('last_name') ? ' is-invalid' : ''}`}
              value={form.last_name}
              maxLength={100}
              required
              onChange={(e) => setForm({ ...form, last_name: e.target.value })}
            />
          </label>
          <label className="fm-field">
            <span className="fm-label">
              {t('students.firstName')} <span className="fm-req">*</span>
            </span>
            <input
              className={`fm-input${nameMissing('first_name') ? ' is-invalid' : ''}`}
              value={form.first_name}
              maxLength={100}
              required
              onChange={(e) => setForm({ ...form, first_name: e.target.value })}
            />
          </label>
          <label className="fm-field">
            <span className="fm-label">{t('students.fatherName')}</span>
            <input
              className="fm-input"
              value={form.father_name}
              maxLength={100}
              onChange={(e) => setForm({ ...form, father_name: e.target.value })}
            />
          </label>
          <label className="fm-field">
            <span className="fm-label">{t('students.phone')}</span>
            <PhoneInput
              className={`fm-input${phoneError ? ' is-invalid' : ''}`}
              value={form.phone}
              onChange={(phone) => {
                setPhoneError(false);
                setForm({ ...form, phone });
              }}
            />
            {phoneError && <span className="fm-error">{t('students.phoneError')}</span>}
          </label>
          {inGroups ? (
            // Guruhdagi o'quvchi — umumiy holat faqat ko'rinadi; o'zgartirish «Guruhdagi holat» oynasida
            // (1.9, guruhdagi holat).
            <div className="fm-field">
              <span className="fm-label">{t('students.status')}</span>
              <span className="sgs-row__main">
                {overallStatus ? (
                  <span className={`sgs-badge sgs-badge--${membershipTone(overallStatus)}`}>
                    {t(`students.statuses.${overallStatus}`)}
                  </span>
                ) : (
                  <span className="stu-muted">{student.status || '—'}</span>
                )}
                <button
                  type="button"
                  className="sgs-act"
                  disabled={busy}
                  onClick={() => {
                    setGroupStatusUsed(true);
                    setGroupStatusOpen(true);
                  }}
                >
                  <i className="fa-solid fa-layer-group" aria-hidden="true" /> {t('groupStatus.openButton')}
                </button>
              </span>
              {statusError && <span className="fm-error">{statusError}</span>}
              <span className="fm-hint">{t('groupStatus.editHint')}</span>
            </div>
          ) : (
            // Guruhi yo'q o'quvchi: Faol / Tashlab ketgan / Bitirgan — muzlatish faqat guruh bo'yicha
            // (1.9, guruhdagi holat).
            <label className="fm-field">
              <span className="fm-label">{t('students.status')}</span>
              <select
                className={`fm-select${statusError ? ' is-invalid' : ''}`}
                value={form.status}
                aria-invalid={!!statusError}
                onChange={(e) => {
                  setStatusError('');
                  setForm({ ...form, status: e.target.value as StudentStatus | '' });
                }}
              >
                <option value="" disabled={!!initialForm.status}>
                  {t('students.selectStatus')}
                </option>
                {/* Eski yozuvdagi «Muzlatilgan» — ko'rinadi, lekin qayta tanlanmaydi. */}
                {initialForm.status === 'frozen' && (
                  <option value="frozen" disabled>
                    {t('students.statuses.frozen')}
                  </option>
                )}
                {NO_GROUP_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {t(`students.statuses.${st}`)}
                  </option>
                ))}
              </select>
              {statusError ? (
                <span className="fm-error">{statusError}</span>
              ) : (
                <span className="fm-hint">{t('groupStatus.noGroupHint')}</span>
              )}
            </label>
          )}
        </div>

        <div className="fm-field stu-groups">
          <span className="fm-label">{t('students.groupField.label')}</span>
          {groupIds.length > 0 || removedGroupIds.length > 0 || transferredFromIds.length > 0 ? (
            <div className="stu-chips">
              {groupIds.map((id) => (
                <span
                  key={id}
                  className={[
                    'stu-chip',
                    !initialGroupIds.includes(id) ? 'stu-chip--new' : '',
                    replacingGroupId === id ? 'stu-chip--replacing' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  title={groupTitleOf(id)}
                >
                  {groupNameOf(id)}
                  {initialGroupIds.includes(id) && (
                    <button
                      type="button"
                      className="stu-chip__btn"
                      title={t(canDatedTransfer ? 'students.groupField.replace' : 'students.groupField.saveFirst')}
                      aria-label={`${t('students.groupField.replace')}: ${groupNameOf(id)}`}
                      disabled={busy || !canDatedTransfer}
                      onClick={() => setDatedTransfer({ fromId: id })}
                    >
                      <i className="fa-solid fa-calendar-day" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="stu-chip__btn"
                    title={t('students.groupField.remove')}
                    aria-label={`${t('students.groupField.remove')}: ${groupNameOf(id)}`}
                    disabled={busy}
                    onClick={() => removeGroup(id)}
                  >
                    <i className="fa-solid fa-xmark" />
                  </button>
                </span>
              ))}
              {[...transferredFromIds, ...removedGroupIds].map((id) => (
                <span
                  key={`removed-${id}`}
                  className="stu-chip stu-chip--removed"
                  title={t(
                    transferredFromIds.includes(id) ? 'students.groupField.willTransfer' : 'students.groupField.willRemove',
                  )}
                >
                  <s>{groupNameOf(id)}</s>
                  <button
                    type="button"
                    className="stu-chip__btn"
                    title={t('students.groupField.undo')}
                    aria-label={`${t('students.groupField.undo')}: ${groupNameOf(id)}`}
                    disabled={busy}
                    onClick={() => restoreGroup(id)}
                  >
                    <i className="fa-solid fa-rotate-left" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <span className="stu-muted">{t('students.groupField.none')}</span>
          )}

          {canTransfer && (
            <div className="stu-modes" role="radiogroup" aria-label={t('students.groupField.label')}>
              {(['transfer', 'add'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={groupMode === mode}
                  className={`stu-mode${groupMode === mode ? ' stu-mode--on' : ''}`}
                  disabled={busy}
                  onClick={() => changeGroupMode(mode)}
                >
                  <i className={`fa-solid ${mode === 'transfer' ? 'fa-right-left' : 'fa-plus'}`} aria-hidden="true" />{' '}
                  {t(`students.groupField.mode.${mode}`)}
                </button>
              ))}
              <button
                type="button"
                className="stu-mode"
                title={canDatedTransfer ? undefined : t('students.groupField.saveFirst')}
                disabled={busy || !canDatedTransfer}
                onClick={() => setDatedTransfer({ fromId: null })}
              >
                <i className="fa-solid fa-calendar-day" aria-hidden="true" /> {t('students.groupField.replace')}
              </button>
            </div>
          )}
          {transferMode && groupIds.length > 1 && (
            <select
              className="fm-select"
              value={replacingGroupId ?? ''}
              aria-label={t('students.groupField.fromPlaceholder')}
              disabled={busy}
              onChange={(e) => setReplacingGroupId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">{t('students.groupField.fromPlaceholder')}</option>
              {groupIds.map((id) => (
                <option key={id} value={id}>
                  {groupNameOf(id)}
                </option>
              ))}
            </select>
          )}
          <SearchPicker
            options={groupPickerOptions}
            onPick={pickGroup}
            highlight={transferSourceId != null}
            disabled={busy || groupsLoading || needsTransferSource || !groupPickerOptions.length}
            placeholder={
              groupsLoading
                ? t('students.groupField.loading')
                : !groupPickerOptions.length
                  ? t('students.groupField.noGroups')
                  : needsTransferSource
                    ? t('students.groupField.chooseSourceFirst')
                    : transferSourceId != null
                      ? t('students.groupField.replacePlaceholder', { name: groupNameOf(transferSourceId) })
                      : t('students.groupField.placeholder')
            }
          />

          <JoinDates
            groups={addedGroupIds.map((id) => ({ id, name: groupNameOf(id) }))}
            value={joinDates}
            disabled={busy}
            onChange={(id, date) => setJoinDates((prev) => ({ ...prev, [id]: date }))}
          />

          {(groupTransfers.length > 0 || addedGroupIds.length > 0 || removedGroupIds.length > 0) && (
            <div className="stu-summary">
              {groupTransfers.length > 0 && (
                <span className="stu-summary--move">
                  {t('students.groupField.willTransfer')}:{' '}
                  {groupTransfers.map((tr) => `${groupNameOf(tr.from)} → ${groupNameOf(tr.to)}`).join(', ')}
                </span>
              )}
              {addedGroupIds.length > 0 && (
                <span className="stu-summary--add">
                  {t('students.groupField.willAdd')}: {addedGroupIds.map(groupNameOf).join(', ')}
                </span>
              )}
              {removedGroupIds.length > 0 && (
                <span className="stu-summary--remove">
                  {t('students.groupField.willRemove')}: {removedGroupIds.map(groupNameOf).join(', ')}
                </span>
              )}
            </div>
          )}

          {groupErrors.length > 0 && (
            <ul className="stu-errors" role="alert">
              {groupErrors.map((msg, i) => (
                <li key={i}>{msg}</li>
              ))}
            </ul>
          )}
          <span className="fm-hint">{t('students.groupField.hint')}</span>
        </div>
      </FormModal>

      {/* Forma ichida emas (portal bo'lsa ham React hodisalari — submit — tashqi formaga o'tib ketmasin). */}
      {groupStatusOpen && (
        <StudentGroupStatusModal
          studentId={student.id}
          studentName={student.full_name || [student.last_name, student.first_name].filter(Boolean).join(' ')}
          onClose={closeGroupStatus}
        />
      )}
      {datedTransfer && (
        <GroupTransferModal
          studentId={student.id}
          studentName={student.full_name || [student.last_name, student.first_name].filter(Boolean).join(' ')}
          sources={transferSources}
          initialSourceId={datedTransfer.fromId}
          options={groupPickerOptions}
          onClose={() => setDatedTransfer(null)}
          onTransferred={onDatedTransferred}
        />
      )}
    </>
  );
};

export default StudentEditModal;
