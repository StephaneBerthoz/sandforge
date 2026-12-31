/**
 * What a clone's records went without on purpose, for `clone --verify`: the
 * fields its line, its config or its template left out or renamed, those its
 * rows were written again without, and the lookups a lookup filter refused.
 *
 * Verified without them, a lookup the run was told to leave out was counted
 * among those that do not hold. A summary keeps them since 1.96.0; of one
 * written before, the run's journal says them, and with no journal either the
 * verification names the lookups it found empty as perhaps left so by choice.
 */
import { existsSync } from 'node:fs';
import { z } from 'zod';
import type { ForgeRunVerification } from '@sandforge/shared';

import { nodeRunJournal, type ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import {
  lookupsLeftEmptyByTheRun,
  refusedOtherThanByFilter,
  rowsCreated,
  writtenWithoutByObject,
  type RunToVerify,
} from '../../src/modules/forge/RunVerifier.js';
import { journalDirOf } from '../journalDir.js';
import { removalPlan, type RunSummary } from '../removal/sweepCli.js';
import type { CliArgs } from './args.js';
import { choicesKeptIn } from './choicesOfTheLine.js';
import { lookupLeftEmptySchema, writtenWithoutFieldsSchema } from './fieldsLeftEmpty.js';

/** The fields a run leaves out and those it renames, per object. */
type FieldChoices = Pick<CliArgs, 'fieldExclusions' | 'fieldMappings'>;

/**
 * What a run's `result` keeps of them, empty when it was told to leave out or
 * rename nothing: a summary that has neither key is of an earlier version.
 */
export function fieldChoicesJson({ fieldExclusions, fieldMappings }: FieldChoices): FieldChoices {
  return { fieldExclusions, fieldMappings };
}

const exclusionsSchema = z.record(z.string(), z.array(z.string()));
const mappingsSchema = z.record(z.string(), z.record(z.string(), z.string()));

const choicesSchema = z.object({
  result: z.object({ fieldExclusions: exclusionsSchema, fieldMappings: mappingsSchema }),
});
/** Where a run that anonymized names its mappings, before 1.96.0 too. */
const anonymizedMappingsSchema = z.object({ fieldMappings: mappingsSchema });

const writtenWithoutSchema = z.object({
  result: z.object({ writtenWithoutFields: writtenWithoutFieldsSchema }),
});
const leftEmptySchema = z.object({
  result: z.object({ lookupsLeftEmptyByFilter: z.array(lookupLeftEmptySchema) }),
});

/** What of a run its verification is told it left out. */
type LeftOut = Pick<
  RunToVerify,
  | 'fieldExclusions'
  | 'fieldMappings'
  | 'leftOutUnknown'
  | 'writtenWithout'
  | 'writtenWithoutUnnamed'
  | 'leftEmptyByFilter'
  | 'leftEmptyByTheRun'
>;

/** What the run was told to leave out, from its summary, or from the journal it was begun with. */
async function choicesOf(
  raw: unknown,
  journal: string | undefined,
  journals: ForgeRunJournal,
): Promise<Partial<FieldChoices> | undefined> {
  const said = choicesSchema.safeParse(raw);
  if (said.success) return said.data.result;
  if (journal === undefined || !existsSync(journal)) return undefined;
  return choicesKeptIn((await journals.headAt(journal))?.resume);
}

/**
 * What the verification of a run is told it left out, renamed or left empty.
 *
 * @param raw - The summary as its file holds it; undefined for a journal,
 *   which keeps the run's choices and none of the lookups its target refused.
 * @param summary - The run read from it.
 */
export async function leftOutOf(
  raw: unknown,
  {
    journal,
    wholeOrg,
    result,
  }: Pick<RunSummary, 'journal' | 'wholeOrg'> & Partial<Pick<RunSummary, 'result'>>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<LeftOut> {
  const choices = await choicesOf(raw, journal, journals);
  const { fieldExclusions } = choices ?? {};
  const { fieldMappings } = choices ?? anonymizedMappingsSchema.safeParse(raw).data ?? {};
  const written = writtenWithoutSchema.safeParse(raw);
  const leftEmpty = leftEmptySchema.safeParse(raw);
  return {
    ...(fieldExclusions ? { fieldExclusions } : {}),
    ...(fieldMappings ? { fieldMappings } : {}),
    ...(choices === undefined || raw === undefined ? { leftOutUnknown: true } : {}),
    ...(written.success
      ? {
          writtenWithout: writtenWithoutByObject(
            written.data.result.writtenWithoutFields,
            result &&
              rowsCreated(
                removalPlan({ result }).map(({ objectApiName, ids }) => ({
                  objectApiName,
                  count: ids.length,
                })),
                result.updatedSourceIds.length,
              ),
          ),
          writtenWithoutUnnamed: refusedOtherThanByFilter(written.data.result.writtenWithoutFields),
        }
      : {}),
    ...(leftEmpty.success
      ? { leftEmptyByFilter: leftEmpty.data.result.lookupsLeftEmptyByFilter }
      : {}),
    // What a clone of the whole org leaves empty and says so: verified from
    // its journal on a scratch org, the synced quote read as a broken lookup.
    leftEmptyByTheRun: lookupsLeftEmptyByTheRun(wholeOrg === true),
  };
}

/**
 * The lookups found empty that the run may have left so, each by its object
 * and field, when what was read of the run does not say which it did. Nothing
 * when it does, or when none was found empty.
 */
export function perhapsLeftOutLines({ objects }: Pick<ForgeRunVerification, 'objects'>): string[] {
  const fields = objects.flatMap(({ objectApiName, emptyPerhapsByTheRun = [] }) =>
    emptyPerhapsByTheRun.map((field) => `${objectApiName}.${field}`),
  );
  if (fields.length === 0) return [];
  return [
    `found empty: ${fields.join(', ')}. The run may have left some of them empty itself: by ` +
      'choice, because the target refused them, or because it was stopped first. What was read of ' +
      'the run does not say which, so all of them are counted among those that do not hold',
  ];
}
