import type { Lang } from './i18n';

const pad = (n: number) => String(n).padStart(2, '0');

/** Seconds as the driver reads them: "4:20" under an hour, else "1 soat 05 daq". */
export function duration(sec: number, lang: Lang): string {
  const s = Math.max(0, Math.round(Math.abs(sec)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return lang === 'uz' ? `${h} soat ${pad(m)} daq` : `${h} h ${pad(m)} min`;
  return `${m}:${pad(s % 60)}`;
}

/** A long span in words: "7 daq", "1 soat 5 daq", "45 s". */
export function span(sec: number, lang: Lang): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (s < 60) return lang === 'uz' ? `${s} s` : `${s} s`;
  if (h === 0) return lang === 'uz' ? `${m} daq` : `${m} min`;
  return lang === 'uz' ? `${h} soat ${m} daq` : `${h} h ${m} min`;
}

export const km = (m: number) => (m / 1000).toFixed(m < 10000 ? 1 : 0);
export const kwh = (v: number | null | undefined) => (v == null ? '–' : v < 100 ? v.toFixed(1) : v.toFixed(0));

/** Unix seconds as Tashkent wall time "22:07" (the line runs on UTC+5). */
export function hhmm(t: number | null | undefined): string {
  if (t == null) return '–';
  const d = new Date((t + 5 * 3600) * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

const MONTHS = {
  uz: ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avg', 'sen', 'okt', 'noy', 'dek'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

/** "16-dek" / "16 Dec", Tashkent date. */
export function day(t: number | null | undefined, lang: Lang): string {
  if (t == null) return '';
  const d = new Date((t + 5 * 3600) * 1000);
  return lang === 'uz' ? `${d.getUTCDate()}-${MONTHS.uz[d.getUTCMonth()]}` : `${d.getUTCDate()} ${MONTHS.en[d.getUTCMonth()]}`;
}
