/**
 * Whose a parent the run copies from outside the graph goes in as
 * (`OrphanExpander`): the owner the run's own rows would get in the target —
 * the user the owner mapping names, the same user or queue under
 * `owners: 'same'`, or the owner as read of a run that carries ids. Its
 * lookups are left empty, and its owner used to go with them: every parent
 * brought so belonged to the user the run writes as, the mapping asked for
 * and the choice of owners unread, with nothing to say it.
 */

import { ownersNamed, type OwnersInTarget } from '../ownersInTarget.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { IdRemapper } from '../IdRemapper.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import { cleanNodeRecords, type CleanedRecord } from './RecordCleaner.js';

/** What a run answers of the owner of a parent. */
export interface ParentOwnerRun {
  readonly config: Pick<ForgeStageConfig, 'ownerMappings' | 'owners' | 'referenceFallback'>;
  readonly remapper: IdRemapper;
  /** The users and queues of the source found again in the target: absent under `owners: 'me'`. */
  readonly sameOwners?: Pick<OwnersInTarget, 'learn' | 'owner'>;
  readonly neverCopied: (objectApiName: string) => boolean;
  /** Of a run that carries ids as read, the owners `rows` name the target holds no record of. */
  readonly lacking: (
    fields: readonly FieldInfo[],
    rows: readonly Record<string, unknown>[],
  ) => Promise<ReadonlySet<string>>;
  /** Of those it holds, the inactive ones the user the run writes as may not give a record. */
  readonly inactive: (
    rows: readonly Record<string, unknown>[],
  ) => Promise<ReadonlySet<string> | undefined>;
}

/** The target's owner a parent goes in with, none for the user the run writes as, and what became of the one read. */
export interface ParentOwner extends Pick<CleanedRecord, 'owner' | 'ownerInactive'> {
  readonly id?: string;
  /** Whether the user's owner mapping gives it, which the parent never goes without. */
  readonly mapped: boolean;
}

/**
 * The target's owner of `parent`, a record of `objectApiName` read from the
 * source, decided as a row's is (`cleanNodeRecords`).
 *
 * @param field - The object's `OwnerId`, which the insert sends.
 */
export async function ownerOfAParent(
  objectApiName: string,
  parent: Readonly<Record<string, unknown>>,
  field: FieldInfo,
  { config, remapper, sameOwners, neverCopied, lacking, inactive }: ParentOwnerRun,
): Promise<ParentOwner> {
  const rows = [{ Id: parent['Id'], OwnerId: parent['OwnerId'] }];
  const fields = [field];
  const carries = config.referenceFallback === 'keep';
  const targetLacks = carries ? await lacking(fields, rows) : undefined;
  await sameOwners?.learn(
    [...ownersNamed(rows, fields, config.ownerMappings)].filter(
      (id) => targetLacks === undefined || targetLacks.has(id),
    ),
    { absentById: carries },
  );
  const inactiveOwners = carries ? await inactive(rows) : undefined;
  const [{ cleaned, owner, ownerInactive }] = cleanNodeRecords({
    objectApiName,
    records: rows,
    fieldInfos: fields,
    remapper,
    referenceFallback: config.referenceFallback,
    neverCopied,
    ownerMappings: config.ownerMappings,
    ...(targetLacks ? { targetLacks } : {}),
    ...(inactiveOwners ? { inactiveOwners } : {}),
    owners: {
      choice: config.owners,
      ...(sameOwners
        ? { sameOwner: (sourceId: string) => sameOwners.owner(objectApiName, sourceId) }
        : {}),
    },
    excludedFields: new Set(),
    fieldRename: {},
    creatableFields: new Set([field.name]),
    picklistValuesByField: null,
  });
  const id = cleaned['OwnerId'];
  return {
    mapped: config.ownerMappings[String(parent['OwnerId'])] !== undefined,
    ...(typeof id === 'string' ? { id } : {}),
    ...(owner !== undefined ? { owner } : {}),
    ...(ownerInactive !== undefined ? { ownerInactive } : {}),
  };
}
