/**
 * The relation a target made with a contact a run has just created, to which a
 * colleague gives a role as the run's update of it goes out. The target
 * refuses the update held to a date before that change, as a real one does,
 * and takes any other.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';

const MADE = '2026-01-05T10:00:00.000Z';
const EDITED = '2026-01-05T12:00:00.000Z';
/** The role the colleague gives it. */
export const THEIR_ROLE = 'Influencer';

/** What a target says of an update refused, or took. */
interface Answer {
  id: string;
  success: boolean;
  errors: string[];
  error?: string;
  errorDetails?: Array<{ statusCode: string; message: string; fields: string[] }>;
}

export function editedRelation(relation: Readonly<Record<string, unknown>>) {
  let record: Record<string, unknown> = { ...relation, CreatedDate: MADE, LastModifiedDate: MADE };
  let edited = false;
  return {
    /** The relation, as the target holds it now. */
    held: () => record,
    query: async (): Promise<Array<Record<string, unknown>>> => [{ ...record }],
    update: async (
      rows: readonly Record<string, unknown>[],
      condition?: WriteCondition,
    ): Promise<Answer[]> => {
      if (!edited) record = { ...record, Roles: THEIR_ROLE, LastModifiedDate: EDITED };
      edited = true;
      return rows.map(({ Id, ...fields }) => {
        if (
          condition &&
          condition.unmodifiedSince < Date.parse(String(record['LastModifiedDate']))
        ) {
          const { statusCode, message } = CHANGED_SINCE_REFUSAL;
          return {
            id: String(Id),
            success: false,
            error: `${statusCode}: ${message}`,
            errors: [`${statusCode}: ${message}`],
            errorDetails: [{ statusCode, message, fields: [] }],
          };
        }
        record = { ...record, ...fields };
        return { id: String(Id), success: true, errors: [] };
      });
    },
  };
}
