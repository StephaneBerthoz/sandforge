/**
 * Locale-aware formatting utilities for numbers, dates, currencies,
 * durations, file sizes, and relative time, and the order words sort in.
 * All functions handle edge cases (NaN, negative, zero) gracefully.
 *
 * The numeric/duration/file-size formatters are those of `@sandforge/shared`
 * (single source of truth shared with the extension host), wrapped so their
 * locale defaults to the interface language: a size read "792.7 KB" in French
 * beside a sentence that counts in Ko. The date/currency/relative-time helpers
 * below are webview-only (Intl + i18n shaped for the UI).
 */
import {
  formatDuration as formatDurationIn,
  formatDurationSec as formatDurationSecIn,
  formatFileSize as formatFileSizeIn,
  formatNumber as formatNumberIn,
  formatPercent as formatPercentIn,
  formatSeconds as formatSecondsIn,
  formatSizeMB as formatSizeMBIn,
  unitSymbol as unitSymbolIn,
  withUnit as withUnitIn,
  type FigureUnit,
} from '@sandforge/shared';
import { format } from 'date-fns';
// The i18next singleton, not `../i18n`: that module initialises it for React
// and the panel imports it once at boot. Reading the instance is all this
// needs, and a test that mocks react-i18next can still import a formatter.
import i18n from 'i18next';

export { formatElapsed } from '@sandforge/shared';

/** A figure and its unit, "3.5 GB", as the interface language writes the two. */
export function withUnit(
  n: number,
  unit: FigureUnit,
  decimals: { least?: number; most?: number } = {},
  locale: string = uiLocale(),
): string {
  return withUnitIn(n, unit, locale, decimals);
}

/** A unit alone, beside the field its figure is typed in, in the interface language. */
export function unitSymbol(unit: FigureUnit, locale: string = uiLocale()): string {
  return unitSymbolIn(unit, locale);
}

/** A duration in milliseconds, "2h 14min", in the interface language. */
export function formatDuration(ms: number, locale: string = uiLocale()): string {
  return formatDurationIn(ms, locale);
}

/** A duration in seconds, "2h 14min", in the interface language. */
export function formatDurationSec(seconds: number, locale: string = uiLocale()): string {
  return formatDurationSecIn(seconds, locale);
}

/** A time measured in milliseconds, "18.9s", in the interface language. */
export function formatSeconds(ms: number, locale: string = uiLocale()): string {
  return formatSecondsIn(ms, locale);
}

/** A size in bytes, "792.7 KB", in the interface language: "792,7 Ko" in French. */
export function formatFileSize(bytes: number, locale: string = uiLocale()): string {
  return formatFileSizeIn(bytes, locale);
}

/** A size in megabytes, "3.5 MB", in the interface language. */
export function formatSizeMB(mb: number, locale: string = uiLocale()): string {
  return formatSizeMBIn(mb, locale);
}

/** A percentage to the unit, 83 for "83%", or to `most` decimals, in the interface language. */
export function formatPercent(percent: number, most = 0, locale: string = uiLocale()): string {
  return formatPercentIn(percent, locale, { most });
}

/**
 * An estimated duration in seconds, to the nearest second: "11s" for 10.6.
 *
 * `formatDurationSec` cuts the seconds it does not say and writes what falls
 * under one in milliseconds, which suits a time measured. An estimate said
 * "10s" for 10.6 s and "400ms" for a wave of 0.4 s, a precision it never had;
 * and a plan of two hours said "7200s". Under a second it says "1s", and an
 * estimate of nothing "0s".
 */
export function formatEstimateSec(seconds: number, locale: string = uiLocale()): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return withUnitIn(0, 's', locale);
  return formatDurationSecIn(Math.max(1, Math.round(seconds)), locale);
}

/** `en` of `en-GB`, lower-cased. */
function primarySubtag(tag: string): string {
  return tag.split('-')[0].toLowerCase();
}

/**
 * The locale every date and number on screen is written in.
 *
 * It follows the language picked in SandForge, which is not VS Code's: a
 * formatter given no locale takes the host's, so an interface set to French
 * wrote "Jan 15, 2026" and "1,234" beside French labels. The host locale is
 * kept for its region when it speaks the same language — English on an en-GB
 * machine still writes the day first — and set aside when it does not.
 *
 * Read it while rendering: a component that calls `t()` re-renders on a
 * language switch, and picks the new locale up with it.
 */
export function uiLocale(): string {
  const language = i18n.resolvedLanguage ?? i18n.language ?? 'en';
  const host = typeof navigator === 'undefined' ? undefined : navigator.language;
  return host && primarySubtag(host) === primarySubtag(language) ? host : language;
}

/**
 * Format a number with the grouping and decimal separators of `locale`.
 * @param n - The number to format.
 * @param locale - BCP-47 locale; defaults to {@link uiLocale}.
 * @returns The formatted number string, or '0' for NaN/invalid input.
 */
export function formatNumber(n: number, locale: string = uiLocale()): string {
  return formatNumberIn(n, locale);
}

const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

/** Megabytes as the extension says them: rounded up, two decimals under 10 MB. */
export function roundedUpMegabytes(value: number, locale: string = uiLocale()): string {
  if (value <= 0) return '0';
  const factor = value < 10 ? 100 : 10;
  return formatNumber(Math.ceil(value * factor - 1e-9) / factor, locale);
}

/** A share, as a percentage rounded down to a tenth: never more than was kept. */
export function shareRoundedDown(share: number, locale: string = uiLocale()): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(Math.floor(share * 1000) / 1000);
}

/**
 * An `Intl.DateTimeFormat` in `locale` ({@link uiLocale} by default), built
 * once per locale and options. Ask for it where the date is written: one built
 * at module scope keeps the language the panel was opened in.
 */
export function dateTimeFormat(
  options: Intl.DateTimeFormatOptions,
  locale: string = uiLocale(),
): Intl.DateTimeFormat {
  const key = `${locale} ${JSON.stringify(options)}`;
  let format = dateTimeFormats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, options);
    dateTimeFormats.set(key, format);
  }
  return format;
}

const collators = new Map<string, Intl.Collator>();

/**
 * An `Intl.Collator` in `locale` ({@link uiLocale} by default), built once per
 * locale: the order a column of words sorts in. `localeCompare` with no
 * locale sorts in the host's, which orders kanji by code point where Japanese
 * orders them by reading. Ask for it where the column is sorted, as for a
 * date format.
 */
export function collator(locale: string = uiLocale()): Intl.Collator {
  let found = collators.get(locale);
  if (found === undefined) {
    found = new Intl.Collator(locale);
    collators.set(locale, found);
  }
  return found;
}

/**
 * A date read from storage or from the extension, written with a date-fns
 * pattern or by a function — an `Intl.DateTimeFormat`'s `format` among them —
 * or null when it is not a date. Formatting one that is not throws "Invalid
 * time value", in date-fns and Intl alike, and the screen that tried rendered
 * nothing at all; `toLocaleString` wrote "Invalid Date". The caller shows
 * null as `common.dateUnknown`.
 */
export function formatStoredDate(
  value: string | number | null | undefined,
  as: string | ((date: Date) => string),
): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return typeof as === 'string' ? format(date, as) : as(date);
}

/**
 * An instant kept in UTC, at the clock of who reads it, as every page writes
 * one — to the minute, or to the second for `medium` — and as it is kept when
 * it is no date. A day alone, `2026-12-29`, is that day everywhere.
 */
export function localInstant(at: string, timeStyle: 'short' | 'medium' = 'short'): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) {
    return formatStoredDate(`${at}T00:00:00`, dateTimeFormat({ dateStyle: 'medium' }).format) ?? at;
  }
  return formatStoredDate(at, dateTimeFormat({ dateStyle: 'medium', timeStyle }).format) ?? at;
}

/**
 * An instant that bounds a window of dates, in UTC as the window holds it and
 * said so, in the interface language: at the reader's clock, a window of whole
 * days would start in the evening before. One that does not read is said as
 * written.
 */
export function utcInstant(at: string): string {
  const said = formatStoredDate(at, (date) =>
    date.toLocaleString(uiLocale(), { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }),
  );
  return said === null ? at : `${said} UTC`;
}

/** Date display format options. */
export type DateFormatStyle = 'short' | 'medium' | 'long';

/**
 * Format a Date using locale-specific date formatting.
 * @param d - The Date to format.
 * @param locale - BCP-47 locale; defaults to {@link uiLocale}.
 * @param format - Display style: 'short', 'medium' (default), or 'long'.
 * @returns The formatted date string, or an empty string for invalid dates.
 */
export function formatDate(
  d: Date,
  locale: string = uiLocale(),
  format: DateFormatStyle = 'medium',
): string {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';

  const options: Intl.DateTimeFormatOptions =
    format === 'short'
      ? { year: 'numeric', month: 'numeric', day: 'numeric' }
      : format === 'long'
        ? { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }
        : { year: 'numeric', month: 'short', day: 'numeric' };

  return new Intl.DateTimeFormat(locale, options).format(d);
}

/**
 * Format a number as currency using locale-specific conventions.
 * @param n - The monetary amount.
 * @param currency - ISO 4217 currency code (e.g. 'USD', 'EUR').
 * @param locale - BCP-47 locale; defaults to {@link uiLocale}.
 * @returns The formatted currency string, or the currency code with '0.00' for invalid input.
 */
export function formatCurrency(n: number, currency: string, locale: string = uiLocale()): string {
  if (!Number.isFinite(n)) {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(0);
  }
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
}

/**
 * Format a timestamp as relative time using i18n translation keys.
 * Expects the translation namespace to contain: `justNow`, `minutesAgo` (with `count`), `hoursAgo` (with `count`).
 * @param timestamp - Unix timestamp in milliseconds.
 * @param t - i18n translation function.
 * @param keyPrefix - Namespace prefix (e.g. 'home' or 'common.relativeTime').
 */
export function formatRelativeTimeI18n(
  timestamp: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
  keyPrefix: string,
): string {
  // A timestamp that is not a number of milliseconds — an ISO string, nothing
  // at all — made every sum NaN, and Home and the side panel read "NaN h ago".
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    return t('common.dateUnknown');
  }
  const diffMs = Date.now() - timestamp;
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t(`${keyPrefix}.justNow`);
  if (diffMin < 60) return t(`${keyPrefix}.minutesAgo`, { count: diffMin });
  const diffH = Math.floor(diffMin / 60);
  return t(`${keyPrefix}.hoursAgo`, { count: diffH });
}

/**
 * "2 hours ago", "in 3 days", "now" — in `locale`, through Intl, so it needs
 * no translation key and ships no word list.
 * @param date - The moment to describe, relative to now.
 * @param locale - BCP-47 locale; defaults to {@link uiLocale}.
 * @param now - The time it is, epoch milliseconds; read when absent.
 * @returns The relative phrase, or an empty string for an invalid date.
 */
export function formatRelativeTime(
  date: Date,
  locale: string = uiLocale(),
  now: number = Date.now(),
): string {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';

  const diffMs = date.getTime() - now;
  const absDiffMs = Math.abs(diffMs);

  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  if (absDiffMs < 60_000) {
    return rtf.format(Math.round(diffMs / 1_000), 'second');
  }
  if (absDiffMs < 3_600_000) {
    return rtf.format(Math.round(diffMs / 60_000), 'minute');
  }
  if (absDiffMs < 86_400_000) {
    return rtf.format(Math.round(diffMs / 3_600_000), 'hour');
  }
  return rtf.format(Math.round(diffMs / 86_400_000), 'day');
}
