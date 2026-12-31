import type { RealTimePublishingObject, SyncConfig } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { lookupsTakenAlong } from '../sync/goneAlong.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import { objectOfChangeEntity } from './changeEvent.js';
import type { OrgReader } from './RealtimeApplier.js';

/**
 * The Tooling query that says which objects publish change events, and on
 * which channel.
 *
 * On a sandbox where nobody had selected an object in Setup → Change Data
 * Capture, it still answered six members — Task, Lead, Contact, EmailMessage,
 * ListEmail, ListEmailSentResult — all on `ActivityEngagementVirtualChannel`, a
 * channel the platform manages for its activity features. Their per-object
 * channels delivered every change; `/data/ChangeEvents`, which carries only
 * what Setup selects, accepted the subscription and delivered nothing.
 */
export const CHANNEL_MEMBERS_QUERY =
  'SELECT EventChannel, SelectedEntity FROM PlatformEventChannelMember';

/** An object the source org publishes change events for. */
export interface ChannelMember {
  objectApiName: string;
  channel: string;
}

/**
 * The objects a `PlatformEventChannelMember` answer lists, each once, with the
 * channel it is listed on (the first one, when it is on several).
 *
 * @param rows - Records of {@link CHANNEL_MEMBERS_QUERY}.
 */
export function channelMembersOf(rows: ReadonlyArray<Record<string, unknown>>): ChannelMember[] {
  const members = new Map<string, ChannelMember>();
  for (const row of rows) {
    const entity = typeof row['SelectedEntity'] === 'string' ? row['SelectedEntity'] : '';
    const objectApiName = objectOfChangeEntity(entity);
    if (!objectApiName || members.has(objectApiName)) continue;
    const channel = typeof row['EventChannel'] === 'string' ? row['EventChannel'] : '';
    members.set(objectApiName, { objectApiName, channel });
  }
  return [...members.values()].sort((a, b) => a.objectApiName.localeCompare(b.objectApiName));
}

/**
 * The objects whose records the target deletes with one of an object, whoever
 * made them, as its describe and the objects a person works with there tell:
 * what the page says before a session is let delete. Nothing where the reader
 * does not say which objects those are.
 */
async function goesAlongWith(
  objectApiName: string,
  described: Awaited<ReturnType<OrgReader['describe']>>,
  worked: ReturnType<NonNullable<OrgReader['workedObjects']>> | undefined,
): Promise<Pick<RealTimePublishingObject, 'goesAlong' | 'goesAlongUnread'>> {
  if (!worked) return {};
  try {
    const { deletedWith, heldBy } = targetWriteFieldsOf(described);
    if (!deletedWith) throw new Error(`its describe of ${objectApiName} names no lookup at it`);
    const parent = { name: objectApiName, deletedWith, ...(heldBy ? { heldBy } : {}) };
    const children = lookupsTakenAlong(parent, await worked).map(({ child }) => child);
    return children.length > 0 ? { goesAlong: [...new Set(children)].sort() } : {};
  } catch (err: unknown) {
    return { goesAlongUnread: extractErrorMessage(err) };
  }
}

/**
 * What the page offers for each publishing object: whether the target has it,
 * the external ids a change can be matched on there, the saved Sync
 * configurations between the two orgs that carry it, and the objects whose
 * records the target deletes with one of it.
 *
 * @param members - The objects the source publishes.
 * @param target - Reads the target org.
 * @param savedConfigs - Every saved Sync configuration.
 * @param orgs - The pair the session would run between.
 */
export async function publishingObjects(
  members: readonly ChannelMember[],
  target: Pick<OrgReader, 'describe' | 'workedObjects'>,
  savedConfigs: readonly SyncConfig[],
  orgs: { sourceOrgId: string; targetOrgId: string },
  log: (message: string) => void = () => {},
): Promise<RealTimePublishingObject[]> {
  const pairConfigs = savedConfigs.filter(
    (c) => c.sourceOrgId === orgs.sourceOrgId && c.targetOrgId === orgs.targetOrgId,
  );
  const worked = members.length > 0 ? target.workedObjects?.() : undefined;
  // Told by each object it is asked for, none of which may be in the target.
  worked?.catch(() => undefined);
  return Promise.all(
    members.map(async ({ objectApiName, channel }) => {
      let inTarget = true;
      let externalIdFields: string[] = [];
      let along: Awaited<ReturnType<typeof goesAlongWith>> = {};
      try {
        const described = await target.describe(objectApiName);
        externalIdFields = described.fields
          .filter((f) => f.externalId === true)
          .map((f) => f.name)
          .sort();
        along = await goesAlongWith(objectApiName, described, worked);
      } catch (err: unknown) {
        inTarget = false;
        log(
          `[realtime] ${objectApiName} could not be described in the target: ${extractErrorMessage(err)}`,
        );
      }
      return {
        objectApiName,
        channel,
        inTarget,
        externalIdFields,
        syncConfigs: pairConfigs
          .filter((c) => c.objects.some((o) => o.objectApiName === objectApiName))
          .map((c) => ({ id: c.id, name: c.name })),
        ...along,
      };
    }),
  );
}
