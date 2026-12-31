import React, { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  RealTimeEventOutcome,
  RealTimeEventPart,
  RealTimeFieldLeftOut,
  RealTimeRecordOutcome,
} from '@sandforge/shared';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { VirtualList } from '../../components/ui/VirtualList';
import { Icon } from '../../components/ui/Icon';
import type { IconName } from '../../components/ui/Icon';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import type { CDCFeedEvent } from '../../stores/useCDCLiveStore';
import { useNow } from '../../hooks/useNow';
import { formatRelativeTime, formatStoredDate, uiLocale } from '../../utils/formatters';
import { withColon } from '../../i18n/typography';
import { withoutItsStatement } from '../../utils/quotedStatement';

/** Map CDC change type to badge variant color. */
const changeTypeVariantMap: Record<string, BadgeVariant> = {
  CREATE: 'success',
  UPDATE: 'info',
  DELETE: 'error',
  UNDELETE: 'warning',
};

/** Maximum record IDs to show before truncating. */
const MAX_VISIBLE_IDS = 2;

/** Ring buffer capacity. */
const RING_BUFFER_CAPACITY = 5000;

/** The icon of each outcome and its colour; its words come from `sync.realtime.outcome.*`. */
const OUTCOME_ICONS: Record<RealTimeEventOutcome, { icon: IconName; className: string }> = {
  applied: { icon: 'check', className: 'text-status-success' },
  'in-part': { icon: 'info', className: 'text-status-warning' },
  'nothing-to-write': { icon: 'circle-slash', className: 'text-(--sf-text-secondary)' },
  failed: { icon: 'error', className: 'text-status-error' },
  watched: { icon: 'eye', className: 'text-(--sf-text-secondary)' },
  'kept-target': { icon: 'shield', className: 'text-status-warning' },
  held: { icon: 'question', className: 'text-status-warning' },
  undecided: { icon: 'circle-slash', className: 'text-status-warning' },
  'deletes-off': { icon: 'circle-slash', className: 'text-(--sf-text-secondary)' },
  'own-write': { icon: 'reply', className: 'text-(--sf-text-secondary)' },
  'event-copy': { icon: 'circle-slash', className: 'text-(--sf-text-secondary)' },
  series: { icon: 'circle-slash', className: 'text-(--sf-text-secondary)' },
};

/**
 * What became of a change. The singular `realtime:event` channel carries no
 * outcome, only `applied` and `error`: those two say it.
 */
function outcomeOf(event: CDCFeedEvent): RealTimeEventOutcome {
  if (event.outcome) return event.outcome;
  if (event.error) return 'failed';
  return event.applied ? 'applied' : 'watched';
}

/** The fields a record was written without, each with why the target refused it. */
function fieldsLeftOut(t: TFunction, leftOut: readonly RealTimeFieldLeftOut[]): string {
  return leftOut
    .map(({ field, reason }) => `${field} (${reason ?? t('sync.realtime.lookupNotInTarget')})`)
    .join(', ');
}

/** Why the records of a part were not written; the error of a refused one says it. */
const WHY_NOT_WRITTEN: Partial<
  Record<RealTimeRecordOutcome, 'keptTarget' | 'undecided' | 'eventCopy' | 'series'>
> = {
  'kept-target': 'keptTarget',
  undecided: 'undecided',
  'event-copy': 'eventCopy',
  series: 'series',
};

/** What the records of a part came to, and how many they are. */
function partHead(t: TFunction, { outcome, recordIds, leftOut }: RealTimeEventPart): string {
  const count = recordIds.length;
  switch (outcome) {
    case 'applied':
      return leftOut
        ? t('sync.realtime.parts.writtenWithout', { count, fields: fieldsLeftOut(t, leftOut) })
        : t('sync.realtime.parts.written', { count });
    case 'held':
      return t('sync.realtime.parts.held', { count });
    case 'nothing-to-write':
      return t('sync.realtime.parts.nothingToWrite', { count });
    default:
      return t('sync.realtime.parts.notWritten', { count });
  }
}

/**
 * What became of some records of a change: how many, and for those that were
 * not written as they are in the source, which and why.
 *
 * @param shown - How many records it names, the others counted; all of them when absent.
 */
function partText(t: TFunction, part: RealTimeEventPart, shown?: number): string {
  const head = partHead(t, part);
  // Written whole, they are the others of the change: in the line, their number is enough.
  if (part.outcome === 'applied' && !part.leftOut && shown !== undefined) return head;
  const named = part.recordIds.slice(0, shown);
  const others = part.recordIds.length - named.length;
  const ids =
    named.join(', ') + (others > 0 ? ` ${t('sync.realtime.nMore', { count: others })}` : '');
  const known = WHY_NOT_WRITTEN[part.outcome];
  const why = part.error ?? (known && t(`sync.realtime.parts.why.${known}`));
  return why
    ? t('sync.realtime.parts.namedWhy', { part: head, ids, why })
    : t('sync.realtime.parts.named', { part: head, ids });
}

/** The records a change names, and what became of each when it was not the same of all. */
const EventRecords: React.FC<{ event: CDCFeedEvent }> = ({ event: { recordIds, parts } }) => {
  const { t } = useTranslation();
  if (parts) {
    return (
      <span
        className="flex-1 truncate text-(--sf-text-primary)"
        title={parts.map((part) => partText(t, part)).join('\n')}
        data-testid="cdc-event-parts"
      >
        {parts.map((part) => partText(t, part, MAX_VISIBLE_IDS)).join(' · ')}
      </span>
    );
  }
  const hiddenCount = recordIds.length - MAX_VISIBLE_IDS;
  return (
    <span className="flex-1 truncate text-(--sf-text-primary)" title={recordIds.join(', ')}>
      {recordIds.slice(0, MAX_VISIBLE_IDS).join(', ')}
      {hiddenCount > 0 && (
        <span className="ml-1 text-(--sf-text-primary)">
          {t('sync.realtime.nMore', { count: hiddenCount })}
        </span>
      )}
    </span>
  );
};

/** Render a single event row in the feed. */
const EventRow: React.FC<{ event: CDCFeedEvent; index: number; now: number }> = ({
  event,
  index,
  now,
}) => {
  const { t } = useTranslation();
  const outcome = outcomeOf(event);
  // A change written without fields the target refused says which, and why;
  // one some records of which went without, in what is said of its records.
  const { leftOut, parts } = event;
  const partly = outcome === 'applied' && (parts !== undefined || (leftOut ?? []).length > 0);
  const outcomeLabel =
    partly && leftOut
      ? t('sync.realtime.writtenWithout', { fields: fieldsLeftOut(t, leftOut) })
      : t(`sync.realtime.outcome.${outcome}`);
  const icon = partly
    ? { icon: 'info' as const, className: 'text-status-warning' }
    : OUTCOME_ICONS[outcome];

  return (
    <div
      className="flex items-center gap-(--sf-space-2) px-2 py-1 text-[11px] border-b border-(--sf-border) hover:bg-(--sf-bg-hover)"
      data-testid={`cdc-event-row-${index}`}
      data-outcome={outcome}
    >
      {/* Timestamp */}
      <span className="w-[60px] shrink-0 text-(--sf-text-primary)" title={event.commitTimestamp}>
        {formatRelativeTime(new Date(event.commitTimestamp), undefined, now)}
      </span>

      {/* Object name */}
      <span className="w-[100px] shrink-0 font-medium text-(--sf-text-primary) truncate">
        {event.objectApiName}
      </span>

      {/* Change type badge */}
      <span className="w-[70px] shrink-0">
        <Badge variant={changeTypeVariantMap[event.changeType] ?? 'default'}>
          {t(`sync.realtime.changeTypes.${event.changeType}`, event.changeType)}
        </Badge>
      </span>

      <EventRecords event={event} />

      {/* What became of it: an icon, its words for a screen reader, the reason on hover */}
      <span className="w-[60px] shrink-0 text-center">
        <span
          className={icon.className}
          title={event.error ? withoutItsStatement(event.error) : outcomeLabel}
          aria-hidden="true"
          data-testid="cdc-event-outcome-icon"
        >
          <Icon name={icon.icon} />
        </span>
        <span className="sr-only">
          {event.error
            ? `${withColon(outcomeLabel)} ${withoutItsStatement(event.error)}`
            : outcomeLabel}
        </span>
      </span>
    </div>
  );
};

/** A line of the feed: a change, at its place among them, or the head of a session's changes. */
type FeedLine = { event: CDCFeedEvent; index: number } | { startedAt: string };

/** The changes of the feed, those of each session under its head. */
function linesOf(events: readonly CDCFeedEvent[]): FeedLine[] {
  const lines: FeedLine[] = [];
  let session: string | undefined;
  events.forEach((event, index) => {
    const startedAt = event.sessionStartedAt;
    if (startedAt !== undefined && startedAt !== session) lines.push({ startedAt });
    session = startedAt;
    lines.push({ event, index });
  });
  return lines;
}

/** The hour a session started, with its day when it was not today. */
function sessionHour(startedAt: string, now: number): string {
  const today = (date: Date): boolean => date.toDateString() === new Date(now).toDateString();
  return (
    formatStoredDate(startedAt, (date) =>
      date.toLocaleString(uiLocale(), {
        ...(today(date) ? {} : { dateStyle: 'short' }),
        timeStyle: 'short',
      }),
    ) ?? ''
  );
}

/** Head of the changes one session received, with the hour it started. */
const SessionHead: React.FC<{ startedAt: string; now: number }> = ({ startedAt, now }) => {
  const { t } = useTranslation();
  const running = useCDCLiveStore(
    (s) => s.sessionStartedAt === startedAt && (s.status === 'syncing' || s.status === 'paused'),
  );
  return (
    <div
      className="flex items-center h-full px-2 text-[11px] font-semibold text-(--sf-text-secondary) border-b border-(--sf-border)"
      data-testid="cdc-session-head"
    >
      {t(running ? 'sync.realtime.sessionRunningSince' : 'sync.realtime.sessionSince', {
        time: sessionHour(startedAt, now),
      })}
    </div>
  );
};

/** How often the feed reads the time: seconds pass on its lines of the last minute. */
const FRESH_TICK_MS = 1_000;
const TICK_MS = 30_000;

/**
 * CDC event feed component: renders a virtual-scrolled list of CDC events.
 * Shows header row with column labels and footer with total event count.
 */
export const CDCEventFeed: React.FC = () => {
  const { t } = useTranslation();
  const events = useCDCLiveStore((s) => s.events);
  const eventCount = useCDCLiveStore((s) => s.eventCount);
  const lines = useMemo(() => linesOf(events), [events]);
  const latest = events.at(-1);
  const fresh =
    latest !== undefined && Date.now() - new Date(latest.commitTimestamp).getTime() < 60_000;
  const now = useNow(latest === undefined ? null : fresh ? FRESH_TICK_MS : TICK_MS);

  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="cdc-event-feed">
      {/* Header */}
      <div className="flex items-center gap-(--sf-space-2) px-2 py-1 text-[10px] font-semibold text-(--sf-text-secondary) border-b border-(--sf-border) uppercase tracking-wider">
        <span className="w-[60px] shrink-0">{t('common.time', 'Time')}</span>
        <span className="w-[100px] shrink-0">{t('common.object', 'Object')}</span>
        <span className="w-[70px] shrink-0">{t('common.type', 'Type')}</span>
        <span className="flex-1">{t('common.recordIds', 'Record IDs')}</span>
        <span className="w-[60px] shrink-0 text-center">{t('common.status')}</span>
      </div>

      {/* Event list */}
      {events.length === 0 ? (
        <div className="flex items-center justify-center py-8 text-xs text-(--sf-text-secondary)">
          {t('sync.realtime.noEvents')}
        </div>
      ) : (
        <VirtualList
          items={lines}
          renderItem={(line) =>
            'event' in line ? (
              <EventRow event={line.event} index={line.index} now={now} />
            ) : (
              <SessionHead startedAt={line.startedAt} now={now} />
            )
          }
          // A replay id counts within its channel, one channel per object: two
          // objects can each have an event 42, and two sessions the same one.
          keyExtractor={(line) =>
            'event' in line
              ? `${line.event.sessionStartedAt ?? ''}:${line.event.objectApiName}:${line.event.replayId}`
              : line.startedAt
          }
          estimatedItemHeight={28}
          maxHeight="100%"
          overscan={10}
          className="flex-1"
        />
      )}

      {/* Footer */}
      <div
        className="flex items-center justify-between px-2 py-1 text-[10px] text-(--sf-text-secondary) border-t border-(--sf-border)"
        data-testid="cdc-event-count"
      >
        <span>{t('sync.realtime.eventCount', { count: eventCount })}</span>
        {eventCount > RING_BUFFER_CAPACITY && <span>{t('sync.realtime.bufferFull')}</span>}
      </div>
    </div>
  );
};
