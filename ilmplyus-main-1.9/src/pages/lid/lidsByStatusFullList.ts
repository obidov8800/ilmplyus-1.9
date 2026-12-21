import type { Lid } from '@/types/lid.types';
import { fetchLidsByStatus } from './lid.service';

/** Bitta so'rovda so'raladigan eng katta yozuvlar soni va himoya chegarasi — `fetchAllLidsByStatus` bilan bir xil. */
const PAGE_SIZE = 1000;
const MAX_PAGES = 5;

/**
 * Berilgan holatdagi BARCHA lidlar (qidiruv/filtr uchun) — `lid.service.ts` dagi `fetchAllLidsByStatus` bilan bir xil,
 * lekin so'rov xatosini YASHIRMAYDI. U xatoni `catch` bilan yutib bo'sh ro'yxat qaytaradi — server javob bermasa
 * ustunda «Natija topilmadi» / «Lidlar topilmadi» chiqardi va bu kesh 1 daqiqa «haqiqiy» bo'lib turardi. Endi xato
 * so'rov holatiga o'tadi va «Qayta urinish» ko'rsatiladi (1.9, audit 2.6).
 */
export async function fetchAllLidsByStatusStrict(status: number): Promise<Lid[]> {
  const all: Lid[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetchLidsByStatus({ status, page, per_page: PAGE_SIZE });
    const chunk = res?.data ?? [];
    all.push(...chunk);
    if (chunk.length < PAGE_SIZE) break;
  }
  return all;
}
