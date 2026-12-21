import axios from 'axios';
import { API_BASE_URL } from './baseUrl';

export const publicAPI = axios.create({
  baseURL: API_BASE_URL,
  // Ilgari chegara yo'q edi — server javob bermasa (masalan SMS havolasi) sahifa cheksiz kutardi (1.9, audit 2.2).
  // (`api.ts` dagi DEFAULT_REQUEST_TIMEOUT bilan bir xil; bu fayl yengil qolishi uchun import qilinmaydi.)
  timeout: 30 * 1000,
  headers: {
    'Content-Type': 'application/json',
    // `Accept: application/json` shart — batafsili `api.ts`dagi izohga
    // qarang (bo'lmasa backend JSON xato o'rniga HTML redirect qaytaradi).
    Accept: 'application/json',
  },
});
