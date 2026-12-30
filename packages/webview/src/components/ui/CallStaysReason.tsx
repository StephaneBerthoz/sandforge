import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { CallStaysWhy, ForgeSweepWindow } from '@sandforge/shared';
import { formatNumber, formatStoredDate } from '../../utils/formatters';

/** What of a run's call the reason is about. */
interface StayingCall {
  objectApiName: string;
  rows: number;
  /** Set when what settles it at the person's word is given under the reason. */
  unchecked?: unknown;
}

/** The reasons of a reading that failed, which may pass the next time the removal is asked for. */
const MAY_PASS: ReadonlySet<CallStaysWhy['code']> = new Set([
  'notRead',
  'refused',
  'notThrough',
  'clockUnread',
  'undated',
]);

/** The words of each reason that names nothing but the object and the org. */
const PLAIN_REASONS: Record<
  Exclude<CallStaysWhy['code'], 'left' | 'overBound' | 'clockApart' | 'stillRunning' | 'unread'>,
  string
> = {
  notRead: 'runRemoval.sweep.callStays.notRead',
  refused: 'runRemoval.sweep.callStays.refused',
  notThrough: 'runRemoval.sweep.callStays.notThrough',
  notLooked: 'runRemoval.sweep.callStays.notLooked',
  clockUnread: 'runRemoval.sweep.callStays.clockUnread',
  windowShort: 'runRemoval.sweep.callStays.windowShort',
  undated: 'runRemoval.sweep.callStays.undated',
  unseen: 'runRemoval.sweep.callStays.unseen',
  fileRefused: 'runRemoval.sweep.callStays.fileRefused',
  runGone: 'runRemoval.sweep.callStays.runGone',
  userUnknown: 'runRemoval.sweep.callStays.userUnknown',
};

/** An instant of the window, to the second, as the sweep's list writes it. */
function shownAt(t: TFunction, iso: string): string {
  return formatStoredDate(iso, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown');
}

/** What is left of the call's object in its window, a sentence per what takes it. */
function leftLines(
  t: TFunction,
  { left, window }: Extract<CallStaysWhy, { code: 'left' }>,
  call: StayingCall,
  org: string,
): string[] {
  const line = (key: string, count: number, extra: Record<string, string> = {}): string[] =>
    count > 0
      ? [
          t(key, {
            count,
            formatted: formatNumber(count),
            object: call.objectApiName,
            org,
            ...extra,
          }),
        ]
      : [];
  const span = (of: ForgeSweepWindow) => ({ from: shownAt(t, of.from), to: shownAt(t, of.to) });
  return [
    ...line('runRemoval.sweep.callStays.tied', left.tied),
    ...line('runRemoval.sweep.callStays.late', left.late),
    ...line('runRemoval.sweep.callStays.untied', left.untied),
    ...line('runRemoval.sweep.callStays.handWork', left.handWork, {
      ...span(window),
      rows: formatNumber(Math.min(left.ofCall ?? call.rows, left.handWork)),
    }),
    ...line('runRemoval.sweep.callStays.kept', left.kept),
  ];
}

/** Why the call stays named, in the page's language, a sentence each. */
function staysLines(t: TFunction, why: CallStaysWhy, call: StayingCall, org: string): string[] {
  const said = { object: call.objectApiName, org };
  switch (why.code) {
    case 'left':
      return leftLines(t, why, call, org);
    case 'overBound': {
      const bound = formatNumber(why.count);
      return [t('runRemoval.sweep.callStays.overBound', { ...said, formatted: bound })];
    }
    case 'clockApart':
      return [
        t('runRemoval.sweep.callStays.clockApart', {
          ...said,
          formatted: formatNumber(why.seconds),
        }),
      ];
    case 'unread':
      return [
        why.tie === undefined
          ? t('runRemoval.sweep.callStays.unread', { ...said, said: why.said })
          : t('runRemoval.sweep.callStays.unreadTie', { ...said, said: why.said, tie: why.tie }),
        t('runRemoval.sweep.callStays.unreadAlways', { org, what: why.tie ?? call.objectApiName }),
      ];
    case 'stillRunning':
      return [
        t('runRemoval.sweep.callStays.stillRunning', { ...said, at: shownAt(t, why.retryAt) }),
      ];
    default:
      return [
        t(PLAIN_REASONS[why.code], said),
        ...(MAY_PASS.has(why.code) && call.unchecked === undefined
          ? [t('runRemoval.sweep.callStays.askAgain', said)]
          : []),
      ];
  }
}

/** Props for {@link CallStaysReason}. */
export interface CallStaysReasonProps {
  /** Why the call stays named; absent when only the log's line says it. */
  why: CallStaysWhy | undefined;
  /** That line, in English: shown when nothing else says why. */
  said: string;
  call: StayingCall;
  /** The org, as the user knows it. */
  org: string;
}

/**
 * Why a call no answer came for stays named after a removal, under the line
 * that names it: what is left of it, with what takes it, or why nothing could
 * be told, and what to do about it. The log's own line stood here, in English
 * on a page in any language, and called the call's records hand work.
 */
export const CallStaysReason: React.FC<CallStaysReasonProps> = ({ why, said, call, org }) => {
  const { t } = useTranslation();
  const lines = why ? staysLines(t, why, call, org) : [said];
  return (
    <>
      {lines.filter(Boolean).map((line) => (
        <p key={line} className="text-[10px] text-text-secondary wrap-break-word">
          {line}
        </p>
      ))}
    </>
  );
};
