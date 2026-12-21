import { API } from '../../api/api';

/**
 * Xodim shartnomalari ro'yxatining umumiy kaliti va yuklovchisi (1.9, audit 2.1). Ro'yxat, shartnoma sahifasi,
 * forma va xodimlar sahifasi bitta `['contracts']` keshidan foydalanadi — bir xil kalit, bir xil yuklovchi, shu
 * sabab bir sahifa yuklagan ro'yxat boshqasida qayta so'ralmaydi. Backendda `GET /contracts/{id}` yo'q — to'liq
 * yechim B-11.
 */
export const CONTRACTS_QUERY_KEY = ['contracts'];

/** `GET /contracts` — javob massiv yoki `{ data: [...] }` bo'lishi mumkin. */
export async function fetchContracts() {
  const { data } = await API.get('/contracts');
  return Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
}
