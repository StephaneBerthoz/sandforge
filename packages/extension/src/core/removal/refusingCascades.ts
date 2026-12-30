/**
 * The lookups whose describe says the parent's delete takes the records
 * along — `cascadeDelete`, `restrictedDelete` beside it — where the org was
 * seen to refuse that delete while one lives: one table, read by the emptying
 * (`emptyRelations.ts`) and by the checkpoint and its rewind
 * (`checkpointFields.ts`, `rewindPlan.ts`), which met the same refusal.
 *
 * - an entitlement's account: "Your attempt to delete … could not be
 *   completed because it is associated with the following entitlements"
 *   (`DELETE_FAILED`), on the emptying of a scratch org whose account held
 *   one, its dry run having said the entitlement went along;
 * - an order's account, while the order is activated: "associated with the
 *   following active orders";
 * - an opportunity's account, while it holds a closed won one: "some
 *   opportunities of this account were closed won", in a removal of a clone.
 *
 * A price's product, flagged the same way, takes its standard prices along
 * (seen live): it is no entry here.
 */

/**
 * How the org meets the delete of a parent its describe says takes the
 * records along, where it refuses it while some of them live.
 *
 * - `always`: whatever the records are. The records go before their parent,
 *   as those of a lookup that refuses the delete do, and no undo brings them
 *   back once their parent has gone too (F41);
 * - `pastDraft`: while a record is past Draft. It is set back to Draft before
 *   the first delete, and it then goes along (P8, `setBackToDraftOf`);
 * - `closedWon`: while an opportunity is closed won. Nothing sets it back:
 *   the records that refuse are counted by their `rows` before anything is
 *   deleted, blocking their parent or said beyond Undo. Whether a user the
 *   org lets delete accounts holding them meets it was not seen: the refusal
 *   is read as the org gave it, for anyone.
 */
export type RefusedWhile = 'always' | 'pastDraft' | 'closedWon';

/** One lookup of the table: see the module's comment. */
export interface RefusingCascade {
  child: string;
  field: string;
  parent: string;
  refused: RefusedWhile;
  /**
   * Of an entry nothing is done about before the first delete, the records
   * of `child` that refuse the parent's delete, by a checkbox they hold:
   * they are counted, and said, before anything is deleted.
   */
  rows?: { field: string; value: boolean };
}

/** The table: see the module's comment. */
export const REFUSING_CASCADES: readonly RefusingCascade[] = [
  { child: 'Entitlement', field: 'AccountId', parent: 'Account', refused: 'always' },
  { child: 'Order', field: 'AccountId', parent: 'Account', refused: 'pastDraft' },
  {
    child: 'Opportunity',
    field: 'AccountId',
    parent: 'Account',
    refused: 'closedWon',
    rows: { field: 'IsWon', value: true },
  },
];

/**
 * Whether the org refuses the delete of the record `child`'s `field` names
 * while any record of `child` names it, whatever the describe says — the
 * table's `always` entries — the parent's name checked when given. Names are
 * compared without their case, as the org gives them.
 */
export function alwaysRefused(child: string, field: string, parent?: string): boolean {
  const [c, f, p] = [child, field, parent ?? ''].map((name) => name.toLowerCase());
  return REFUSING_CASCADES.some(
    (entry) =>
      entry.refused === 'always' &&
      entry.child.toLowerCase() === c &&
      entry.field.toLowerCase() === f &&
      (parent === undefined || entry.parent.toLowerCase() === p),
  );
}

/**
 * Lookups flagged both ways — `cascadeDelete` and `restrictedDelete` — whose
 * records the org was seen to take along all the same: a price's product.
 */
const TAKEN_ALONG: ReadonlyArray<{ child: string; field: string; parent: string }> = [
  { child: 'PricebookEntry', field: 'Product2Id', parent: 'Product2' },
];

const ORDER = 'order';
/** The orders the org refuses to delete, and those it deletes. */
const ACTIVATED = "StatusCode != 'Draft'";
const DRAFT = "StatusCode = 'Draft'";

/**
 * Which records of an object the org refuses to delete for what they are
 * themselves, as a condition: an activated order keeps itself and its
 * products — "unable to modify activated order: cannot delete order, or add
 * or remove order products" — until it is back to Draft (P8).
 */
export function refusedForItself(objectApiName: string): string | undefined {
  const name = objectApiName.toLowerCase();
  if (name === ORDER) return ACTIVATED;
  return name === 'orderitem' ? `Order.${ACTIVATED}` : undefined;
}

/** The records of a lookup that stand in the way of their parent's delete. */
export interface DeleteRefusal {
  /**
   * `refused`: the org refuses the delete while one of them is there;
   * `activated`: it refuses it until they are set back to Draft, and refuses
   * theirs until then too; `maybe`: its describe says that it may refuse the
   * delete and that it may take them along, and which was not seen.
   */
  how: 'refused' | 'activated' | 'maybe';
  /** Which of the lookup's records, as a condition; every one when absent. */
  rows?: string;
}

/** What the org does of the delete of a record a lookup's records name. */
export interface DeleteAnswer {
  /** It takes them along: those of `alongRows`, as a condition; every one when absent. */
  along: boolean;
  alongRows?: string;
  /** What it refuses the delete for: nothing, when empty. */
  refusals: DeleteRefusal[];
}

/** A lookup of a describe, as the delete of the record it names reads it. */
interface ReadRelationship {
  childSObject: string;
  field: string;
  cascadeDelete?: boolean;
  restrictedDelete?: boolean;
}

/** {@link deleteMeets}, before the status of an order is looked at. */
function flagsMean(relationship: ReadRelationship, parent: string): DeleteAnswer {
  const same = (entry: { child: string; field: string; parent: string }): boolean =>
    entry.child.toLowerCase() === relationship.childSObject.toLowerCase() &&
    entry.field.toLowerCase() === relationship.field.toLowerCase() &&
    entry.parent.toLowerCase() === parent.toLowerCase();
  const known = REFUSING_CASCADES.find(same);
  if (known?.refused === 'always') return { along: false, refusals: [{ how: 'refused' }] };
  if (known?.refused === 'pastDraft') return { along: true, refusals: [] };
  if (known?.rows) {
    const { field: flag, value } = known.rows;
    return {
      along: true,
      alongRows: `${flag} = ${String(!value)}`,
      refusals: [{ how: 'maybe', rows: `${flag} = ${String(value)}` }],
    };
  }
  const along = relationship.cascadeDelete === true;
  if (relationship.restrictedDelete !== true) return { along, refusals: [] };
  if (!along) return { along, refusals: [{ how: 'refused' }] };
  return TAKEN_ALONG.some(same)
    ? { along, refusals: [] }
    : { along: false, refusals: [{ how: 'maybe' }] };
}

/**
 * What the org does of the delete of a record the lookup's records name, read
 * on its describe and on what the org was seen to refuse: takes them along,
 * refuses it for some of them, or neither (the lookup is emptied).
 *
 * An activated order refuses it by whatever lookup it names the record,
 * and its own delete with it: it is told from a draft one, which goes along
 * or can be deleted first.
 */
export function deleteMeets(relationship: ReadRelationship, parent: string): DeleteAnswer {
  const answer = flagsMean(relationship, parent);
  const { along, refusals } = answer;
  const holds = along || refusals.length > 0;
  if (relationship.childSObject.toLowerCase() !== ORDER || !holds) return answer;
  return {
    along,
    ...(along ? { alongRows: DRAFT } : {}),
    refusals: [
      { how: 'activated', rows: ACTIVATED },
      ...refusals.map(({ how }) => ({ how, rows: DRAFT })),
    ],
  };
}
