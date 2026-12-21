/**
 * LOKAL O'RINBOSAR — asl `_shared/backend.ts` bu kompyuterda yo'q edi (u `D:\ilmplyus\_shared\` da turadi).
 * Ikkala loyihaning `vite.config.ts` fayli `loadBackend()` ni shu yerdan import qiladi; busiz dev server
 * umuman ishga tushmaydi. Asl fayl qo'lga kirsa, shu faylni o'sha bilan almashtiring.
 *
 * Joylashuv asl tuzilma bilan bir xil:
 *   <loyiha>/backend.env        — BACKEND_URL=https://...
 *   <loyiha>/_shared/backend.ts — shu fayl
 *   <loyiha>/vite.config.ts
 */
import fs from 'node:fs';
import path from 'node:path';

interface ProxyRule {
  target: string;
  changeOrigin: boolean;
  secure: boolean;
}

export interface Backend {
  /** `backend.env` ning to'liq yo'li — dev server uni kuzatadi. */
  file: string;
  /** Backend manzili, oxiridagi `/` siz (masalan `https://api.ilmplyus.uz`). */
  url: string;
  /** Vite dev proksi qoidalari: `/api` va `/storage` → backend. */
  proxy: Record<string, ProxyRule>;
  isBackendFile: (file: string) => boolean;
  /** Build: `dist/.htaccess` dagi `__BACKEND_URL__` o'rin belgisini haqiqiy manzil bilan almashtiradi. */
  stamp: (outDir: string) => void;
}

const normalizePath = (p: string) => {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

function readBackendUrl(file: string): string {
  if (!fs.existsSync(file)) {
    throw new Error(`[backend] ${file} topilmadi — ichida BACKEND_URL=https://... bo'lgan fayl kerak.`);
  }
  const match = /^\s*BACKEND_URL\s*=\s*(.+?)\s*$/m.exec(fs.readFileSync(file, 'utf8'));
  const url = match?.[1]?.replace(/^['"]|['"]$/g, '').replace(/\/+$/, '');
  if (!url || !/^https?:\/\//.test(url)) {
    throw new Error(`[backend] ${file}: BACKEND_URL topilmadi yoki noto'g'ri (https://... bo'lishi kerak).`);
  }
  return url;
}

export function loadBackend(projectDir: string): Backend {
  const file = path.resolve(projectDir, 'backend.env');
  const url = readBackendUrl(file);
  const rule: ProxyRule = { target: url, changeOrigin: true, secure: true };

  return {
    file,
    url,
    proxy: { '/api': { ...rule }, '/storage': { ...rule } },
    isBackendFile: (changed) => normalizePath(changed) === normalizePath(file),
    stamp(outDir) {
      const htaccess = path.join(outDir, '.htaccess');
      if (!fs.existsSync(htaccess)) return;
      const text = fs.readFileSync(htaccess, 'utf8');
      fs.writeFileSync(htaccess, text.split('__BACKEND_URL__').join(url));
    },
  };
}
