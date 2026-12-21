import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchAllLids, fetchLidById, matchesLidSearch } from '@/pages/lid/lid.service';
import type { Lid } from '@/types/lid.types';

/** Natijalar ro'yxati juda uzun bo'lib ketmasligi uchun. */
const MAX_RESULTS = 20;

/**
 * Lid qidiruvi.
 *
 * Ilgari `/lids?search=` ga tayanardi — lekin backend `search` parametrini E'TIBORSIZ qoldiradi
 * (`LIDService::list` faqat `status` ni qo'llaydi), natijada nima yozilsa ham har doim eng oxirgi
 * 10 ta lid chiqardi va kerakli lidni topib bo'lmasdi. Endi barcha lidlar bir marta yuklanadi
 * (kesh 2 daqiqa) va ism/familiya/telefon/ID bo'yicha mahalliy filtrlanadi.
 * Raqam kiritilsa va shu ID li lid ro'yxatda bo'lmasa — `/lids/{id}` dan ham tekshiriladi.
 */
export function useLidSearch(term: string, enabled: boolean) {
  const [debouncedTerm, setDebouncedTerm] = useState(term);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedTerm(term), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const trimmed = debouncedTerm.trim();

  const { data: allLids, isFetching } = useQuery({
    queryKey: ['lids-all-search'],
    queryFn: () => fetchAllLids().catch(() => [] as Lid[]),
    enabled,
    staleTime: 2 * 60 * 1000,
  });

  const localResults = useMemo(() => {
    const list = allLids ?? [];
    if (!trimmed) return list.slice(0, MAX_RESULTS);
    if (/^\d+$/.test(trimmed)) {
      const exact = list.filter((l) => String(l.id) === trimmed);
      if (exact.length) return exact;
    }
    return list.filter((l) => matchesLidSearch(l, trimmed)).slice(0, MAX_RESULTS);
  }, [allLids, trimmed]);

  // ID bo'yicha qidiruv: ro'yxatda topilmasa (masalan arxivdagi yoki boshqa holatdagi lid) — to'g'ridan-to'g'ri so'raymiz.
  const isIdTerm = /^\d+$/.test(trimmed);
  const needsById = enabled && isIdTerm && allLids !== undefined && localResults.length === 0;
  const { data: byId, isFetching: isFetchingById } = useQuery({
    queryKey: ['lid-by-id', trimmed],
    queryFn: () => fetchLidById(Number(trimmed)).catch(() => null),
    enabled: needsById,
  });

  const results = needsById ? (byId ? [byId] : []) : localResults;

  // Debounce oynasi ham "qidirilmoqda" hisoblanadi — notFound miltillamasligi uchun
  const isSearching = enabled && (term.trim() !== trimmed || isFetching || (needsById && isFetchingById));

  return { results, isSearching };
}
