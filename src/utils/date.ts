// Fechas sin ambigüedad: ES «11 feb 2026», EN «Feb 11, 2026»
export function formatDate(date: Date | string, locale: string): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "es" ? "es-ES" : "en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}
