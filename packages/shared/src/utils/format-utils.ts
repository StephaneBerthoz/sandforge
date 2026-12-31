/**
 * Locale-aware display formatting utilities.
 *
 * Canonical implementations shared by the extension host and the webview.
 * English shapes are frozen by tests: "2h 14min", "1.2 MB", "02:05"…; the
 * other languages write the same figures with their own decimal mark and units.
 * All functions handle edge cases (NaN, negative, zero) gracefully.
 */

/**
 * Format a number using locale-specific grouping and decimal separators.
 * @param n - The number to format.
 * @param locale - Optional BCP-47 locale string; defaults to the runtime locale.
 * @returns The formatted number string, or '0' for NaN/invalid input.
 */
export function formatNumber(n: number, locale?: string): string {
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat(locale).format(n);
}

/** A unit a figure is written with, by its symbol in English. */
export type FigureUnit = 'day' | 'h' | 'min' | 's' | 'ms' | 'B' | 'KB' | 'MB' | 'GB' | 'TB';

/** The symbols a language writes otherwise than English: French counts in octets. */
const UNIT_SYMBOLS: Readonly<Record<string, Partial<Record<FigureUnit, string>>>> = {
  en: { day: 'd' },
  fr: { day: 'j', B: 'o', KB: 'Ko', MB: 'Mo', GB: 'Go', TB: 'To' },
  de: { day: 'Tg.' },
  es: { day: 'd' },
  pt: { day: 'd' },
  ja: { day: '日', h: '時間', min: '分', s: '秒', ms: 'ミリ秒' },
};

/** A unit alone, as a language writes it beside a field to fill: "MB", "Mo" in French. */
export function unitSymbol(unit: FigureUnit, locale = 'en'): string {
  return UNIT_SYMBOLS[locale.split('-')[0].toLowerCase()]?.[unit] ?? unit;
}

/** The units English writes against their figure: "18.9s", beside "1.2 MB". */
const TIGHT_IN_ENGLISH: ReadonlySet<FigureUnit> = new Set<FigureUnit>([
  'day',
  'h',
  'min',
  's',
  'ms',
]);

/**
 * A figure and its unit as a language writes the two: "18.9s" and "1.2 MB" in
 * English, "18,9 s" and "1,2 Mo" in French, where the space between them does
 * not break at the end of a line.
 * @param n - The figure; what is no finite number is written 0.
 * @param unit - The unit, by its English symbol.
 * @param locale - BCP-47 locale; English by default.
 * @param decimals - How many decimals are written, at least and at most.
 */
export function withUnit(
  n: number,
  unit: FigureUnit,
  locale = 'en',
  { least = 0, most = 1 }: { least?: number; most?: number } = {},
): string {
  const language = locale.split('-')[0].toLowerCase();
  const figure = new Intl.NumberFormat(locale, {
    minimumFractionDigits: least,
    maximumFractionDigits: Math.max(least, most),
  }).format(Number.isFinite(n) ? n : 0);
  const symbol = unitSymbol(unit, locale);
  if (language !== 'en') return `${figure}\u00a0${symbol}`;
  return `${figure}${TIGHT_IN_ENGLISH.has(unit) ? '' : ' '}${symbol}`;
}

/**
 * A percentage as a language writes it, "12.5%" in English and "12,5 %" in
 * French.
 * @param percent - The percentage, 12.5 for 12.5%.
 * @param locale - BCP-47 locale; English by default.
 * @param decimals - How many decimals are written, at least and at most.
 */
export function formatPercent(
  percent: number,
  locale = 'en',
  { least = 0, most = 1 }: { least?: number; most?: number } = {},
): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: least,
    maximumFractionDigits: Math.max(least, most),
  }).format(Number.isFinite(percent) ? percent / 100 : 0);
}

/**
 * Format a duration in milliseconds to a human-readable string.
 * @param ms - Duration in milliseconds.
 * @param locale - BCP-47 locale; English by default.
 * @returns Formatted string like "2h 14min", "45s", "120ms", or "0ms" for invalid values.
 */
export function formatDuration(ms: number, locale = 'en'): string {
  if (!Number.isFinite(ms) || ms <= 0) return withUnit(0, 'ms', locale);

  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1_000);

  if (hours > 0) {
    const said = withUnit(hours, 'h', locale);
    return minutes > 0 ? `${said} ${withUnit(minutes, 'min', locale)}` : said;
  }
  if (minutes > 0) {
    const said = withUnit(minutes, 'min', locale);
    return seconds > 0 ? `${said} ${withUnit(seconds, 's', locale)}` : said;
  }
  if (seconds > 0) {
    return withUnit(seconds, 's', locale);
  }
  return withUnit(ms, 'ms', locale, { most: 0 });
}

/** File size units, each 1024 of the one before. */
const FILE_SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const satisfies readonly FigureUnit[];

/**
 * Format a byte count to a human-readable file size string.
 * @param bytes - Number of bytes.
 * @param locale - BCP-47 locale; English by default.
 * @returns Formatted string like "1.2 MB", or "0 B" for invalid values.
 */
export function formatFileSize(bytes: number, locale = 'en'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return withUnit(0, 'B', locale);

  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    FILE_SIZE_UNITS.length - 1,
  );

  return withUnit(bytes / Math.pow(1024, exponent), FILE_SIZE_UNITS[exponent], locale);
}

/**
 * Format a duration in seconds to a human-readable string.
 * Convenience wrapper around {@link formatDuration} for APIs that report in seconds.
 * @param seconds - Duration in seconds.
 * @param locale - BCP-47 locale; English by default.
 * @returns Formatted string like "2h 14min", "45s", or "0ms".
 */
export function formatDurationSec(seconds: number, locale = 'en'): string {
  return formatDuration(seconds * 1_000, locale);
}

/**
 * A time measured, in seconds and to the tenth: "18.9s" for 18,900 ms.
 * @param ms - Duration in milliseconds.
 * @param locale - BCP-47 locale; English by default.
 */
export function formatSeconds(ms: number, locale = 'en'): string {
  return withUnit(Math.max(0, ms) / 1_000, 's', locale, { least: 1 });
}

/**
 * Format seconds as a compact elapsed-time string in MM:SS format.
 * Useful for stopwatch-style displays during execution.
 * @param totalSeconds - Elapsed time in seconds.
 * @returns Formatted string like "02:05" or "1:30:05" for hours.
 */
export function formatElapsed(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const h = Math.floor(totalSeconds / 3_600);
  const m = Math.floor((totalSeconds % 3_600) / 60);
  const s = Math.floor(totalSeconds % 60);
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Format a size given in megabytes to a human-readable string.
 * @param mb - Size in megabytes.
 * @param locale - BCP-47 locale; English by default.
 * @returns Formatted string like "512 KB", "3.5 MB", or "1.2 GB".
 */
export function formatSizeMB(mb: number, locale = 'en'): string {
  if (!Number.isFinite(mb) || mb < 0) return withUnit(0, 'MB', locale);
  if (mb < 1) return withUnit(mb * 1024, 'KB', locale, { most: 0 });
  if (mb >= 1024) return withUnit(mb / 1024, 'GB', locale, { least: 1 });
  return withUnit(mb, 'MB', locale, { least: 1 });
}

/**
 * The day of an instant at the clock of this machine, `2026-12-30`, as the
 * name of a file carries it: cut from an ISO date, it was the day in UTC, the
 * day before for whoever saves a file in Paris at half past midnight.
 * @param at - The instant; now when absent.
 * @returns `YYYY-MM-DD`, or an empty string for what is no date.
 */
export function localDay(at: Date | string | number = new Date()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
