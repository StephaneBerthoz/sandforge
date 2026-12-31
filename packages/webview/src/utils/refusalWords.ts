import {
  refusalWords,
  type FigureUnit,
  type SyncNoteValue,
  type SyncNoteWords,
} from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { formatNumber, localInstant, utcInstant, withUnit } from './formatters';

/** What holds a figure: the rest is a name, or someone's words. */
const FIGURES: ReadonlySet<string> = new Set([
  'number',
  'max',
  'over',
  'objects',
  'size',
  'mb',
  'left',
  'total',
]);
/** What holds an instant, as a file keeps it: said at the reader's clock. */
const INSTANTS: ReadonlySet<string> = new Set(['loadedAt', 'beganAt', 'sentAt']);
/** What bounds a window of dates, in UTC. */
const BOUNDS: ReadonlySet<string> = new Set(['windowFrom', 'windowTo']);
/** Where the Metadata API says a deployment, or a retrieval, stands before its end. */
const DEPLOY_STATES: Readonly<Record<string, string>> = {
  Pending: 'refusals.deployState.pending',
  Queued: 'refusals.deployState.queued',
  InProgress: 'refusals.deployState.inProgress',
  Canceling: 'refusals.deployState.canceling',
  FinalizingDeploy: 'refusals.deployState.finalizing',
};
/** A figure, and the unit of a size after it: `12.3 MB`. */
const A_FIGURE = /^(\d+(?:,\d{3})*(?:\.\d+)?)(?: ([KMGT]?B))?$/;

/** Several of a list, one after another: sentences, or what one sentence holds. */
function listed(t: TFunction, items: readonly string[]): string {
  return items.every((item) => /[.。]$/.test(item))
    ? items.join(' ')
    : items.reduce((first, next) => t('refusals.listed', { first, next }));
}

/** What a sentence holds under one name, as the page writes it. */
function paramWords(t: TFunction, name: string, value: SyncNoteValue): string | number {
  if (typeof value === 'object') {
    return listed(
      t,
      value.map((each) => sentence(t, each)),
    );
  }
  if (typeof value !== 'string') return value;
  if (FIGURES.has(name)) {
    const [, figure, unit] = A_FIGURE.exec(value) ?? [];
    if (figure === undefined) return value;
    const n = Number(figure.replace(/,/g, ''));
    return unit === undefined ? formatNumber(n) : withUnit(n, unit as FigureUnit, { most: 3 });
  }
  if (INSTANTS.has(name)) return localInstant(value, 'medium');
  if (BOUNDS.has(name)) return utcInstant(value);
  if (name === 'deployState' && DEPLOY_STATES[value]) return t(DEPLOY_STATES[value]);
  // A reason is the org's own words, or one of SandForge's.
  return name === 'why' ? refusalText(t, value) : value;
}

function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  const held: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) held[name] = paramWords(t, name, value);
  // When something began is kept in UTC.
  if (typeof params.until === 'string') held.time = localInstant(params.until, 'medium');
  return t(key, held);
}

/** What each line of a list is written after. */
const ITEM = '- ';

/**
 * What SandForge refused, or left out, in the language of the page: as it came
 * when it is what an org answered, or a sentence the page does not know. One
 * that lists what is wrong, a line each, is said line by line.
 */
export function refusalText(t: TFunction, text: string): string {
  // The org's words within a sentence may be of several lines themselves.
  const words = refusalWords(text);
  if (words) return words.map((each) => sentence(t, each)).join(' ');
  if (text.includes('\n')) {
    return text
      .split('\n')
      .map((line) =>
        line.startsWith(ITEM)
          ? `${ITEM}${refusalText(t, line.slice(ITEM.length))}`
          : refusalText(t, line),
      )
      .join('\n');
  }
  return text;
}
