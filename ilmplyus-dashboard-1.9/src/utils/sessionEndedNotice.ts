import { notifications } from '@mantine/notifications';

/**
 * «Sessiya muddati tugadi» xabari. Ilgari sessiya tugaganda (6 soatlik taymer, muddati o'tgan token yoki server
 * 401 qaytarganda) foydalanuvchi hech qanday xabarsiz kirish sahifasiga otilardi va nima bo'lganini tushunmasdi.
 * Endi sababi yoziladi. Bir nechta joydan (taymer, so'rov interceptori, 401) bir vaqtda chaqirilsa ham bitta
 * xabar chiqadi — `id` bir xil. Matn User ilovasidagi (`api/api.ts`, 401) xabar bilan bir xil (1.9, audit 3.19).
 */
export function showSessionEndedNotice(): void {
  notifications.show({
    id: 'session-expired-notification',
    title: 'Sessiya muddati tugadi',
    message: 'Xavfsizlik uchun seans yopildi. Iltimos, qaytadan tizimga kiring.',
    color: 'yellow',
    autoClose: 6000,
  });
}
