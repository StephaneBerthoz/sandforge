/**
 * What a simulation writes a parent copied from outside the graph through:
 * its reads go to the orgs, and every write comes back as the target would
 * answer it, without reaching it — done, with an id of the simulation's own,
 * or refused on a value of a field the target keeps unique and holds already,
 * in the words it refuses a copy with. The parent is then linked or refused
 * as a real run links or refuses it.
 *
 * Every parent came back written: the dry run counted in rows the run lost
 * with the parent the target refused, and said one written that it linked.
 *
 * Not found: a refusal of anything else — a duplicate rule, a validation
 * rule — which only the write says.
 */

import { ALREADY_EXISTS_ERROR } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { toSaveOutcome, type SaveOutcome } from '../../../core/common/existingRecordMatch.js';
import { logger } from '../../../logger.js';
import { idLists } from '../../dataops/RecordRemoval.js';
import { uniqueValueKey } from '../describeBounds.js';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';

/** A value with a control character in it, which a SOQL literal is not asked with. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f]/;

type Reads = Pick<ForgeExecutorDeps, 'insertRecords' | 'queryRecords' | 'describeFields'>;

/**
 * The deps a simulation writes through, over the run's own.
 *
 * @param idFor - An id of the simulation's own for a record of the object
 *   whose ids begin with the prefix.
 * @param keyPrefixOf - The key prefix of an object in an org; null when unread.
 */
export function simulatedWrites<D extends Reads & Partial<ForgeExecutorDeps>>(
  deps: D,
  idFor: (keyPrefix: string | null) => string,
  keyPrefixOf: (orgId: string, objectName: string) => Promise<string | null>,
): D {
  return {
    ...deps,
    // Nor does it send a job: a write a job would take comes back done too.
    bulkWriteRecords: undefined,
    insertAlone: undefined,
    insertRecords: async (
      orgId: string,
      objectName: string,
      records: Record<string, unknown>[],
    ) => {
      const prefix = await keyPrefixOf(orgId, objectName);
      return Promise.all(
        records.map(
          async (record) =>
            (await refusalOf(deps, orgId, objectName, record)) ?? {
              id: idFor(prefix),
              success: true,
              errors: [],
            },
        ),
      );
    },
  };
}

/**
 * The target's refusal of a record for a value of a unique field one of its
 * records holds, asked a request a field the record fills; undefined when
 * none does, and when the target could not be asked: the log names the field
 * then, without the answer, which quotes the value.
 */
async function refusalOf(
  deps: Reads,
  orgId: string,
  objectName: string,
  record: Record<string, unknown>,
): Promise<SaveOutcome | undefined> {
  const fields = await deps.describeFields(orgId, objectName).catch(() => {
    logger.warn(
      `[forge] dry run: the fields of ${objectName} could not be read — the copy of a parent is ` +
        'counted written, whatever unique value the target holds',
    );
    return [];
  });
  for (const field of fields) {
    const value = record[field.name];
    if (field.unique !== true || !field.createable) continue;
    if (typeof value !== 'string' || value === '' || CONTROL_CHARACTER.test(value)) continue;
    const refused = await heldRefusal(deps, orgId, objectName, field, value).catch(() => {
      logger.warn(
        `[forge] dry run: who holds a value of ${objectName}.${field.name} could not be asked — ` +
          'the copy of a parent is counted written, whether the target holds it or not',
      );
      return undefined;
    });
    if (refused) return refused;
  }
  return undefined;
}

/** The refusal of `value` in `field`, naming the record that holds it. */
async function heldRefusal(
  deps: Reads,
  orgId: string,
  objectName: string,
  field: FieldInfo,
  value: string,
): Promise<SaveOutcome | undefined> {
  const object = assertSoqlIdentifier(objectName);
  const column = assertSoqlIdentifier(field.name);
  const found = await deps.queryRecords(
    orgId,
    `SELECT Id, ${column} FROM ${object} WHERE ${column} IN (${idLists([value]).join('')})`,
  );
  const holder = found.find((row) => {
    const held = row[field.name];
    return typeof held === 'string' && uniqueValueKey(field, held) === uniqueValueKey(field, value);
  });
  if (typeof holder?.['Id'] !== 'string') return undefined;
  return toSaveOutcome(
    {
      success: false,
      errors: [
        {
          statusCode: ALREADY_EXISTS_ERROR,
          message:
            `duplicate value found: ${field.name} duplicates value on record with id: ` +
            holder['Id'],
          fields: [],
        },
      ],
    },
    objectName,
  );
}
