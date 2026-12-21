import { API } from '@/api/api';
import { fetchAllPages } from '@/api/fetchAllPages';

/*
 * O'QUVCHINING GURUHDAGI HOLATI (backend 2026-12-15 dan). Ikkala ilovada BIR XIL fayl.
 *
 * Holat endi o'quvchining o'zida emas, HAR BIR GURUH uchun alohida: bir guruhda «Muzlatilgan», boshqasida «Faol»
 * bo'lishi mumkin. Muzlatilgan guruhda davomat belgilanmaydi (pul yechilmaydi); «Tashlab ketgan» — shu guruh
 * shartnomasi bekor qilinadi, «Bitirgan» — yakunlanadi (backend o'zi). O'quvchining umumiy holati (`students.status`)
 * qo'lda o'zgartirilmaydi — backend guruhlardagi holatdan hisoblaydi.
 *
 *  - GET  /students/{id}/group-status — guruhlar (hozirgi va avvalgi) + holat tarixi (`students.show` yoki `.edit`)
 *  - POST /students/{id}/group-status — { group_id, status, date?, reason? } (`students.edit`)
 *  - POST /students/{id}/transfer-group — KO'CHIRISH, sana bilan: { from_group_id, to_group_id, transfer_date, reason? }
 *  - jurnal va ro'yxatlarda: `status`/`membership_status` + `status_date` (+ `left_at`).
 */

/** Barcha holatlar: oxirgi ikkitasini faqat tizim qo'yadi (ko'chirish, guruhlar ro'yxatidan olib tashlash). */
export const MEMBERSHIP_STATUSES = ['active', 'frozen', 'dropped', 'graduated', 'transferred', 'left'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];
/** Qo'lda qo'yiladigan holatlar. */
export const SETTABLE_STATUSES = ['active', 'frozen', 'dropped', 'graduated'] as const;
export type SettableStatus = (typeof SETTABLE_STATUSES)[number];

export interface GroupMembership {
  id: number;
  group_id: number;
  group_name: string;
  joined_at: string | null;
  left_at: string | null;
  status: MembershipStatus | '';
  status_label: string | null;
  /** Holat qaysi sanadan (`YYYY-MM-DD`). */
  status_date: string | null;
  status_reason: string | null;
  /** Hozir guruhdami (faol yoki muzlatilgan). */
  is_current: boolean;
}

export interface GroupStatusLog {
  id: number;
  group_id: number | null;
  group_name: string;
  /** `null` — guruhga qo'shilgan. */
  from_status: string | null;
  to_status: string | null;
  from_label: string | null;
  to_label: string | null;
  effective_date: string | null;
  reason: string | null;
  changed_by: string | null;
  created_at: string | null;
}

export interface StudentOverallStatus {
  id: number | null;
  status: string | null;
  is_active: boolean | null;
}

export interface GroupStatusOverview {
  student: StudentOverallStatus | null;
  memberships: GroupMembership[];
  /** Eng so'nggisi birinchi. */
  history: GroupStatusLog[];
}

export interface ContractStatusChange {
  contract_id: number | null;
  contract_number: string | null;
  from: string | null;
  to: string | null;
}

export interface GroupStatusChangeResult {
  message: string | null;
  membership: GroupMembership | null;
  contracts: ContractStatusChange[];
  log: GroupStatusLog | null;
  student: StudentOverallStatus | null;
  warnings: string[];
}

export interface GroupStatusPayload {
  group_id: number;
  status: SettableStatus;
  /** `YYYY-MM-DD`; berilmasa — bugun. Kelajak sana — 422. */
  date?: string;
  /** ≤1000 belgi, tarixda ko'rinadi. */
  reason?: string;
}

/** Kesh kaliti `['students', …]` ostida — o'quvchilar ro'yxati yangilansa, shu ham yangilanadi. */
export const groupStatusKey = (studentId: number) => ['students', 'group-status', studentId] as const;

// ── Javobni o'qish (maydon kelmasa yiqilmaydi) ───────────────────────────────

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null);
const num = (v: unknown): number | null => {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : null;
};
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

/** Holat qiymatini me'yorlaydi (`'Frozen'` → `'frozen'`); noma'lum bo'lsa `''`. */
export const normalizeMembershipStatus = (value: unknown): MembershipStatus | '' => {
  const s = String(value ?? '').trim().toLowerCase();
  return (MEMBERSHIP_STATUSES as readonly string[]).includes(s) ? (s as MembershipStatus) : '';
};

const parseMembership = (raw: unknown): GroupMembership | null => {
  const m = obj(raw);
  const groupId = num(m.group_id ?? obj(m.group).id);
  if (groupId === null) return null;
  const status = normalizeMembershipStatus(m.status ?? m.membership_status);
  const leftAt = day(m.left_at);
  return {
    id: num(m.id) ?? groupId,
    group_id: groupId,
    group_name: str(m.group_name ?? obj(m.group).name) ?? `#${groupId}`,
    joined_at: day(m.joined_at),
    left_at: leftAt,
    status,
    status_label: str(m.status_label),
    status_date: day(m.status_date),
    status_reason: str(m.status_reason),
    is_current:
      typeof m.is_current === 'boolean' ? m.is_current : !leftAt && (status === 'active' || status === 'frozen'),
  };
};

const parseLog = (raw: unknown): GroupStatusLog | null => {
  const l = obj(raw);
  const id = num(l.id);
  if (id === null) return null;
  const group = obj(l.group);
  const changedBy = obj(l.changed_by);
  return {
    id,
    group_id: num(l.group_id ?? group.id),
    group_name: str(group.name ?? l.group_name) ?? (num(l.group_id) !== null ? `#${num(l.group_id)}` : '—'),
    from_status: str(l.from_status),
    to_status: str(l.to_status),
    from_label: str(l.from_label),
    to_label: str(l.to_label),
    effective_date: day(l.effective_date),
    reason: str(l.reason),
    changed_by: str(changedBy.full_name ?? changedBy.name),
    created_at: str(l.created_at),
  };
};

const parseStudent = (raw: unknown): StudentOverallStatus | null => {
  const s = obj(raw);
  if (!Object.keys(s).length) return null;
  return {
    id: num(s.id),
    status: str(s.status),
    is_active: typeof s.is_active === 'boolean' ? s.is_active : s.is_active == null ? null : !!Number(s.is_active),
  };
};

const listOf = <T>(value: unknown, parse: (raw: unknown) => T | null): T[] =>
  (Array.isArray(value) ? value : []).map(parse).filter((x): x is T => x !== null);

/** `warnings` — satr yoki `{ message }`. */
const warningsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [])
    .map((w) => (typeof w === 'string' ? w : str(obj(w).message) ?? ''))
    .map((w) => w.trim())
    .filter(Boolean);

export function parseGroupStatusOverview(body: unknown): GroupStatusOverview {
  const root = obj(body);
  const data = root.memberships || root.history ? root : obj(root.data);
  return {
    student: parseStudent(data.student),
    memberships: listOf(data.memberships, parseMembership),
    history: listOf(data.history, parseLog),
  };
}

export function parseGroupStatusChange(body: unknown): GroupStatusChangeResult {
  const r = obj(body);
  return {
    message: str(r.message),
    membership: parseMembership(r.membership),
    contracts: (Array.isArray(r.contracts) ? r.contracts : []).map((c) => {
      const o = obj(c);
      return { contract_id: num(o.contract_id), contract_number: str(o.contract_number), from: str(o.from), to: str(o.to) };
    }),
    log: parseLog(r.log),
    student: parseStudent(r.student),
    warnings: warningsOf(r.warnings),
  };
}

// ── So'rovlar ────────────────────────────────────────────────────────────────

/** 403 da umumiy «ruxsat yo'q» xabari chiqmaydi — oyna o'zi tushuntiradi. */
const QUIET = { skip403Toast: true, silentError: true } as object;

export const fetchGroupStatus = (studentId: number): Promise<GroupStatusOverview> =>
  API.get(`/students/${studentId}/group-status`, QUIET).then((r) => parseGroupStatusOverview(r.data));

/** Xatolarni (422 — maydon ostida) oyna o'zi ko'rsatadi. */
export const changeGroupStatus = (studentId: number, payload: GroupStatusPayload): Promise<GroupStatusChangeResult> =>
  API.post(`/students/${studentId}/group-status`, payload, QUIET).then((r) => parseGroupStatusChange(r.data));

// ── Ko'chirish (sana bilan) ──────────────────────────────────────────────────

export interface GroupTransferPayload {
  from_group_id: number;
  to_group_id: number;
  /** `YYYY-MM-DD` — shu kundan yangi guruhda; eski davomat eski guruhda qoladi. */
  transfer_date: string;
  reason?: string;
}

/** Ko'chirishdan keyingi tekshiruv: `null` — hammasi so'ralgandek, `unknown` — a'zoliklarni o'qib bo'lmadi. */
export interface GroupTransferCheck {
  problem: 'notJoined' | 'notLeft' | 'date' | 'unknown' | null;
  /** Serverda saqlangan sana (`problem === 'date'`). */
  savedDate: string | null;
}

/**
 * `POST /students/{id}/transfer-group`. Backend noma'lum maydonni indamay tashlab yuborishi mumkin, shuning uchun
 * ko'chirilgach a'zoliklar qayta o'qiladi: yangi guruhda, eskisida emas va aynan shu sanadan ekani tekshiriladi.
 */
export async function transferGroup(
  studentId: number,
  payload: GroupTransferPayload,
): Promise<{ warnings: string[]; check: GroupTransferCheck }> {
  const { data } = await API.post(`/students/${studentId}/transfer-group`, payload, QUIET);
  const warnings = warningsOf(obj(data).warnings);
  const check = await fetchGroupStatus(studentId).then(
    ({ memberships }): GroupTransferCheck => {
      if (!memberships.length) return { problem: 'unknown', savedDate: null };
      const current = memberships.filter((m) => m.is_current);
      const joined = current.find((m) => m.group_id === payload.to_group_id);
      if (!joined) return { problem: 'notJoined', savedDate: null };
      if (current.some((m) => m.group_id === payload.from_group_id)) return { problem: 'notLeft', savedDate: null };
      if (!joined.joined_at) return { problem: 'unknown', savedDate: null };
      return { problem: joined.joined_at === payload.transfer_date ? null : 'date', savedDate: joined.joined_at };
    },
    (): GroupTransferCheck => ({ problem: 'unknown', savedDate: null }),
  );
  return { warnings, check };
}

/**
 * Oddiy O'TKAZISH (tahrirlash formasida guruh almashtirilgan) — backend uni ham `transferred` deb yozadi, lekin
 * sababiga doim «O'quvchi ma'lumotlarini tahrirlash» qo'yadi. Shu belgi bo'yicha «Ko'chirilgan» emas, «O'tdi»
 * deb ko'rsatiladi. Backend bu matnni o'zgartirsa — yozuv yana «Ko'chirilgan» bo'lib qoladi (xato bo'lmaydi).
 */
export const isPlainMove = (status: unknown, reason: string | null | undefined): boolean =>
  normalizeMembershipStatus(status) === 'transferred' &&
  (reason ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'oquvchimalumotlarinitahrirlash';

// ── Ro'yxat va jurnallar uchun yordamchilar ──────────────────────────────────

/**
 * Ro'yxatdagi guruh yozuvidan (`groups[].pivot` yoki jurnal qatori) holat va sanasi:
 * `pivot.membership_status` / `membership_status` / `status` + `status_date`.
 */
export function membershipOf(record: unknown): { status: MembershipStatus | ''; date: string | null } {
  const r = obj(record);
  const pivot = obj(r.pivot);
  const status = normalizeMembershipStatus(pivot.membership_status ?? r.membership_status ?? pivot.status);
  return { status, date: day(pivot.status_date ?? r.status_date) };
}

/** Guruhdan chiqqan sana (jurnal qatori, `left_at`) — shu kundan boshlab davomat belgilanmaydi. */
export const leftDateOf = (record: unknown): string | null => day(obj(record).left_at);

/** Formada tanlangan qo'shilgan sanalarni tekshirish: serverda BOSHQA sana bilan saqlanganlari. */
export interface JoinDateCheck {
  wrong: { group_id: number; savedDate: string | null }[];
  /** A'zoliklarni o'qib bo'lmadi (ruxsat yo'q / javob kelmadi). */
  unknown: boolean;
}

/**
 * Guruhga qo'shishda `/student-records` ga `groups[].joined_at` yuborilgach tekshiriladi: maydon backend hujjatida
 * yozilmagan, qabul qilinmasa Laravel uni indamay tashlab yuboradi va o'quvchi BUGUNDAN qo'shilib qoladi.
 */
export const checkJoinDates = (
  studentId: number | null,
  groups: { group_id: number; joined_at?: string }[],
): Promise<JoinDateCheck> => {
  const dated = groups.filter((g) => g.joined_at);
  if (!dated.length) return Promise.resolve({ wrong: [], unknown: false });
  if (!studentId) return Promise.resolve({ wrong: [], unknown: true });
  return fetchGroupStatus(studentId).then(
    ({ memberships }) => {
      const found = dated.map((g) => ({
        sent: g.joined_at,
        group_id: g.group_id,
        savedDate: memberships.find((m) => m.group_id === g.group_id && m.is_current)?.joined_at ?? null,
      }));
      return {
        wrong: found.filter((f) => f.savedDate && f.savedDate !== f.sent).map(({ group_id, savedDate }) => ({ group_id, savedDate })),
        unknown: found.some((f) => !f.savedDate),
      };
    },
    () => ({ wrong: [], unknown: true }),
  );
};

/**
 * Guruhga qo'shilgan sana (jurnal qatori yoki `groups[]` yozuvi): `joined_at` kelsa — o'sha. Hozircha backend uni bu
 * javoblarda bermaydi; FAOL a'zoda `status_date` qo'shilgan kunga teng (2026-12-16 da solishtirilgan). Muzlatishdan
 * qaytgan o'quvchida bu — qaytgan kun. Boshqa holatlarda noma'lum — `null`.
 */
export const joinedDateOf = (record: unknown): string | null => {
  const r = obj(record);
  const joined = day(obj(r.pivot).joined_at ?? r.joined_at);
  if (joined) return joined;
  const own = membershipOf(r);
  const status = own.status || normalizeMembershipStatus(r.status);
  return status === 'active' ? own.date : null;
};

/** Holat belgisi uchun CSS ohangi (`.sgs-badge--…`). */
export const membershipTone = (status: MembershipStatus | ''): string =>
  status === 'active' || status === 'frozen' || status === 'dropped' || status === 'graduated' ? status : 'left';

/* ── Ro'yxat filtri «Guruhdagi holat» ── */

/** Filtrda tanlanadigan holatlar (spetsifikatsiya, 8-bo'lim). */
export const MEMBERSHIP_FILTER_STATUSES = ['active', 'frozen', 'dropped', 'graduated'] as const;
export type MembershipFilterStatus = (typeof MEMBERSHIP_FILTER_STATUSES)[number];

/**
 * Faol / muzlatilgan — ro'yxatdagi hozirgi guruhlar (`groups[].pivot.membership_status`) bo'yicha klientda filtrlanadi.
 * Tashlab ketgan / bitirgan o'quvchida o'sha guruh endi `groups` da yo'q — shuning uchun server filtri kerak.
 */
export const needsServerMembershipFilter = (status: string): boolean => status === 'dropped' || status === 'graduated';

export const membershipFilterKey = (status: string, groupId?: string | number | null) =>
  ['students', 'membership-filter', status, groupId ? String(groupId) : ''] as const;

/**
 * `GET /student-records?membership_status=…[&group_id=…]` — mos o'quvchilar id lari (`/students` dagi id bilan bir xil).
 * `group_id` berilsa — aynan o'sha guruhni tashlab ketgan / bitirganlar.
 */
export async function fetchStudentIdsByMembership(status: string, groupId?: string | number | null): Promise<Set<number>> {
  const params: Record<string, unknown> = { membership_status: status };
  if (groupId) params.group_id = groupId;
  const rows = await fetchAllPages<Record<string, unknown>>('/student-records', params);
  const ids = rows.map((r) => Number(r.id ?? r.student_id)).filter((n) => Number.isFinite(n) && n > 0);
  return new Set(ids);
}
