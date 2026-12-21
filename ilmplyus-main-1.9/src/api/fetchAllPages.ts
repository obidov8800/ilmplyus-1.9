import axios from 'axios';
import i18next from 'i18next';
import { API } from './api';
import { safeList, safeLastPage, type RawList } from './normalize';
import { notifyWarning } from '../utils/notify';

/** Bir vaqtda ketadigan sahifa so'rovlari (1.9, audit 2.2): ilgari 49 tagacha birdaniga ketardi. */
/**
 * Bir vaqtda nechta sahifa so'raladi. 6 — brauzerning bitta saytga bir vaqtdagi ulanishlar chegarasi (HTTP/1.1): 100
 * tadan 7 sahifali ro'yxat (o'quvchilar, shartnomalar) 1-sahifadan keyin BIR to'lqinda keladi (5 da ikki to'lqin edi).
 */
const PAGE_CONCURRENCY = 6;
/** Himoya: juda ko'p sahifa bo'lsa ham shundan oshirmaymiz — yetsa foydalanuvchi ogohlantiriladi. */
const MAX_PAGES = 50;
/** Vaqtincha xato (javob kelmadi, 502/503/504) bo'lgan sahifa shuncha marta qayta so'raladi. */
const PAGE_RETRIES = 2;

const isTransientError = (error: unknown): boolean => {
  if (!axios.isAxiosError(error) || error.code === 'ERR_CANCELED') return false;
  const status = error.response?.status;
  return status === undefined || status === 502 || status === 503 || status === 504;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Chegaraga yetgan ro'yxat haqida bir marta ogohlantiramiz (har so'rovda emas). */
const truncatedWarned = new Set<string>();

/** Oldindan (jim) so'raladigan sahifalar: xato bo'lsa toast chiqmaydi — kerak bo'lsa oddiy so'rov bilan qayta olinadi. */
const QUIET = { skip403Toast: true, silentError: true } as object;

/**
 * Har ro'yxat (url + parametrlar) oldingi safar necha sahifa bo'lgani — brauzerda saqlanadi. Ma'lum bo'lsa 2..N
 * sahifalar 1-sahifani KUTMASDAN u bilan birga so'raladi: o'quvchilar / shartnomalar (7 sahifa) ikki to'lqinda emas,
 * bittada keladi. Natija baribir 1-sahifadagi `last_page` bo'yicha yig'iladi: ortiqcha oldindan so'ralgan sahifa
 * tashlab yuboriladi, yetmagani keyin so'raladi — ma'lumot avvalgidek to'liq va tartibli.
 */
const PAGE_HINTS_STORAGE = 'ilmplyus.pageHints';
const MAX_PAGE_HINTS = 100;
const pageHints = ((): Map<string, number> => {
  try {
    const saved = JSON.parse(localStorage.getItem(PAGE_HINTS_STORAGE) ?? '{}') as Record<string, unknown>;
    return new Map(
      Object.entries(saved).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === 'number' && Number.isInteger(entry[1]) && entry[1] > 1 && entry[1] <= MAX_PAGES,
      ),
    );
  } catch {
    return new Map();
  }
})();

const pageHintKey = (url: string, params: Record<string, unknown>) =>
  `${url}?${JSON.stringify(Object.keys(params).sort().map((key) => [key, params[key]]))}`;

function rememberPageCount(key: string, lastPage: number): void {
  const count = Math.min(lastPage, MAX_PAGES);
  if (pageHints.get(key) === count || (count <= 1 && !pageHints.has(key))) return;
  pageHints.delete(key);
  if (count > 1) pageHints.set(key, count);
  while (pageHints.size > MAX_PAGE_HINTS) pageHints.delete(pageHints.keys().next().value as string);
  try {
    localStorage.setItem(PAGE_HINTS_STORAGE, JSON.stringify(Object.fromEntries(pageHints)));
  } catch {
    // Saqlab bo'lmasa (xotira to'la / yopiq rejim) — faqat shu seans davomida eslab qolinadi.
  }
}

/** Bir vaqtda ko'pi bilan `max` ta vazifa; qolganlari navbatda (tartib bilan) kutadi. */
function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <R>(task: () => Promise<R>): Promise<R> => {
    if (active < max) active += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      // Bo'shagan joy navbatdagiga o'tadi (hisob o'zgarmaydi); navbat bo'sh bo'lsa — joy bo'shaydi.
      const nextTask = waiting.shift();
      if (nextTask) nextTask();
      else active -= 1;
    }
  };
}

/**
 * Sahifalangan endpointning BARCHA sahifalarini olib, bitta massivga birlashtiradi.
 *
 * Nega kerak: bir qancha jadval sahifalari serverdan faqat BITTA sahifani olib,
 * keyin `.filter()` bilan o'sha 10-15 qatorni qidirar/filtrlar edi — natijada
 * 2-sahifadagi yozuv filtrga umuman tushmasdi va pastdagi "Jami: N" server
 * jami bilan mos kelmasdi. Endi butun ro'yxat bir marta olinadi, filtrlash va
 * sahifalash klient tomonda bajariladi.
 *
 * Ishlashi: 1-sahifa olinadi, `last_page` o'qiladi; agar >1 bo'lsa qolgan
 * sahifalar navbat bilan (bir vaqtda 6 tadan) yuklanadi; oldingi safar
 * necha sahifa bo'lgani ma'lum bo'lsa — 1-sahifa bilan birga. Endpoint katta `per_page` ni qo'llasa —
 * `last_page` 1 bo'lib bitta so'rov ketadi; qo'llamasa — har sahifa alohida.
 */
export async function fetchAllPages<T>(
  url: string,
  params: Record<string, unknown> = {},
): Promise<T[]> {
  // `per_page` katta beriladi: endpoint qo'llasa — bitta so'rovda hammasi keladi
  // (`last_page` = 1). Qo'llamasa — pastda sahifama-sahifa yig'ib olamiz.
  const withSize = { per_page: 100, ...params };

  const hintKey = pageHintKey(url, withSize);

  const getPage = async (page: number, quiet = false): Promise<T[]> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const { data } = await API.get(url, { params: { ...withSize, page }, ...(quiet ? QUIET : {}) });
        return safeList<T>(data as RawList<T>);
      } catch (error) {
        // Bitta sahifa vaqtincha yiqilsa butun ro'yxat yiqilmasin — o'sha sahifa qayta so'raladi.
        if (attempt >= PAGE_RETRIES || !isTransientError(error)) throw error;
        await wait(500 * (attempt + 1));
      }
    }
  };

  // 1-sahifa birinchi bo'lib yuboriladi; navbat (bir vaqtda ko'pi bilan PAGE_CONCURRENCY ta) faqat qolgan sahifalar uchun.
  const firstRequest = API.get(url, { params: { ...withSize, page: 1 } });
  const slot = createLimiter(PAGE_CONCURRENCY);
  const early = new Map<number, Promise<T[]>>();
  const guessed = Math.min(pageHints.get(hintKey) ?? 1, MAX_PAGES);
  for (let page = 2; page <= guessed; page += 1) {
    const request = slot(() => getPage(page, true));
    // Keraksiz bo'lib chiqsa xatosi e'tiborsiz; kerak bo'lsa pastda oddiy so'rov bilan qayta olinadi.
    request.catch(() => undefined);
    early.set(page, request);
  }

  const firstRaw = (await firstRequest).data as RawList<T>;
  const firstList = safeList<T>(firstRaw);
  const lastPage = safeLastPage(firstRaw, 1);
  rememberPageCount(hintKey, lastPage);
  if (lastPage <= 1) return firstList;

  const capped = Math.min(lastPage, MAX_PAGES);
  const pages = Array.from({ length: capped - 1 }, (_, i) => i + 2);
  // Tartib saqlanadi: oldindan so'ralgani tayyor bo'lsa — o'sha (xato bo'lsa qayta), bo'lmasa — navbat bilan.
  const rest = await Promise.all(
    pages.map((page) => {
      const request = early.get(page);
      return request ? request.catch(() => slot(() => getPage(page))) : slot(() => getPage(page));
    }),
  );

  const all = [firstList, ...rest].flat();
  if (lastPage > MAX_PAGES && !truncatedWarned.has(url)) {
    // Ilgari ro'yxat jimgina kesilardi — qolgan yozuvlar borligini foydalanuvchi bilmasdi (1.9, audit 2.2).
    truncatedWarned.add(url);
    notifyWarning(i18next.t('common.listTruncated', { count: all.length }));
  }
  return all;
}
