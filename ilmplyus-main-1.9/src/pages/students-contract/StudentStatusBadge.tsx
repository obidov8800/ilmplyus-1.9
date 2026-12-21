import { useTranslation } from 'react-i18next';
import { formatDate } from '@/utils/date';
import { type StudentStatus } from '@/pages/students/api';
import { type StudentStatusInfo } from './studentStatus';

/* O'quvchi holati belgisi — «O'quvchilar» sahifasidagi bilan bir xil ranglar (umumiy `.badge`, primitives.css). */
const STATUS_BADGE: Record<StudentStatus, string> = {
  active: 'badge-success',
  frozen: 'badge-info',
  dropped: 'badge-danger',
  graduated: 'sc-badge--graduated',
};

interface Props {
  info: StudentStatusInfo | null;
  /** `inline` — sana belgining yonida (sarlavha chiplari), aks holda ostida (jadval katagi). */
  inline?: boolean;
}

export default function StudentStatusBadge({ info, inline }: Props) {
  const { t } = useTranslation();
  if (!info) return <span className="sc-student-status-none">—</span>;
  return (
    <span className={`sc-student-status${inline ? ' sc-student-status--inline' : ''}`}>
      <span className={`badge ${STATUS_BADGE[info.status]}`}>{t(`students.statuses.${info.status}`)}</span>
      {info.frozenFrom && (
        <span className="sc-student-status__date">{t('students.frozenSince', { date: formatDate(info.frozenFrom) })}</span>
      )}
    </span>
  );
}
