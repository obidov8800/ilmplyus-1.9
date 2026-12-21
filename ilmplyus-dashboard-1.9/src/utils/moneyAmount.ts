import { groupDigits } from './formatNumber';

/**
 * Pul summasi maydonlari uchun umumiy o'qish va tekshirish (moliya, qarzlar, to'lovlar).
 *
 * Ilgari har bir forma summani `Number(value.replace(/\s/g, ''))` bilan o'qirdi:
 * «500.000» deb yozilsa 500 so'm bo'lib ketardi (nuqta kasr deb o'qilardi), manfiy
 * son ham o'tib ketardi. Endi bitta qoida (1.9, audit 3.17):
 *   - bo'sh joylar (oddiy va uzilmas) olib tashlanadi: «500 000» → 500000;
 *   - nuqta yoki vergul keyin aynan 3 ta raqam guruhi bo'lsa — minglik ajratkich:
 *     «500.000», «1,500,000» → 500000, 1500000;
 *   - oxirgi ajratkichdan keyin 1–2 raqam bo'lsa — tiyin (kasr): «1500,50» → 1500.5;
 *   - minus, harf yoki boshqa shakl («12.3456», «500.») — noto'g'ri, `null` qaytadi.
 */

/** Maydonga faqat raqam, bo'sh joy, nuqta va vergul yoziladi — minus va harflar kiritilmaydi. */
export function sanitizeMoneyInput(value: string): string {
  return value.replace(/[^\d\s.,]/g, '');
}

/**
 * Matndan summa: to'g'ri bo'lsa son (0 ham), bo'sh yoki noto'g'ri bo'lsa `null`.
 * Manfiy son hech qachon qaytmaydi.
 */
export function parseMoneyAmount(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const s = value.replace(/\s/g, '');
  if (s === '' || !/^\d[\d.,]*$/.test(s)) return null;

  let intPart = s;
  let fraction = '';
  const decimal = /^(.*?)[.,](\d{1,2})$/.exec(s);
  if (decimal) {
    intPart = decimal[1];
    fraction = decimal[2];
  }
  // Butun qismdagi ajratkichlar faqat minglik guruhlar bo'lishi mumkin.
  if (/[.,]/.test(intPart) && !/^\d{1,3}([.,]\d{3})+$/.test(intPart)) return null;
  if (intPart === '') return null;

  const n = Number(`${intPart.replace(/[.,]/g, '')}${fraction ? `.${fraction}` : ''}`);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Maydonga nimadir yozilgan, lekin uni summa sifatida o'qib bo'lmaydi. */
export function isMoneyInputInvalid(value: string): boolean {
  return value.trim() !== '' && parseMoneyAmount(value) === null;
}

/** Maydondan chiqilganda ko'rinish: «500.000» → «500 000». Noto'g'ri matn o'zgarmaydi. */
export function formatMoneyInput(value: string): string {
  const n = parseMoneyAmount(value);
  return n === null ? value : groupDigits(n, 2, ' ');
}
