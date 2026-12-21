import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useDebouncedValue } from '@mantine/hooks';
import { fetchAllLidsList, fetchLidById, matchesLidSearch } from '@/pages/lid/lid.service';
import type { Lid } from '@/types/lid.types';

/** Natijalar ro'yxati juda uzun bo'lib ketmasligi uchun. */
const MAX_RESULTS = 20;

/**
 * Lid tanlovi uchun qidiruv — xodim ilovasidagi `students-contract/useLidSearch.ts` dan ko'chirilgan (1.9, audit 2.1).
 *
 * Backend `/lids?search=` ni qo'llamaydi (faqat `status`), shuning uchun qidiruv mahalliy: barcha lidlar bir marta
 * yuklanadi va ism/familiya/telefon/ID bo'yicha filtrlanadi. Farqi — ro'yxat endi forma ochilishi bilan emas, faqat
 * tanlov ochilganda (`enabled`) so'raladi va hamma joyda bitta kesh: Lidlar sahifasining `['lids', 'all']` kaliti
 * (o'sha `fetchAllLidsList`). Ilgari har forma/oyna o'z kalitida (`lids-all`, `lids`, `['lids', 1, 1000]`) hammasini
 * qayta yuklardi. Raqam kiritilsa va shu ID li lid ro'yxatda bo'lmasa — `/lids/{id}` dan ham tekshiriladi.
 *
 * `lids` — yuklangan to'liq ro'yxat (aniq ID yozilganda darhol tanlash uchun), `undefined` — hali kelmagan.
 */
export function useLidSearch(term: string, enabled: boolean, limit = MAX_RESULTS) {
  const [debouncedTerm] = useDebouncedValue(term, 300);
  const trimmed = debouncedTerm.trim();

  const {
    data: allLids,
    isFetching,
    isError,
    refetch,
  } = useQuery<Lid[]>({
    queryKey: ['lids', 'all'],
    queryFn: fetchAllLidsList,
    enabled,
    staleTime: 2 * 60 * 1000,
  });

  const localResults = useMemo(() => {
    const list = allLids ?? [];
    if (!trimmed) return list.slice(0, limit);
    if (/^\d+$/.test(trimmed)) {
      const exact = list.filter((l) => String(l.id) === trimmed);
      if (exact.length) return exact;
    }
    return list.filter((l) => matchesLidSearch(l, trimmed)).slice(0, limit);
  }, [allLids, trimmed, limit]);

  // ID bo'yicha qidiruv: ro'yxatda topilmasa (masalan boshqa holatdagi lid) — to'g'ridan-to'g'ri so'raymiz.
  const isIdTerm = /^\d+$/.test(trimmed);
  const needsById = enabled && isIdTerm && allLids !== undefined && localResults.length === 0;
  const { data: byId, isFetching: isFetchingById } = useQuery({
    queryKey: ['lids', 'by-id', trimmed],
    queryFn: () => fetchLidById(Number(trimmed)).catch(() => null),
    enabled: needsById,
  });

  const results = needsById ? (byId ? [byId] : []) : localResults;

  // Debounce oynasi ham «qidirilmoqda» hisoblanadi — «topilmadi» miltillamasligi uchun.
  const isSearching =
    enabled && (term.trim() !== trimmed || (isFetching && !allLids) || (needsById && isFetchingById));

  return {
    results,
    lids: allLids,
    isSearching,
    /** Ro'yxat yuklanmadi — tanlovda «Qayta urinish» chiqarish uchun. */
    isError: enabled && isError && !allLids,
    retry: () => void refetch(),
  };
}
