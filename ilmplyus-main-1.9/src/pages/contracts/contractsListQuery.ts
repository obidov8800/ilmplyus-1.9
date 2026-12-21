import { API } from '@/api/api';

/**
 * Xodim shartnomalari ro'yxati — YAGONA kalit va so'rov (1.9, audit 2.1).
 *
 * Backendda `GET /contracts/{id}` yo'q (B-11), shuning uchun ro'yxat sahifasi, shartnoma sahifasi va tahrirlash
 * formasi bitta to'liq ro'yxatdan foydalanadi. Ilgari har biri `/contracts` ni o'zicha (har xil shaklda) so'rardi —
 * endi kalit ham, so'rov ham bitta: ro'yxat ochilgan bo'lsa, shartnoma sahifasi keshdan darhol chiqadi.
 *
 * `main.tsx` dagi `HEAVY_LIST_KEYS` ga `['contracts']` qo'shilmagan (shu bosh kalit ostida tahrirlash formasi ham bor),
 * shuning uchun 5 daqiqalik kesh (`SHARED_LIST_STALE`) faqat ro'yxat va shartnoma sahifasining o'z so'roviga beriladi.
 */
export const CONTRACTS_KEY = ['contracts'] as const;

/** `GET /contracts` — javob massiv yoki `{ data: [...] }` bo'lishi mumkin, doim massiv qaytadi. */
export async function fetchContractsList() {
  const { data } = await API.get('/contracts');
  return Array.isArray(data) ? data : (data?.data ?? []);
}
