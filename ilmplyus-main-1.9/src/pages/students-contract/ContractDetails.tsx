import { groupDigits } from '@/utils/formatNumber';
import { useState, type ReactNode } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import "./studentsContracts.css";
import { API } from "@/api/api";
import useAuthStore from "@/store/useAuthStore";
import { isAdminUser } from "@/utils/isAdminUser";
import ConfirmModal from "@/components/ConfirmModal";
import { Protected } from "@/components/Protected";
import StudentGroupStatusModal from "@/components/StudentGroupStatus";
import type { SettableStatus } from "@/api/groupStatus";
import { groupStatusChanged, invalidateAfterGroupStatus } from "@/pages/students/api";
import { notifyError, notifySuccess } from "@/utils/notify";
import { usePermission } from "@/hooks/usePermission";
import { useContractSms } from "@/hooks/useContractSms";
import { isSmsContractType, smsPermissionFor } from "@/api/contractSms";
import { makeStudentContractDocument, smsPhoneOf } from "./StudentContractView";
import StudentStatusBadge from "./StudentStatusBadge";
import { useStudentStatusLookup, type ContractStudentRef } from "./studentStatus";

/*
 * O'quvchi shartnomasi — to'liq sahifa. Ro'yxatdagi «Ko'rish» (ko'z) tugmasi endi oyna emas, shu sahifani ochadi.
 * Shartnomaning BARCHA ma'lumotlari maydonma-maydon (shartnoma, tashkilot, vakil, o'quvchi) va o'quvchining hozirgi
 * holati (Faol / Muzlatilgan / Tashlab ketgan / Bitirgan). Tepada: PDF yuklash, Chop etish, SMS (oynadagi kabi),
 * «Tashlab ketgan» / «Qayta faollashtirish» va «Muzlatish» / «Muzlatishdan chiqarish» (o'quvchi holati — `students.edit`,
 * «O'quvchilar» sahifasidagi bilan bir xil)
 * va admin uchun shartnomani bekor qilish / tugatish.
 * 1.9, guruhdagi holat: holat tugmalari endi shartnoma qatorining GURUHI bo'yicha («Guruhdagi holat» oynasi,
 * `POST /students/{id}/group-status`); umumiy holatni `PUT /student-records` bilan o'zgartirish (2+ guruhda 422) olib
 * tashlandi.
 */

interface ContractPerson {
  first_name?: string;
  last_name?: string;
  father_name?: string;
  birth_date?: string;
  jshshir?: string;
  passport_series?: string;
  passport_number?: string;
  passport_given_date?: string;
  passport_expiry_date?: string;
  passport_given_by?: string;
  phone?: string;
  extra_phones?: string[];
  registered_address?: string;
  residential_address?: string;
}

interface ContractStudentDisplay extends ContractPerson, ContractStudentRef {
  is_minor?: boolean | null;
  has_passport?: boolean;
  birth_cert_series?: string;
  birth_cert_number?: string;
  monthly_price?: number | string;
  total_price?: number | string;
  course_start_date?: string;
  course_end_date?: string;
  course?: { name_uz?: string };
  level?: { name_uz?: string };
  /** Shartnoma qatorining guruhi — o'quvchi holati shu guruh bo'yicha (1.9, guruhdagi holat). */
  group_id?: number | string | null;
  group?: { id?: number | string | null; name?: string; start_time?: string; end_time?: string };
}

/** Shartnoma qatorining guruh id'si (`group_id`, bo'lmasa `group.id`); yo'q bo'lsa — `null` (1.9, guruhdagi holat). */
const groupIdOf = (student: ContractStudentDisplay): number | null => {
  const id = Number(student.group_id ?? student.group?.id);
  return Number.isFinite(id) && id > 0 ? id : null;
};

/** Shartnoma holati → sarlavhadagi belgi rangi (`.sc-status-badge.*`) va tarjima kaliti. */
const CONTRACT_STATUS: Record<string, { cls: string; key: string }> = {
  active: { cls: "active", key: "studentsContract.status.active" },
  in_progress: { cls: "in_progress", key: "studentsContract.status.inProgress" },
  completed: { cls: "completed", key: "studentsContract.status.completed" },
  cancelled: { cls: "cancelled", key: "studentsContract.status.cancelled" },
  canceled: { cls: "cancelled", key: "studentsContract.status.cancelled" },
  expired: { cls: "expired", key: "studentsContract.status.expired" },
};

type ContractAction = "cancel" | "complete";
/** Tugma → backend holati (`PATCH /student-contracts/{id}/status`). */
const ACTION_STATUS: Record<ContractAction, "cancelled" | "completed"> = {
  cancel: "cancelled",
  complete: "completed",
};

const ContractDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));

  const {
    data: responseData,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["student-contract", id],
    queryFn: () => API.get(`/student-contracts/${id}`).then((res) => res.data),
  });

  const contract = responseData?.contract || responseData?.data || responseData;
  const contractType: string = contract?.contract_type || "adult";

  // O'quvchining hozirgi holati — «O'quvchilar» sahifasi bilan bir xil manba (`/students`); shartnoma qatorining
  // guruhidagi holati bilinsa — o'sha (1.9, guruhdagi holat).
  const studentLookup = useStudentStatusLookup();
  const studentStatusOf = (student: ContractStudentDisplay) => studentLookup.statusOf(student, groupIdOf(student));
  const canShowStudent = usePermission("students.show");
  const canEditStudent = usePermission("students.edit");

  // «Guruhdagi holat» oynasi — qaysi o'quvchi uchun ochiq; `initialAction` — shu guruh uchun darhol amal formasi
  // (Muzlatish / Darsga qaytarish / Tashlab ketgan), `null` — umumiy ko'rinish (1.9, guruhdagi holat).
  const [statusTarget, setStatusTarget] = useState<{
    student: ContractStudentDisplay;
    studentId: number;
    name: string;
    initialAction: { groupId: number; status: SettableStatus } | null;
  } | null>(null);

  /** Oyna yopildi: holat o'zgargan bo'lsa (yoki o'quvchi ro'yxatda topilmasa) — keshlar yangilanadi. */
  const closeStatusModal = () => {
    if (statusTarget) {
      const listed = studentLookup.listedStudentOf(statusTarget.student);
      if (!listed || groupStatusChanged(queryClient, listed)) invalidateAfterGroupStatus(queryClient);
    }
    setStatusTarget(null);
  };

  // PDF / Chop etish / SMS — ilgari «Ko'rish» oynasida edi, endi shu sahifada.
  const [docBusy, setDocBusy] = useState<"pdf" | "print" | null>(null);
  const runDocument = async (mode: "pdf" | "print") => {
    setDocBusy(mode);
    try {
      await makeStudentContractDocument(Number(id), mode);
    } catch {
      notifyError(t(mode === "pdf" ? "studentsContract.view.pdfError" : "studentsContract.view.printError"));
    } finally {
      setDocBusy(null);
    }
  };
  const canSms = usePermission(smsPermissionFor(contractType));
  const contractSms = useContractSms(() => {
    queryClient.invalidateQueries({ queryKey: ["student-contract", id] });
    queryClient.invalidateQueries({ queryKey: ["student-contracts"] });
  });

  /*
   * Bekor qilish / tugatish. Ilgari `POST …/cancel` va `…/complete` ga yuborilardi — backendda bunday yo'llar
   * yo'q (404), tugmalar ishlamasdi. Holat yagona `PATCH /student-contracts/{id}/status` orqali o'zgaradi.
   * Ortga qaytarib bo'lmaydi — shuning uchun avval tasdiqlash oynasi chiqadi. Xato bo'lsa backend xabari
   * umumiy toastda chiqadi (api.ts), oyna ochiq qoladi.
   */
  const [pendingAction, setPendingAction] = useState<ContractAction | null>(null);
  const statusMutation = useMutation({
    mutationFn: (action: ContractAction) =>
      API.patch(`/student-contracts/${id}/status`, { status: ACTION_STATUS[action] }),
    onSuccess: (_res, action) => {
      setPendingAction(null);
      notifySuccess(t(action === "cancel" ? "studentsContract.confirm.cancelled" : "studentsContract.confirm.completed"));
      queryClient.invalidateQueries({ queryKey: ["student-contract", id] });
      queryClient.invalidateQueries({ queryKey: ["student-contracts"] });
      queryClient.invalidateQueries({ queryKey: ["student-contract-view"] });
    },
  });

  const formatDateTime = (dateStr: string | null | undefined) => {
    if (!dateStr) return "";
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return "";
    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = date.getFullYear();
    return `${day}.${month}.${year}`;
  };

  const getFullName = (person: { first_name?: string; last_name?: string; father_name?: string } | null) => {
    if (!person) return "";
    return `${person.last_name || ""} ${person.first_name || ""} ${person.father_name || ""}`.trim();
  };

  /** «01.09.2026 — 31.05.2027»; bittasi bo'lmasa — bori, ikkalasi bo'lmasa — bo'sh. */
  const dateRange = (from?: string | null, to?: string | null) =>
    [formatDateTime(from), formatDateTime(to)].filter(Boolean).join(" — ");

  /**
   * Bitta maydon; bo'sh qiymat — «Kiritilmagan». `full` — butun qator (ism, manzil). Boshqa kenglik yo'q:
   * «2-ustundan oxirigacha» 2 ustunli ekranda chapda bo'sh katak qoldirardi.
   */
  const field = (label: string, value: ReactNode, full?: "full") => (
    <div key={label} className="sc-details-item" style={full ? { gridColumn: "1 / -1" } : undefined}>
      <span className="sc-details-label">{label}</span>
      <span className="sc-details-value">
        {value === null || value === undefined || value === "" ? t('studentsContract.details.notEntered') : value}
      </span>
    </div>
  );

  const money = (v?: number | string) => (v ? `${groupDigits(v)} UZS` : "");
  const yesNo = (v?: boolean | null) =>
    v === null || v === undefined ? "" : v ? t('studentsContract.details.yes') : t('studentsContract.details.no');

  if (isLoading) {
    return (
      <div
        className="container students-contract"
        style={{ marginTop: 50, marginLeft: 140 }}
      >
        <div style={{ textAlign: "center", padding: 40 }}>{t('studentsContract.details.loading')}</div>
      </div>
    );
  }

  if (isError || !contract) {
    return (
      <div
        className="container students-contract"
        style={{ marginTop: 50, marginLeft: 140 }}
      >
        <div style={{ textAlign: "center", padding: 40, color: "red" }}>
          {t('studentsContract.details.error')}
        </div>
      </div>
    );
  }

  // Yakunlangan shartnomani qayta bekor qilib/tugatib bo'lmaydi.
  // Backend `cancelled` deb qaytaradi, lekin bir joyda `canceled` ham uchraydi.
  const FINAL_STATUSES = ["cancelled", "canceled", "completed", "expired"];
  const isActionable = !FINAL_STATUSES.includes(contract.status);

  const students: ContractStudentDisplay[] = contract.contract_students || [];
  const firstStudent = students[0];
  const org = contract.organization;
  const rep: ContractPerson | null = contract.representative || null;
  const isLegal = contract.contract_type === "legal_bilateral" || contract.contract_type === "legal_trilateral";
  // Shartnoma muddati — PDF dagi bilan bir xil manba: yuridik shaxsda tashkilot sanalari, aks holda kurs sanalari.
  /**
   * O'quvchi holati tugmalari — shartnoma qatorining GURUHI bo'yicha (1.9, guruhdagi holat): o'quvchi hozir shu guruhda
   * bo'lsa — «Tashlab ketgan» va «Muzlatish» (muzlatilgan bo'lsa — «Darsga qaytarish»); ular «Guruhdagi holat»
   * oynasini shu guruh uchun tayyor amal bilan ochadi. Shu guruhda emas (yoki guruh / o'quvchi bilinmasa) — bitta
   * «Guruhdagi holat» tugmasi (avvalgi guruhlarda «Qayta tiklash» o'sha oynada). O'quvchi yozuviga bog'lab bo'lmasa —
   * tugmalar yo'q.
   */
  const statusButtons = (student: ContractStudentDisplay, compact?: boolean) => {
    const studentId = studentLookup.studentIdOf(student);
    if (!studentId) return null;
    const groupId = groupIdOf(student);
    const membership = studentLookup.groupMembershipOf(student, groupId);
    const open = (initialAction: { groupId: number; status: SettableStatus } | null) =>
      setStatusTarget({ student, studentId, name: getFullName(student), initialAction });
    const size = compact ? " compact" : "";
    if (!groupId || !membership) {
      if (!canShowStudent && !canEditStudent) return null;
      return (
        <button type="button" className={`sc-details-action-btn doc${size}`} onClick={() => open(null)}>
          <i className="fa-solid fa-layer-group"></i> {t("groupStatus.openButton")}
        </button>
      );
    }
    const frozen = membership.status === "frozen";
    return (
      <Protected permission="students.edit">
        <button
          type="button"
          className={`sc-details-action-btn dropped${size}`}
          onClick={() => open({ groupId, status: "dropped" })}
        >
          <i className="fa-solid fa-user-xmark"></i> {t("students.statuses.dropped")}
        </button>
        <button
          type="button"
          className={`sc-details-action-btn freeze${size}`}
          onClick={() => open({ groupId, status: frozen ? "active" : "frozen" })}
        >
          <i className={frozen ? "fa-solid fa-play" : "fa-solid fa-snowflake"}></i>{" "}
          {t(frozen ? "groupStatus.action.unfreeze" : "groupStatus.action.freeze")}
        </button>
      </Protected>
    );
  };

  const contractPeriod = isLegal
    ? dateRange(org?.contract_start_date || firstStudent?.course_start_date, org?.contract_end_date || firstStudent?.course_end_date)
    : dateRange(firstStudent?.course_start_date, firstStudent?.course_end_date);

  return (
    <div
      className="container students-contract"
      style={{ marginTop: 50, marginLeft: 140 }}
    >
      <div
        style={{
          marginBottom: 20,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <button
          onClick={() => navigate("/students-contract")}
          style={{
            background: "transparent",
            border: "none",
            color: "#003366",
            cursor: "pointer",
            fontFamily: "noto-m",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <i className="fa-solid fa-arrow-left"></i> {t('studentsContract.details.back')}
        </button>

        <div className="sc-details-actions">
          <button
            type="button"
            className="sc-details-action-btn doc"
            onClick={() => runDocument("pdf")}
            disabled={docBusy !== null}
          >
            <i className={docBusy === "pdf" ? "fa-solid fa-spinner fa-spin" : "fa-solid fa-file-pdf"}></i>{" "}
            {t('studentsContract.view.pdf')}
          </button>
          <button
            type="button"
            className="sc-details-action-btn doc"
            onClick={() => runDocument("print")}
            disabled={docBusy !== null}
          >
            <i className={docBusy === "print" ? "fa-solid fa-spinner fa-spin" : "fa-solid fa-print"}></i>{" "}
            {t('studentsContract.view.print')}
          </button>
          {isSmsContractType(contractType) && canSms && (
            <button
              type="button"
              className="sc-details-action-btn doc"
              title={t('contractSms.action')}
              disabled={contractSms.sendingId === contract.id}
              onClick={() =>
                contractSms.ask({
                  id: contract.id,
                  number: contract.contract_number,
                  phone: smsPhoneOf(contract),
                  confirmed: contract.status === "active",
                })
              }
            >
              <i className={contractSms.sendingId === contract.id ? "fa-solid fa-spinner fa-spin" : "fa-solid fa-paper-plane"}></i>{" "}
              {t('studentsContract.view.sms')}
            </button>
          )}
          {students.length === 1 && statusButtons(students[0])}
          {isAdmin && isActionable && (
            <>
              <button
                type="button"
                className="sc-details-action-btn cancel"
                onClick={() => setPendingAction("cancel")}
                disabled={statusMutation.isPending}
              >
                <i className="fa-solid fa-ban"></i> {t('studentsContract.action.cancel')}
              </button>
              <button
                type="button"
                className="sc-details-action-btn terminate"
                onClick={() => setPendingAction("complete")}
                disabled={statusMutation.isPending}
              >
                <i className="fa-solid fa-flag-checkered"></i> {t('studentsContract.action.terminate')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="sc-details-page">
        <div
          className="sc-details-header"
          style={{ flexDirection: "column", gap: 8 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <i
              className="fa-solid fa-file-lines"
              style={{ color: "#cbd5e1" }}
            ></i>
            <span className="sc-details-title">
              {t('studentsContract.details.title')} (#{String(contract.id).padStart(3, "0")})
            </span>
          </div>
          <div className="sc-details-chips">
            <span className={`sc-status-badge ${CONTRACT_STATUS[contract.status]?.cls ?? ""}`}>
              {responseData.status_label ||
                (CONTRACT_STATUS[contract.status] ? t(CONTRACT_STATUS[contract.status].key) : t('studentsContract.details.statusUnknown'))}
            </span>
            <span className="sc-status-badge purple">
              {responseData.type_label || t('studentsContract.details.typeUnknown')}
            </span>
            {contract.language && (
              <span className="sc-status-badge in_progress">
                {t('studentsContract.details.contractLang')}: {contract.language.toUpperCase()}
              </span>
            )}
            {/* Bitta o'quvchili shartnomada uning holati sarlavhada ham (bir nechta bo'lsa — har birining kartasida). */}
            {students.length === 1 && (
              <span className="sc-details-student-status">
                {t('studentsContract.table.studentStatus')}:
                <StudentStatusBadge info={studentStatusOf(students[0])} inline />
              </span>
            )}
          </div>
        </div>

        <div className="sc-details-section">
          <div className="sc-details-section-title">
            <i className="fa-solid fa-file-contract"></i> {t('studentsContract.details.contractInfo')}
          </div>
          <div className="sc-details-grid">
            {field(t('studentsContract.view.number'), contract.contract_number)}
            {field(t('studentsContract.details.contractDate'), formatDateTime(contract.contract_date || contract.created_at))}
            {field(t('studentsContract.view.period'), contractPeriod)}
            {field(t('studentsContract.table.branch'), contract.branch?.name_uz || contract.branch?.legal_name)}
            {field(t('studentsContract.view.city'), contract.branch?.city)}
            {field(t('studentsContract.details.contractLang'), contract.language?.toUpperCase())}
          </div>
        </div>

        {org && (
          <div className="sc-details-section">
            <div className="sc-details-section-title">
              <i className="fa-solid fa-building"></i> {t('studentsContract.details.orgInfo')}
            </div>
            <div className="sc-details-grid">
              {field(t('studentsContract.details.orgName'), org.organization_name)}
              {field(t('studentsContract.details.orgStir'), org.stir)}
              {field(t('studentsContract.details.oked'), org.ifut_oked)}
              {field(
                t('studentsContract.details.directorFullName'),
                `${org.director_last_name || ""} ${org.director_first_name || ""} ${org.director_father_name || ""}`.trim(),
                "full",
              )}
              {field(t('studentsContract.details.orgAddress'), org.legal_address || org.org_branch_address)}
              {field(t('studentsContract.details.phone'), org.phone)}
              {field(t('studentsContract.details.mfo'), org.mfo)}
              {field(t('studentsContract.details.bankName'), org.bank_name)}
              {field(t('studentsContract.details.bankBranch'), org.bank_branch_name)}
              {field(t('studentsContract.details.bankAccount'), org.bank_account)}
            </div>
          </div>
        )}

        {rep && (
          <div className="sc-details-section">
            <div className="sc-details-section-title">
              <i className="fa-solid fa-user"></i> {t('studentsContract.details.repInfo')}
            </div>
            <div className="sc-details-grid">
              {field(t('studentsContract.details.repFullName'), getFullName(rep), "full")}
              {field(t('studentsContract.details.birthDate'), formatDateTime(rep.birth_date))}
              {field(t('studentsContract.details.jshshir'), rep.jshshir)}
              {field(
                t('studentsContract.details.passportSeriesNum'),
                `${rep.passport_series || ""} ${rep.passport_number || ""}`.trim(),
              )}
              {field(t('studentsContract.details.givenDate'), formatDateTime(rep.passport_given_date))}
              {field(t('studentsContract.details.expiryDate'), formatDateTime(rep.passport_expiry_date))}
              {field(t('studentsContract.details.givenBy'), rep.passport_given_by)}
              {field(t('studentsContract.details.phone'), rep.phone)}
              {field(t('studentsContract.details.extraPhones'), (rep.extra_phones || []).filter(Boolean).join(", "))}
              {field(t('studentsContract.details.registeredAddress'), rep.registered_address, "full")}
              {field(t('studentsContract.details.residentialAddress'), rep.residential_address, "full")}
            </div>
          </div>
        )}

        {students.length > 0 && (
          <div className="sc-details-section">
            <div className="sc-details-section-title">
              <i className="fa-solid fa-graduation-cap"></i> {t('studentsContract.details.studentInfo')}
            </div>
            {students.map((student, idx) => (
              <div
                key={idx}
                className="sc-details-student-card"
                style={{ marginBottom: 16 }}
              >
                <div className="sc-details-grid">
                  {field(t('studentsContract.details.studentFullName'), getFullName(student))}
                  {field(
                    t('studentsContract.table.studentStatus'),
                    <span className="sc-details-status-value">
                      <StudentStatusBadge info={studentStatusOf(student)} inline />
                      {/* Bir nechta o'quvchili shartnomada tugma har birining kartasida (bittada — tepada). */}
                      {students.length > 1 && statusButtons(student, true)}
                    </span>,
                  )}
                  {field(t('studentsContract.details.birthDate'), formatDateTime(student.birth_date))}
                  {field(t('studentsContract.details.jshshir'), student.jshshir)}
                  {/* Yorliq «Voyaga yetganmi» — shuning uchun `is_minor` ning teskarisi (ilgari aynan `is_minor` chiqib, javob teskari edi). */}
                  {field(
                    t('studentsContract.details.isMinor'),
                    student.is_minor === null || student.is_minor === undefined ? "" : yesNo(!student.is_minor),
                  )}
                  {field(
                    t('studentsContract.details.certOrPassport'),
                    `${student.birth_cert_series || student.passport_series || ""} ${student.birth_cert_number || student.passport_number || ""}`.trim(),
                  )}
                  {field(t('studentsContract.details.hasPassport'), yesNo(student.has_passport))}
                  {field(t('studentsContract.details.givenDate'), formatDateTime(student.passport_given_date))}
                  {field(t('studentsContract.details.expiryDate'), formatDateTime(student.passport_expiry_date))}
                  {field(t('studentsContract.details.givenBy'), student.passport_given_by)}
                  {field(t('studentsContract.details.phone'), student.phone)}
                  {field(t('studentsContract.details.extraPhones'), (student.extra_phones || []).filter(Boolean).join(", "), "full")}
                  {field(t('studentsContract.details.registeredAddress'), student.registered_address, "full")}
                  {field(t('studentsContract.details.residentialAddress'), student.residential_address, "full")}
                  {field(t('studentsContract.details.course'), student.course?.name_uz)}
                  {field(t('studentsContract.view.level'), student.level?.name_uz)}
                  {field(t('studentsContract.details.group'), student.group?.name)}
                  {field(
                    t('studentsContract.view.lessonTime'),
                    student.group?.start_time && student.group?.end_time
                      ? `${student.group.start_time.slice(0, 5)} – ${student.group.end_time.slice(0, 5)}`
                      : "",
                  )}
                  {field(t('studentsContract.details.studyPeriod'), dateRange(student.course_start_date, student.course_end_date))}
                  {field(t('studentsContract.details.monthlyPrice'), money(student.monthly_price))}
                  {field(t('studentsContract.details.totalPrice'), money(student.total_price))}
                </div>
              </div>
            ))}
          </div>
        )}

        {contract.notes && (
          <div className="sc-details-section">
            <div className="sc-details-section-title">
              <i className="fa-solid fa-circle-info"></i> {t('studentsContract.details.notes')}
            </div>
            <div className="sc-details-student-card">
              <span className="sc-details-value">{contract.notes}</span>
            </div>
          </div>
        )}
      </div>

      {statusTarget && (
        <StudentGroupStatusModal
          studentId={statusTarget.studentId}
          studentName={statusTarget.name}
          initialAction={statusTarget.initialAction}
          onClose={closeStatusModal}
        />
      )}

      <ConfirmModal
        open={pendingAction !== null}
        title={t(pendingAction === "complete" ? "studentsContract.confirm.terminateTitle" : "studentsContract.confirm.cancelTitle")}
        message={t(
          pendingAction === "complete" ? "studentsContract.confirm.terminateMessage" : "studentsContract.confirm.cancelMessage",
          { number: contract.contract_number || contract.id },
        )}
        confirmLabel={t(pendingAction === "complete" ? "studentsContract.action.terminate" : "studentsContract.action.cancel")}
        cancelLabel={t("studentsContract.view.close")}
        tone="danger"
        busy={statusMutation.isPending}
        onConfirm={() => pendingAction && statusMutation.mutate(pendingAction)}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
};

export default ContractDetails;
