import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeChangeEventSubscriber, ForgeChangeEvents } from '@sandforge/shared';
import { cn } from '../../theme';
import { listWords } from '../../utils/listWords';

/** How a subscriber is named, by its kind. */
const SUBSCRIBER_KEYS: Readonly<Record<ForgeChangeEventSubscriber['kind'], string>> = {
  trigger: 'orgAutomation.changeEvents.trigger',
  flow: 'orgAutomation.changeEvents.flow',
};

/** No object left out: the same set on every render. */
const NONE_LEFT_OUT: ReadonlySet<string> = new Set();

/** Props for {@link ChangeEventsLine}. */
export interface ChangeEventsLineProps {
  /** What the read of the target found of Change Data Capture; absent when nothing applies. */
  changeEvents: ForgeChangeEvents | undefined;
  /** The org written to, as the user knows it. */
  org: string;
  /** The objects left out of the run since the read: what is said of them no longer applies. */
  leftOut?: ReadonlySet<string>;
  testId: string;
  className?: string;
}

/**
 * What a run's question says of Change Data Capture beside what fires in the
 * save: the objects it writes that the org publishes change events of, which
 * reach whatever subscribes outside the org and which no permission keeps in;
 * the Apex triggers and flows of the org on those events, which run once the
 * write is committed as the Automated Process user, out of the mute's reach;
 * and what of it could not be read. Said, never asked about. Nothing at all
 * when nothing applies, as on an org where nobody selected an object.
 */
export const ChangeEventsLine: React.FC<ChangeEventsLineProps> = ({
  changeEvents,
  org,
  leftOut = NONE_LEFT_OUT,
  testId,
  className,
}) => {
  const { t } = useTranslation();
  if (!changeEvents) return null;
  const published = changeEvents.published.filter((object) => !leftOut.has(object));
  const subscribers = changeEvents.subscribers.filter(
    (subscriber) => !leftOut.has(subscriber.objectApiName),
  );
  const { unread, flowsUnread } = changeEvents;
  if (
    published.length === 0 &&
    subscribers.length === 0 &&
    unread === undefined &&
    flowsUnread === undefined
  ) {
    return null;
  }
  return (
    <div className={cn('flex flex-col gap-0.5', className)} data-testid={testId}>
      {published.length > 0 && (
        <p data-testid={`${testId}-published`}>
          {t('orgAutomation.changeEvents.published', { org, objects: listWords(published, t) })}
        </p>
      )}
      {unread !== undefined && (
        <p data-testid={`${testId}-unread`} className="text-status-warning">
          {t('orgAutomation.changeEvents.unread', { org, reason: unread })}
        </p>
      )}
      {subscribers.length > 0 && (
        <p data-testid={`${testId}-subscribers`}>
          {t('orgAutomation.changeEvents.subscribers', {
            org,
            names: listWords(
              subscribers.map((subscriber) =>
                t(SUBSCRIBER_KEYS[subscriber.kind], {
                  name: subscriber.name,
                  event: subscriber.event,
                }),
              ),
              t,
            ),
          })}
        </p>
      )}
      {flowsUnread !== undefined && (
        <p data-testid={`${testId}-flows-unread`} className="text-status-warning">
          {t('orgAutomation.changeEvents.flowsUnread', { org, reason: flowsUnread })}
        </p>
      )}
    </div>
  );
};
