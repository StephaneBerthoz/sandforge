/**
 * What Change Data Capture publishes as a run writes the target, read with
 * what the target runs on the same objects (`TargetAutomationReader`), and
 * said in one line of the question every module already asks before it
 * writes — never asked about, never refused on.
 *
 * Every record created, updated, deleted or undeleted of an object selected
 * for Change Data Capture publishes a change event, whoever writes it: no
 * permission keeps it in, and what subscribes outside the org — a middleware
 * plugged into the sandbox — receives the run's. A rewind takes none of it
 * back. Inside the org, an Apex trigger on `<Object>ChangeEvent`, or a flow
 * such an event starts, runs once the write is committed, as the Automated
 * Process user: a permission set the mute assigns to the user the run writes
 * as does not reach it. The read of what fires kept a trigger only on an
 * object of the run, and read only the flows a save starts: neither was said.
 *
 * Where each part comes from, as the orgs answered it:
 * - the objects selected, from `PlatformEventChannelMember` over the Tooling
 *   API ({@link CHANNEL_MEMBERS_QUERY}, the query the real-time page reads its
 *   publishing objects with): `SelectedEntity` names the event,
 *   `LeadChangeEvent` for Lead, `Foo__ChangeEvent` for `Foo__c`, and
 *   `EventChannel` the channel, `ChangeEvents` for the standard one;
 * - the triggers, from the read's own list of active triggers, whose entity
 *   is then the event;
 * - the flows, from `FlowDefinitionView` over the regular API, whose
 *   `TriggerType` is `PlatformEvent`: the view is not a Tooling object.
 */

import type { ForgeChangeEventSubscriber, ForgeChangeEvents } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { objectOfChangeEntity } from '../realtime/changeEvent.js';

/** The active flows an event starts, every event's. */
export const CHANGE_EVENT_FLOWS_SOQL =
  'SELECT ApiName, Label, TriggerObjectOrEvent.QualifiedApiName FROM FlowDefinitionView ' +
  "WHERE IsActive = true AND TriggerType = 'PlatformEvent'";

/**
 * The channels the platform keeps for its own features, in lower case. On a
 * sandbox where nobody had selected an object in Setup → Change Data Capture,
 * the org still listed Task, Lead, Contact and three activity objects on
 * `ActivityEngagementVirtualChannel`: counted as selected, every clone of a
 * contact would have been said to publish. An object listed there alone is
 * not; what subscribes to its events is still named.
 */
const PLATFORM_CHANNELS: ReadonlySet<string> = new Set(['activityengagementvirtualchannel']);

/**
 * What a query answered, or why the org refused it: the read of what is
 * published stops nothing, and its refusal is said on its own, never among
 * the parts of what fires that could not be read.
 */
export type RowsOrRefusal = ReadonlyArray<Record<string, unknown>> | { refused: string };

/**
 * The rows `run` answers, the requests they took counted, or the org's
 * refusal and the one request it took: an org not reached at all in the
 * network's word alone, as the read of what fires says it (`unreadPartOf`),
 * without the request's URL.
 */
export async function rowsOrRefusal(
  run: () => Promise<{ records: Array<Record<string, unknown>>; requests: number }>,
  count: (requests: number) => void,
): Promise<RowsOrRefusal> {
  try {
    const answer = await run();
    count(answer.requests);
    return answer.records;
  } catch (err: unknown) {
    count(1);
    const unreachable = networkFailureOf(err);
    return {
      refused:
        unreachable === undefined
          ? extractErrorMessage(err)
          : `the org could not be reached (${unreachable})`,
    };
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The event a relationship to an `EntityDefinition` names, if any. */
function entityName(value: unknown): string {
  return typeof value === 'object' && value !== null
    ? text((value as { QualifiedApiName?: unknown }).QualifiedApiName)
    : '';
}

/** The suffix of a change event, as an org may spell it in any case. */
const EVENT_SUFFIX = 'ChangeEvent';

/**
 * The object of the run an event is of, as the run spells it; undefined for
 * any other. API names are the org's to spell: matched whatever their case.
 */
function runObjectOf(objectApiNames: readonly string[]): (event: string) => string | undefined {
  const wanted = new Map(objectApiNames.map((name) => [name.toLowerCase(), name]));
  return (event) => {
    const suffixed = event.toLowerCase().endsWith(EVENT_SUFFIX.toLowerCase());
    const object = suffixed
      ? objectOfChangeEntity(`${event.slice(0, -EVENT_SUFFIX.length)}${EVENT_SUFFIX}`)
      : null;
    return object === null ? undefined : wanted.get(object.toLowerCase());
  };
}

/** The channels each object of the run is listed on, by the run's spelling. */
function channelsOf(
  members: RowsOrRefusal,
  objectApiNames: readonly string[],
): Map<string, string[]> {
  const channels = new Map<string, string[]>();
  if (!Array.isArray(members)) return channels;
  const ofTheRun = runObjectOf(objectApiNames);
  for (const row of members as ReadonlyArray<Record<string, unknown>>) {
    const object = ofTheRun(text(row.SelectedEntity));
    if (object === undefined) continue;
    channels.set(object, [...(channels.get(object) ?? []), text(row.EventChannel)]);
  }
  return channels;
}

/**
 * Whether the flows events start are worth a request: an object of the run
 * is listed on a channel, any of them, or nobody could say whether one is.
 */
export function readsChangeEventFlows(
  members: RowsOrRefusal,
  objectApiNames: readonly string[],
): boolean {
  return !Array.isArray(members) || channelsOf(members, objectApiNames).size > 0;
}

/**
 * What Change Data Capture publishes as a run writes `objectApiNames`, and
 * what of the target subscribes to it; undefined when nothing applies.
 *
 * @param read.members - `PlatformEventChannelMember`'s rows, or its refusal.
 * @param read.triggers - Every active trigger the read listed, by the entity it is on.
 * @param read.flows - The flows an event starts, or their refusal; absent when not asked.
 */
export function changeEventsOf(
  objectApiNames: readonly string[],
  read: {
    members: RowsOrRefusal;
    triggers: ReadonlyArray<{ objectApiName: string; name: string }>;
    flows?: RowsOrRefusal;
  },
): ForgeChangeEvents | undefined {
  const unread = Array.isArray(read.members) ? undefined : (read.members as { refused: string });
  const channels = channelsOf(read.members, objectApiNames);
  const published = objectApiNames.filter((object) =>
    (channels.get(object) ?? []).some((channel) => !PLATFORM_CHANNELS.has(channel.toLowerCase())),
  );
  // An event the org was not seen to publish starts nothing, unless what it
  // publishes could not be read.
  const reaches = (object: string): boolean => unread !== undefined || channels.has(object);
  const ofTheRun = runObjectOf(objectApiNames);
  const subscriber = (
    kind: ForgeChangeEventSubscriber['kind'],
    event: string,
    name: string,
  ): ForgeChangeEventSubscriber[] => {
    const objectApiName = ofTheRun(event);
    return objectApiName !== undefined && name !== '' && reaches(objectApiName)
      ? [{ objectApiName, kind, name, event }]
      : [];
  };
  const flowRows = Array.isArray(read.flows)
    ? (read.flows as ReadonlyArray<Record<string, unknown>>)
    : [];
  const order = new Map(objectApiNames.map((name, index) => [name, index]));
  const subscribers = [
    ...read.triggers.flatMap((trigger) =>
      subscriber('trigger', trigger.objectApiName, trigger.name),
    ),
    ...flowRows.flatMap((row) =>
      subscriber(
        'flow',
        entityName(row.TriggerObjectOrEvent),
        text(row.Label) || text(row.ApiName),
      ),
    ),
  ].sort(
    (a, b) =>
      (order.get(a.objectApiName) ?? 0) - (order.get(b.objectApiName) ?? 0) ||
      (a.kind === b.kind ? 0 : a.kind === 'trigger' ? -1 : 1) ||
      a.name.localeCompare(b.name),
  );
  const flowsUnread =
    read.flows !== undefined && !Array.isArray(read.flows)
      ? (read.flows as { refused: string }).refused
      : undefined;
  if (
    published.length === 0 &&
    subscribers.length === 0 &&
    unread === undefined &&
    flowsUnread === undefined
  ) {
    return undefined;
  }
  return {
    published,
    subscribers,
    ...(unread !== undefined ? { unread: unread.refused } : {}),
    ...(flowsUnread !== undefined ? { flowsUnread } : {}),
  };
}

/** A subscriber as the command's lines name it. */
function subscriberWords(subscriber: ForgeChangeEventSubscriber): string {
  return subscriber.kind === 'trigger'
    ? `Apex trigger ${subscriber.name} on ${subscriber.event}`
    : `flow "${subscriber.name}" on ${subscriber.event}`;
}

/**
 * What a line that says nothing fires on the objects a run writes adds when
 * their change events start something all the same, which the lines of
 * {@link changeEventsLines} below it name: on a scratch org, an emptying said
 * `nothing fires on the 1 object(s) it deletes records of` just above the
 * Apex trigger its change events would run. Nothing when nothing subscribes.
 */
export function changeEventsBeside(changeEvents: ForgeChangeEvents | undefined): string {
  return changeEvents !== undefined && changeEvents.subscribers.length > 0
    ? ', but their change events start what is named below'
    : '';
}

/**
 * What a command says of Change Data Capture before it writes, under what
 * fires: what the target publishes, what of it subscribes inside, and what
 * could not be read. None when nothing applies.
 *
 * @param target - The target, as the command names it.
 */
export function changeEventsLines(
  changeEvents: ForgeChangeEvents | undefined,
  target: string,
): string[] {
  if (!changeEvents) return [];
  const lines: string[] = [];
  if (changeEvents.published.length > 0) {
    lines.push(
      `  change data capture: ${target} publishes a change event as a record of ` +
        `${changeEvents.published.join(', ')} is created, updated, deleted or undeleted, ` +
        `whoever writes it: what subscribes to them outside ${target} may receive this run’s, ` +
        'and no permission set keeps them in',
    );
  }
  if (changeEvents.unread !== undefined) {
    lines.push(
      `  change data capture: whether ${target} publishes change events of these objects ` +
        `could not be read: ${changeEvents.unread}`,
    );
  }
  if (changeEvents.subscribers.length > 0) {
    lines.push(
      `  change data capture: what subscribes to them in ${target}: ` +
        `${changeEvents.subscribers.map(subscriberWords).join(', ')}; each may run once the ` +
        'write is committed, as the Automated Process user, which the mute does not reach',
    );
  }
  if (changeEvents.flowsUnread !== undefined) {
    lines.push(
      `  change data capture: the flows change events start in ${target} could not be read: ` +
        changeEvents.flowsUnread,
    );
  }
  return lines;
}
