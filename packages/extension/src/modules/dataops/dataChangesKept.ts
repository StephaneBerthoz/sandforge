/**
 * What a masking run or a subject erasure of DataOps keeps, as it ends, for
 * the checkpoints of the org it wrote to (`checkpoint/dataChangeMarks.ts`):
 * the `Object.Field` it wrote over, or the objects it erased from, by the
 * org's Organization Id. A preview and a rewind of a checkpoint taken before
 * read it, and set the masked fields aside, or refuse to bring the person
 * back, unless asked.
 *
 * The org is named by the Organization Id the registry holds of it — the
 * command line's holds the one its connection answered with — and the one a
 * sandbox refresh gave it since. Nothing is asked of the org: a run stopped
 * at its daily requests makes no call more. What cannot be kept is said in
 * a warning: a rewind to a checkpoint taken before would not know of the
 * run.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { markDataChange, type DataChange } from '../checkpoint/dataChangeMarks.js';

/** An Organization Id, 15 or 18 characters. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** How the org a run wrote to is named, for its checkpoints. */
export interface DataChangeOrg {
  /** The Organization Id the registry holds of it. */
  registered?: string;
  /** The one a sandbox refresh gave it since, when one did. */
  refreshed?: string;
}

/**
 * How the registered org `orgId` is named for its checkpoints, from what
 * this machine holds: the registry's Organization Id, and the one a sandbox
 * refresh gave it since.
 */
export function dataChangeOrgOfRegistry(
  deps: {
    orgManager: { getOrg(orgId: string): { orgId?: string } | undefined };
    sandboxRefreshes?: { organizationIdOf(orgId: string): string | undefined };
  },
  orgId: string,
): DataChangeOrg {
  const registered = deps.orgManager.getOrg(orgId)?.orgId;
  const refreshed = deps.sandboxRefreshes?.organizationIdOf(orgId);
  return {
    ...(registered !== undefined ? { registered } : {}),
    ...(refreshed !== undefined ? { refreshed } : {}),
  };
}

/** The Organization Ids `org` goes by, each once, its two forms as one. */
function organizationIdsOf(org: DataChangeOrg): string[] {
  return organizationIdsAmong([org.registered, org.refreshed]);
}

/** Of `named`, the Organization Ids, each once, its two forms as one; the rest left out. */
export function organizationIdsAmong(named: ReadonlyArray<string | undefined>): string[] {
  const ids: string[] = [];
  for (const id of named) {
    if (id === undefined || !ORGANIZATION_ID.test(id)) continue;
    if (!ids.some((known) => known.slice(0, 15) === id.slice(0, 15))) ids.push(id);
  }
  return ids;
}

/**
 * Keep `change` for the checkpoints of `org`, saying in a warning why it
 * could not be: `what` names the run in it. Never throws.
 *
 * @param mark - Where it is kept: the default store unless a test says.
 */
export async function keepDataChange(
  org: DataChangeOrg,
  change: DataChange,
  log: (line: string) => void,
  what: string,
  mark: typeof markDataChange = markDataChange,
): Promise<void> {
  const named = change.kind === 'masked' ? change.fields : change.objects;
  if (named.length === 0) return;
  const unkept = (why: string): void =>
    log(
      `[WARN] ${what}: not kept beside the org's checkpoints (${why}): a rewind to one taken ` +
        `before it would not know it ${change.kind === 'masked' ? 'masked' : 'erased'} ` +
        `${named.join(', ')}`,
    );
  try {
    const ids = organizationIdsOf(org);
    if (ids.length === 0) {
      unkept('no Organization Id is known of the org');
      return;
    }
    for (const id of ids) await mark(id, change);
  } catch (err: unknown) {
    unkept(extractErrorMessage(err));
  }
}

/**
 * Of a masking run, the fields it wrote over, `Object.Field`: those of each
 * object it masked rows of, or sent rows whose answer never came back,
 * from the fields it read and wrote (`select`), but its Id and the person
 * flag.
 */
export function maskedFieldsOfRun(
  objects: ReadonlyArray<{ objectApiName: string; masked: number; unanswered: number }>,
  selectOf: ReadonlyMap<string, string>,
): string[] {
  return objects.flatMap((object) => {
    const select = selectOf.get(object.objectApiName);
    if (object.masked + object.unanswered === 0 || select === undefined) return [];
    return select
      .split(',')
      .map((field) => field.trim())
      .filter((field) => field !== '' && field !== 'Id' && field !== 'IsPersonAccount')
      .map((field) => `${object.objectApiName}.${field}`);
  });
}

/**
 * Of an erasure that ran, the objects it wrote to: those it overwrote or
 * deleted records of, and, of one stopped part way, every object it was to
 * write, whose last call may have written without an answer.
 */
export function erasedObjectsOfRun(
  outcome: { objects: ReadonlyArray<{ objectApiName: string; done: number }> },
  acting: readonly string[],
  stoppedPartWay: boolean,
): string[] {
  const written = outcome.objects.filter((o) => o.done > 0).map((o) => o.objectApiName);
  return [...new Set(stoppedPartWay ? [...written, ...acting] : written)];
}
