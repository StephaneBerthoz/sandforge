/**
 * Of the records a masking left because they came while it was under way, how
 * many the user it writes as created.
 *
 * A flow that adds a record to a masked object at each update makes every
 * masking leave some: the run counted them with what a colleague had added,
 * and said to run again, which starts the flow again. What a flow or a trigger
 * makes in the save of a record is created by the user who saves it, so the
 * creator the org gives each record, held to the user of the session, tells
 * the two apart. They stay counted and named with the others: they may hold
 * the values the flow copied.
 *
 * Who the session is, is asked once, and of a run that left some alone. What
 * the org does not say is not told: nothing is counted, rather than none.
 */

import { idKey } from '../forge/sample/sampleRank.js';
import { dataOpsSaid, type DataOpsVoice, type MuteWay } from './dataOpsAutomation.js';
import type { MaskingTally } from './maskingTally.js';

/** The field an org names a record's creator in. */
const CREATED_BY = 'CreatedById';

/** What is asked of the org. */
export interface RunUserOrg {
  /** The fields the user reads of an object. */
  fields(objectApiName: string): Promise<ReadonlyArray<{ name: string }>>;
  /** The user the run writes as, by Id; undefined when the org does not say. */
  runUser(): Promise<string | undefined>;
}

/** See the module's comment. */
export class CreatedByRunUser {
  private user: Promise<string | undefined> | undefined;

  constructor(private readonly org: RunUserOrg) {}

  /** The fields a read of the records that came is made with: their creator too, where the object shows it. */
  async select(objectApiName: string): Promise<string> {
    const fields = await this.org.fields(objectApiName).catch(() => []);
    return fields.some(({ name }) => name === CREATED_BY) ? `Id, ${CREATED_BY}` : 'Id';
  }

  /**
   * Count in `tally` those of these records the user created.
   *
   * @param rows - Records the run left, read with {@link select}.
   * @returns Their Ids.
   */
  async count(
    tally: MaskingTally,
    rows: ReadonlyArray<Record<string, unknown>>,
  ): Promise<string[]> {
    const told = rows.filter((row) => typeof row[CREATED_BY] === 'string');
    if (told.length === 0) return [];
    const user = await (this.user ??= this.org.runUser());
    if (user === undefined) return [];
    const own = told.filter((row) => idKey(String(row[CREATED_BY])) === idKey(user));
    tally.createdByRunUser = (tally.createdByRunUser ?? 0) + own.length;
    return own.map((row) => String(row.Id));
  }
}

/** An object of a masking's end, and how many of the records it left the run's user created. */
export type LeftByRunUser = Pick<MaskingTally, 'objectApiName' | 'createdByRunUser'>;

/**
 * What a masking's end says of the records it left that its own user created,
 * and what makes a run without them. Empty when there are none, and begun with
 * a space.
 *
 * @param mute - Whether the run muted, or may be asked to.
 * @param voice - Whose words it is said in (`dataOpsSaid`).
 */
export function createdByRunUserSentence(
  objects: readonly LeftByRunUser[],
  mute: MuteWay,
  voice?: DataOpsVoice,
): string {
  const own = objects.filter(({ createdByRunUser = 0 }) => createdByRunUser > 0);
  if (own.length === 0) return '';
  const records = own.reduce((sum, { createdByRunUser = 0 }) => sum + createdByRunUser, 0);
  const named = own.map((o) => `${o.objectApiName} ${o.createdByRunUser}`).join(', ');
  const ways: Record<MuteWay, string> = {
    offered:
      'With --mute-automation, the automation the org has a bypass for makes none; turn off the ' +
      'rest while the masking runs.',
    muted:
      'The mute left running what the org has no bypass for: turn that off while the masking runs.',
    none: 'Turn off what makes them while the masking runs.',
  };
  return (
    ` Of the records left, ${records} were created by the user this run writes as (${named}), most likely by ` +
    'a flow or a trigger its updates start: another run would leave new ones. ' +
    dataOpsSaid(ways[mute], voice)
  );
}
