import { useMemo, useState } from 'react';
import { toTashkentDate } from '@/utils/date';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import Logo from '@/assets/images/logo-main-blue.svg';
import { getLocalized } from '@/utils/getLocalized';
import type { CoursesFilterState } from '@/types/course.types';

import {
  fetchAllCoursePrices,
  buildPriceListSections,
  downloadPriceListPdf,
  formatUzDate,
} from './priceList';

import './priceListPage.css';

export default function PriceListPage() {
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state as
    | { branchId?: number | null; filters?: Partial<CoursesFilterState> }
    | null;
  const selectedBranchId = locationState?.branchId ?? null;
  const filters = locationState?.filters ?? {};

  const [loading, setLoading] = useState(false);

  const { data: allRows = [], isLoading } = useQuery({
    queryKey: ['course_prices', 'all'],
    queryFn: fetchAllCoursePrices,
  });

  const sections = useMemo(() => {
    const filteredRows = allRows.filter((row) => {
      if (
        filters.courseName &&
        !getLocalized(row.course, 'name', i18n.language)
          .toLowerCase()
          .includes(filters.courseName.trim().toLowerCase())
      ) {
        return false;
      }

      if (
        filters.levelName &&
        !getLocalized(row.level, 'name', i18n.language)
          .toLowerCase()
          .includes(filters.levelName.trim().toLowerCase())
      ) {
        return false;
      }

      if (selectedBranchId != null && row.branch_id !== selectedBranchId) return false;
      if (
        selectedBranchId == null &&
        filters.branchName &&
        !getLocalized(row.branch, 'name', i18n.language)
          .toLowerCase()
          .includes(filters.branchName.trim().toLowerCase())
      ) {
        return false;
      }

      // Sana oralig'i Toshkent kuni bo'yicha (UTC yarim tuni emas).
      const createdDay = toTashkentDate(row.created_at);
      if (filters.dateFrom && createdDay < filters.dateFrom) return false;
      if (filters.dateTo && (createdDay === '' || createdDay > filters.dateTo)) return false;

      return true;
    });

    return buildPriceListSections(filteredRows, i18n.language);
  }, [allRows, filters, i18n.language, selectedBranchId]);
  const visibleSections = useMemo(
    () => sections.filter((section) => selectedBranchId == null || section.branchId === selectedBranchId),
    [sections, selectedBranchId],
  );

  const dateText = useMemo(() => formatUzDate(new Date()), []);

  const handleDownload = async () => {
    try {
      setLoading(true);
      await downloadPriceListPdf(
        visibleSections,
        `PriceList-${new Date().toISOString().slice(0, 10)}.pdf`,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="price-page">
      <div className="price-paper">
        <div className="price-top-line" />

        <div className="price-header">
          <img src={Logo} className="price-logo" alt="" />

          <div className="price-approve">
            <h3>"TASDIQLAYMAN"</h3>
            <p>"ILM PLYUS O'QUV" NTM</p>
            <strong>M.O'_____ G.B.Abdukarimova</strong> <br />
            <span>{new Date().toLocaleDateString('uz-UZ')}</span>
          </div>
        </div>

        <div className="price-divider" />

        <h1>
          "ILM PLYUS O'QUV" <br />
          NODAVLAT TA'LIM MUASSASASI <br />
          YANGI NARXNOMA
        </h1>

        {isLoading ? (
          <p className="price-empty">Yuklanmoqda...</p>
        ) : visibleSections.length ? (
          visibleSections.map((section) => (
            <section className="price-branch-section" key={section.branchId}>
              <h2>"{section.branchName}"</h2>
              <table>
                <thead>
                  <tr>
                    <th>№</th>
                    <th>KURS NOMI</th>
                    <th>DARAJASI</th>
                    <th>NARXI</th>
                  </tr>
                </thead>

                <tbody>
                  {section.rows.map((item, index) => (
                    <tr key={`${section.branchId}-${index}`}>
                      <td>{index + 1}</td>
                      <td>{item.courseName}</td>
                      <td>{item.level}</td>
                      <td className="price-color">{item.price} so'm</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))
        ) : (
          <p className="price-empty">Tasdiqlangan kurs narxlari topilmadi.</p>
        )}

        <div className="price-footer">Narxlar {dateText} holatiga ko'ra</div>
      </div>

      <div className="price-actions">
        <button
          className="download-btn"
          disabled={loading || isLoading || !visibleSections.length}
          onClick={handleDownload}
        >
          {loading ? 'Yuklanmoqda...' : 'PDF yuklash'}
        </button>

        <button className="back-btn" onClick={() => navigate(-1)}>
          Orqaga
        </button>
      </div>
    </div>
  );
}
