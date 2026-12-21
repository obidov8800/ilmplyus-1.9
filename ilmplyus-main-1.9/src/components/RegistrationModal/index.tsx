import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { notifications } from '@mantine/notifications';
import './RegistrationModal.css';
import { API } from '@/api/api';
import { useGroupsData } from '@/pages/groups/useGroupsData';
import { useOptions, optionLabel } from '@/api/options';
import DateInput, { type DateInputChangeEvent } from '@/components/DateInput';
import type { Group as LidGroup } from '@/types/group.types';
import { type CreateLidPayload, type Lid, LID_STATUS } from '@/types/lid.types';
import { queryClient } from '@/main';
import useAuthStore from '@/store/useAuthStore';
import { ownUserId } from '@/permissions/scope';
import { getLocalized } from '@/utils/getLocalized';
import PhoneInput from '@/components/PhoneInput';
import { PHONE_PREFIX, formatPhone, isEmptyPhone, isValidPhone, toApiPhone } from '@/utils/phone';

export type StudentGender = 'Erkak' | 'Ayol';

export interface RegistrationFormState {
  lastName: string;
  firstName: string;
  middleName: string;
  birthDate: string;
  gender: StudentGender | '';
  phone: string;
  regionId: string;
  districtId: string;
  branchId: string;
  courseId: string;
  levelId: string;
  groupId: string;
  sourceId: string;
  note: string;
}

type FormErrors = Partial<Record<keyof RegistrationFormState, string>>;

const DAY_MAP: Record<string, string> = {
  monday: 'Du',
  tuesday: 'Se',
  wednesday: 'Ch',
  thursday: 'Pa',
  friday: 'Ju',
  saturday: 'Sh',
  sunday: 'Ya',
};

const INITIAL_FORM: RegistrationFormState = {
  lastName: '',
  firstName: '',
  middleName: '',
  birthDate: '',
  gender: '',
  phone: PHONE_PREFIX,
  regionId: '',
  districtId: '',
  branchId: '',
  courseId: '',
  levelId: '',
  groupId: '',
  sourceId: '',
  note: '',
};

function validateForm(form: RegistrationFormState, t: TFunction): FormErrors {
  const errors: FormErrors = {};
  if (!form.lastName.trim()) errors.lastName = t('registrationModal.errors.lastName');
  if (!form.firstName.trim()) errors.firstName = t('registrationModal.errors.firstName');
  if (!form.birthDate) errors.birthDate = t('registrationModal.errors.birthDate');
  if (!form.gender) errors.gender = t('registrationModal.errors.gender');
  if (isEmptyPhone(form.phone)) {
    errors.phone = t('registrationModal.errors.phone');
  } else if (!isValidPhone(form.phone)) {
    errors.phone = t('phoneInput.invalid');
  }
  if (!form.regionId) errors.regionId = t('registrationModal.errors.regionId');
  if (!form.districtId) errors.districtId = t('registrationModal.errors.districtId');
  if (!form.branchId) errors.branchId = t('registrationModal.errors.branchId');
  if (!form.courseId) errors.courseId = t('registrationModal.errors.courseId');
  if (!form.sourceId) errors.sourceId = t('registrationModal.errors.sourceId');
  return errors;
}

function mapLidToForm(lid: Lid): RegistrationFormState {
  return {
    firstName: lid.first_name,
    lastName: lid.last_name,
    middleName: lid.father_name ?? '',
    birthDate: lid.birth_date ?? '',
    gender: lid.gender === 'male' ? 'Erkak' : 'Ayol',
    phone: formatPhone(lid.phone),
    regionId: lid.region_id != null ? String(lid.region_id) : '',
    districtId: lid.district_id != null ? String(lid.district_id) : '',
    branchId: lid.branch_id != null ? String(lid.branch_id) : '',
    courseId: lid.course_id != null ? String(lid.course_id) : '',
    levelId: lid.level_id != null ? String(lid.level_id) : '',
    groupId: lid.group_id != null ? String(lid.group_id) : '',
    sourceId: lid.source_id != null ? String(lid.source_id) : '',
    note: lid.comments?.[0]?.text ?? '',
  };
}

interface FieldProps {
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}

const FormField = ({ label, required, error, children }: FieldProps) => (
  <div className={`rm-field${error ? ' rm-field--error' : ''}`}>
    <label className="rm-field__label">
      {label}
      {required && (
        <span className="rm-field__required" aria-hidden="true">
          *
        </span>
      )}
    </label>
    {children}
    {error && (
      <span className="rm-field__error" role="alert">
        {error}
      </span>
    )}
  </div>
);

interface SelectFieldProps {
  id: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  placeholder: string;
  options: { id: string | number; name: string }[];
  disabled?: boolean;
  required?: boolean;
  error?: boolean;
  name: keyof RegistrationFormState;
}

const SelectField = ({
  id,
  value,
  onChange,
  placeholder,
  options,
  disabled,
  required,
  error,
  name,
}: SelectFieldProps) => (
  <div className="rm-select-wrapper">
    <select
      id={id}
      name={name}
      value={value}
      onChange={onChange}
      disabled={disabled}
      aria-required={required}
      aria-invalid={error}
      className={`rm-select${error ? ' rm-select--error' : ''}`}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {options?.map((opt) => (
        <option key={opt.id} value={String(opt.id)}>
          {opt.name}
        </option>
      ))}
    </select>
    <svg
      className="rm-select__arrow"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M2 4l4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);

interface RegistrationModalProps {
  onClose: () => void;
  editId?: number;
  initialStatus?: number;

  onSuccess?: () => void;
}

export const RegistrationModal = ({
  onClose,
  editId,
  initialStatus,
  onSuccess,
}: RegistrationModalProps) => {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const isEditMode = editId != null;
  const [form, setForm] = useState<RegistrationFormState>(INITIAL_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const [initialized, setInitialized] = useState(!isEditMode);
  const overlayRef = useRef<HTMLDivElement>(null);
  const firstFocusRef = useRef<HTMLInputElement>(null);

  const user = useAuthStore((state) => state.user);

  const { data: lidData } = useQuery<Lid>({
    queryKey: ['lid', editId],
    queryFn: () => API.get(`/lids/${editId}`).then((res) => res.data),
    enabled: isEditMode,
  });

  useEffect(() => {
    if (isEditMode && lidData) {
      const t = setTimeout(() => {
        setForm(mapLidToForm(lidData));
        setInitialized(true);
      }, 0);
      return () => clearTimeout(t);
    }
  }, [isEditMode, lidData]);

  const { data: regions } = useOptions('regions');

  const { data: districts } = useOptions(
    'districts',
    { region_id: form.regionId || undefined },
    { enabled: !!form.regionId },
  );

  const { data: branches } = useOptions('branches');

  const { data: courses } = useOptions('courses', { branch_id: form.branchId || undefined });

  const selectedCourse = courses?.find((c) => String(c.id) === form.courseId);

  // Guruh selecti `days` / `start_time` / `end_time` ni ko'rsatadi — /options/groups buni bermaydi.
  const { groups: groupRows } = useGroupsData({
    params: { course_id: form.courseId || undefined, level_id: form.levelId || undefined },
    enabled: !!form.levelId,
  });
  const groups = groupRows as unknown as LidGroup[];

  const filteredGroups =
    groups?.filter(
      (g) =>
        (!form.courseId || String(g.course?.id) === form.courseId) &&
        (!form.levelId || String(g.level?.id) === form.levelId),
    ) ?? [];

  const { data: sources } = useOptions('sources');

  // const { data: contracts } = useQuery<Contract[]>({
  //   queryKey: ['contracts'],
  //   queryFn: () =>
  //     API.get('/contracts').then((res) =>
  //       Array.isArray(res.data) ? res.data : res.data?.data || [],
  //     ),
  // });

  const createMutation = useMutation<void, Error, CreateLidPayload>({
    mutationFn: (payload) => API.post('/lids', payload).then((res) => res.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['lids'] });
      onClose();

      onSuccess?.();
    },
  });

  const updateMutation = useMutation<void, Error, CreateLidPayload>({
    mutationFn: (payload) => API.put(`/lids/${editId}`, payload).then((res) => res.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['lids'] });
      onClose();

      onSuccess?.();
    },
  });

  const activeMutation = isEditMode ? updateMutation : createMutation;

  useEffect(() => {
    if (initialized) {
      firstFocusRef.current?.focus();
    }
  }, [initialized]);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target === overlayRef.current) onClose();
    },
    [onClose],
  );

  const handleInputChange = useCallback(
    // `DateInput` ham shu handler'ni ishlatadi — native hodisalar bu shaklga mos keladi.
    (e: DateInputChangeEvent) => {
      const { name, value } = e.target;
      setForm((prev) => {
        const next = { ...prev, [name]: value };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleGenderChange = useCallback(
    (value: StudentGender) => {
      setForm((prev) => {
        const next = { ...prev, gender: value };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleRegionChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setForm((prev) => {
        const next: RegistrationFormState = {
          ...prev,
          regionId: value,
          districtId: '',
        };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleDistrictChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setForm((prev) => {
        const next: RegistrationFormState = {
          ...prev,
          districtId: value,
        };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleBranchChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setForm((prev) => {
        const next: RegistrationFormState = {
          ...prev,
          branchId: value,
          courseId: '',
          levelId: '',
          groupId: '',
        };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleCourseChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setForm((prev) => {
        const next: RegistrationFormState = {
          ...prev,
          courseId: value,
          levelId: '',
          groupId: '',
        };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  const handleLevelChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setForm((prev) => {
        const next: RegistrationFormState = {
          ...prev,
          levelId: value,
          groupId: '',
        };
        if (submitted) setErrors(validateForm(next, t));
        return next;
      });
    },
    [submitted, t],
  );

  // Joriy foydalanuvchi PINFL bo'yicha xodimlar ro'yxatidan avtomatik
  // topiladi. Qo'lda tanlash maydoni endi yo'q — agar moslik topilmasa
  // (masalan xodim profiliga bog'lanmagan administrator), pastdagi
  // `handleSubmit` aniq xabar bilan to'xtaydi: bunday hollarda foydalanuvchi
  // uchun Xodim/shartnoma yozuvi yaratilishi va PINFL bog'lanishi kerak.
  // Operator — o'z foydalanuvchi id si (`ownUserId`): «O'qituvchi» hisobida `user.id` xodim raqami bo'lib, lid boshqa
  // operator nomiga yozilardi; aniqlanmasa pastdagi «operator yo'q» xabari chiqadi (1.9, audit 3.12).
  const ownId = ownUserId(user);
  const operatorId = isEditMode
    ? (lidData?.operator_id ?? lidData?.operator?.id ?? ownId)
    : ownId;

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setSubmitted(true);
      const validationErrors = validateForm(form, t);
      if (Object.keys(validationErrors).length > 0) {
        setErrors(validationErrors);
        return;
      }
      if (!operatorId) {
        notifications.show({
          title: t('registrationModal.create'),
          message: t('registrationModal.errors.operatorMissing'),
          color: 'red',
        });
        return;
      }
      const payload = {
        first_name: form.firstName,
        last_name: form.lastName,
        father_name: form.middleName,
        birth_date: form.birthDate,
        gender: form.gender === 'Erkak' ? 'male' : 'female',
        phone: toApiPhone(form.phone),
        region_id: form.regionId ? Number(form.regionId) : null,
        district_id: form.districtId ? Number(form.districtId) : null,
        branch_id: form.branchId ? Number(form.branchId) : null,
        course_id: form.courseId ? Number(form.courseId) : null,
        level_id: form.levelId ? Number(form.levelId) : null,
        group_id: form.groupId ? Number(form.groupId) : null,
        source_id: form.sourceId ? Number(form.sourceId) : null,
        comment: form.note,
        operator_id: operatorId,
        // TAHRIRLASHDA lidning HOZIRGI holati (`lidData.status`, server-
        // dan o'qib olingan) yuboriladi — ilgari bu yerda ham har doim
        // `initialStatus ?? LID_STATUS.NEW_ONLINE` ishlatilardi, u esa
        // tahrirlashda doim `undefined` bo'lgani uchun payload doim
        // "Onlayn"ni yozardi: lid drag&drop bilan "O'rnatilmadi"ga
        // o'tkazilgan bo'lsa ham, tahrirlab saqlaganda "Onlayn"ga qaytib
        // qolardi. YANGI lid yaratishda xatti-harakat o'zgarmadi.
        status: isEditMode
          ? (lidData?.status ?? LID_STATUS.NEW_ONLINE)
          : (initialStatus ?? LID_STATUS.NEW_ONLINE),
      };
      activeMutation.mutate(payload as unknown as CreateLidPayload);
    },
    [form, operatorId, activeMutation, initialStatus, isEditMode, lidData, t],
  );

  const handleCancel = useCallback(() => {
    setForm(INITIAL_FORM);
    setErrors({});
    setSubmitted(false);
    onClose();
  }, [onClose]);

  const handlePhoneChange = useCallback((value: string) => {
    setForm((prev) => ({ ...prev, phone: value }));
  }, []);

  return (
    <div
      className="rm-overlay"
      ref={overlayRef}
      onClick={handleOverlayClick}
      aria-modal="true"
      role="dialog"
      aria-labelledby="rm-title"
    >
      <div className="rm-modal">
        <div className="rm-modal__header">
          <h2 className="rm-modal__title" id="rm-title">
            {isEditMode ? t('registrationModal.edit') : t('registrationModal.create')}
          </h2>
          <button
            type="button"
            className="rm-modal__close"
            onClick={onClose}
            aria-label={t('registrationModal.closeModal')}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M1 1l16 16M17 1L1 17"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        <form className="rm-form" onSubmit={handleSubmit} noValidate>
          <div className="rm-form__grid">
            <FormField
              label={t('registrationModal.fields.lastName')}
              required
              error={errors.lastName}
            >
              <div className="rm-input-wrapper">
                <svg
                  className="rm-input__icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="5" r="3" stroke="currentColor" strokeWidth="1.4" />
                  <path
                    d="M2 14c0-3.314 2.686-6 6-6s6 2.686 6 6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  ref={firstFocusRef}
                  type="text"
                  name="lastName"
                  id="lastName"
                  className={`rm-input${errors.lastName ? ' rm-input--error' : ''}`}
                  placeholder={t('registrationModal.placeholders.lastName')}
                  value={form.lastName}
                  onChange={handleInputChange}
                  aria-required="true"
                  aria-invalid={!!errors.lastName}
                />
              </div>
            </FormField>

            <FormField
              label={t('registrationModal.fields.firstName')}
              required
              error={errors.firstName}
            >
              <div className="rm-input-wrapper">
                <svg
                  className="rm-input__icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="5" r="3" stroke="currentColor" strokeWidth="1.4" />
                  <path
                    d="M2 14c0-3.314 2.686-6 6-6s6 2.686 6 6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  type="text"
                  name="firstName"
                  id="firstName"
                  className={`rm-input${errors.firstName ? ' rm-input--error' : ''}`}
                  placeholder={t('registrationModal.placeholders.firstName')}
                  value={form.firstName}
                  onChange={handleInputChange}
                  aria-required="true"
                  aria-invalid={!!errors.firstName}
                />
              </div>
            </FormField>

            <FormField
              label={t('registrationModal.fields.middleName')}
              error={errors.middleName}
            >
              <div className="rm-input-wrapper">
                <svg
                  className="rm-input__icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="5" r="3" stroke="currentColor" strokeWidth="1.4" />
                  <path
                    d="M2 14c0-3.314 2.686-6 6-6s6 2.686 6 6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  type="text"
                  name="middleName"
                  id="middleName"
                  className={`rm-input${errors.middleName ? ' rm-input--error' : ''}`}
                  placeholder={t('registrationModal.placeholders.middleName')}
                  value={form.middleName}
                  onChange={handleInputChange}
                  aria-invalid={!!errors.middleName}
                />
              </div>
            </FormField>

            <FormField
              label={t('registrationModal.fields.birthDate')}
              required
              error={errors.birthDate}
            >
              <div className="rm-select-wrapper">
                <svg
                  className="rm-input__icon rm-input__icon--left"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <rect
                    x="1"
                    y="3"
                    width="14"
                    height="12"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M1 7h14M5 1v4M11 1v4"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <DateInput
                  name="birthDate"
                  id="birthDate"
                  className={`rm-select rm-select--date${errors.birthDate ? ' rm-select--error' : ''}`}
                  value={form.birthDate}
                  onChange={handleInputChange}
                  aria-invalid={!!errors.birthDate}
                />
              </div>
            </FormField>

            <FormField label={t('registrationModal.fields.gender')} required error={errors.gender}>
              <div
                className="rm-gender-group"
                role="group"
                aria-label={t('registrationModal.fields.gender')}
              >
                {(['Erkak', 'Ayol'] as StudentGender[])?.map((g) => (
                  <label
                    key={g}
                    className={`rm-gender-option${form.gender === g ? ' rm-gender-option--active' : ''}`}
                  >
                    <input
                      type="radio"
                      name="gender"
                      value={g}
                      checked={form.gender === g}
                      onChange={() => handleGenderChange(g)}
                      aria-required="true"
                      className="rm-gender-radio"
                    />
                    {g === 'Erkak'
                      ? t('registrationModal.gender.male')
                      : t('registrationModal.gender.female')}
                    <span
                      className={`rm-gender-box${form.gender === g ? ' rm-gender-box--checked' : ''}`}
                      aria-hidden="true"
                    />
                  </label>
                ))}
              </div>
            </FormField>

            <FormField label={t('registrationModal.fields.phone')} required error={errors.phone}>
              <div className="rm-input-wrapper">
                <svg
                  className="rm-input__icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3 2h3l1.5 3.5-1.75 1.25A9.5 9.5 0 009.25 10.25L10.5 8.5 14 10v3c0 .552-.448 1-1 1C5.163 14 2 6.837 2 3c0-.552.448-1 1-1z"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <PhoneInput
                  name="phone"
                  id="phone"
                  className={`rm-input${errors.phone ? ' rm-input--error' : ''}`}
                  value={form.phone}
                  onChange={handlePhoneChange}
                  aria-required="true"
                  aria-invalid={!!errors.phone}
                />
              </div>
            </FormField>

            <FormField
              label={t('registrationModal.fields.branchId')}
              required
              error={errors.branchId}
            >
              <SelectField
                id="branchId"
                name="branchId"
                value={form.branchId}
                onChange={handleBranchChange}
                placeholder={t('registrationModal.placeholders.branchId')}
                options={branches?.map((b) => ({ id: b.id, name: b.label })) ?? []}
                // disabled={!form.districtId}
                required
                error={!!errors.branchId}
              />
            </FormField>

            <FormField
              label={t('registrationModal.fields.courseId')}
              required
              error={errors.courseId}
            >
              <SelectField
                id="courseId"
                name="courseId"
                value={form.courseId}
                onChange={handleCourseChange}
                placeholder={t('registrationModal.placeholders.courseId')}
                options={courses?.map((c) => ({ id: c.id, name: c.label })) ?? []}
                disabled={!form.branchId}
                required
                error={!!errors.courseId}
              />
            </FormField>

            <FormField label={t('registrationModal.fields.levelId')}>
              <SelectField
                id="levelId"
                name="levelId"
                value={form.levelId}
                onChange={handleLevelChange}
                placeholder={t('registrationModal.placeholders.levelId')}
                options={
                  selectedCourse?.levels?.map((l) => ({
                    id: l.id,
                    name: optionLabel(l, lang),
                  })) ?? []
                }
                disabled={!form.courseId}
              />
            </FormField>

            <FormField label={t('registrationModal.fields.groupId')}>
              {form.levelId && filteredGroups.length === 0 ? (
                <div className="rm-no-groups">Mos keladigan guruh mavjud emas</div>
              ) : (
                <SelectField
                  id="groupId"
                  name="groupId"
                  value={form.groupId}
                  onChange={handleInputChange}
                  placeholder={t('registrationModal.placeholders.groupId')}
                  options={filteredGroups.map((g) => {
                    const daysShort = g.days?.map((d) => DAY_MAP[d.toLowerCase()] || d).join('-');
                    const time =
                      g.start_time && g.end_time
                        ? `${g.start_time.slice(0, 5)}-${g.end_time.slice(0, 5)}`
                        : '';
                    const info = [daysShort, time].filter(Boolean).join(' ');
                    return {
                      id: g.id,
                      name: info
                        ? `${getLocalized(g, 'name', lang)} (${info})`
                        : getLocalized(g, 'name', lang),
                    };
                  })}
                  disabled={!form.levelId && !isEditMode}
                />
              )}
            </FormField>

            <FormField
              label={t('registrationModal.fields.regionId')}
              required
              error={errors.regionId}
            >
              <SelectField
                id="regionId"
                name="regionId"
                value={form.regionId}
                onChange={handleRegionChange}
                placeholder={t('registrationModal.placeholders.regionId')}
                options={regions?.map((r) => ({ id: r.id, name: r.label })) ?? []}
                required
                error={!!errors.regionId}
              />
            </FormField>

            <FormField
              label={t('registrationModal.fields.districtId')}
              required
              error={errors.districtId}
            >
              <SelectField
                id="districtId"
                name="districtId"
                value={form.districtId}
                onChange={handleDistrictChange}
                placeholder={t('registrationModal.placeholders.districtId')}
                options={districts?.map((d) => ({ id: d.id, name: d.label })) ?? []}
                disabled={!form.regionId}
                required
                error={!!errors.districtId}
              />
            </FormField>

            <FormField
              label={t('registrationModal.fields.sourceId')}
              required
              error={errors.sourceId}
            >
              <SelectField
                id="sourceId"
                name="sourceId"
                value={form.sourceId}
                onChange={handleInputChange}
                placeholder={t('registrationModal.placeholders.sourceId')}
                options={sources?.map((s) => ({ id: s.id, name: s.label })) ?? []}
                required
                error={!!errors.sourceId}
              />
            </FormField>

            <FormField label={t('registrationModal.fields.noteOptional')}>
              <textarea
                name="note"
                id="note"
                className="rm-textarea"
                value={form.note}
                onChange={handleInputChange}
                rows={3}
              />
            </FormField>
          </div>

          <div className="rm-form__actions">
            <button
              type="submit"
              className="rm-btn rm-btn--submit"
              disabled={activeMutation.isPending || (isEditMode && !initialized)}
            >
              {isEditMode ? t('registrationModal.save') : t('registrationModal.add')}
            </button>
            <button type="button" className="rm-btn rm-btn--cancel" onClick={handleCancel}>
              {t('registrationModal.cancel')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
