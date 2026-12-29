/**
 * The fields the target requires of a person account alone, among the gaps
 * read from its metadata.
 *
 * An org with person accounts shows each custom field of its contacts on the
 * account too, under `__pc`, and describes one required of a contact as
 * required of an account: of every account, as a describe knows no kind. Only
 * a person account is held to it. Read as it stands, it was said to block
 * every account of a clone from an org without person accounts, whose
 * accounts, all of them companies', then went in; and an environment that
 * refuses to fill an org past a blocking gap was refused for nothing.
 */

import type { ForgeConfig, ForgeGap } from '@sandforge/shared';
import { accountNamesOf, isRecordScoped } from '@sandforge/shared';
import {
  ACCOUNT,
  PERSON_ACCOUNT_FLAG,
  isPersonAccountField,
} from '../../core/common/platformRecords.js';

/** What of a run's config tells which accounts it may copy. */
type AccountsScope = Partial<
  Pick<ForgeConfig, 'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'maxRecordsPerObject'>
>;

/** An account's id, as a query may hold it. */
const ACCOUNT_ID = /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;

/** The account a run clones, when its config names one record and it is one. */
function rootAccountOf(scope: AccountsScope): string | undefined {
  const { inputMode, recordId } = scope;
  return inputMode === 'record' && recordId !== undefined && ACCOUNT_ID.test(recordId)
    ? recordId
    : undefined;
}

/**
 * Whether the source holds a person account: the one the run clones, when it
 * clones an account, any one otherwise. One row at most.
 */
export function personAccountSoql(rootAccount: string | undefined): string {
  const root = rootAccount === undefined ? '' : ` AND Id = '${rootAccount}'`;
  return `SELECT Id FROM ${ACCOUNT} WHERE ${PERSON_ACCOUNT_FLAG} = true${root} LIMIT 1`;
}

/**
 * `gaps`, in their order, those on a field only a person account holds said of
 * the person accounts the run copies.
 *
 * - The source has no person accounts, or holds none: no account the run
 *   writes is one, and the gap goes.
 * - The run clones a person account, or the whole table, which holds some: it
 *   refuses rows, as it did, those of the person accounts
 *   (`personAccountsOnly`).
 * - The run clones other records, or stops at a number of rows: a person
 *   account may be among the accounts it reaches, and the gap warns. So does
 *   one the source could not be asked about.
 *
 * A company's name, which the target asks of no person account, warns too of a
 * run that clones a person account: the accounts it leads to may be companies'.
 *
 * @param gaps - The gaps of an object, as the target's describe gives them.
 * @param run.source - The fields of the object in the source.
 * @param run.target - Those of the target, which tell whether it has person accounts.
 * @param run.scope - What the run copies.
 * @param run.ask - Whether the source answers a row to a query; sent once at
 *   most, only when such a gap is there and the source knows person accounts.
 */
export async function gapsHeldToPersonAccounts(
  gaps: readonly ForgeGap[],
  run: {
    source: ReadonlyArray<{ name: string }>;
    target: ReadonlyArray<{ name: string }>;
    scope: AccountsScope;
    ask: (soql: string) => Promise<boolean>;
  },
): Promise<ForgeGap[]> {
  const personOnly = (gap: ForgeGap): boolean =>
    gap.kind === 'required_field_missing' &&
    gap.objectApiName === ACCOUNT &&
    gap.field !== undefined &&
    isPersonAccountField(gap.field);
  const root = rootAccountOf(run.scope);
  const companyName = accountNamesOf(ACCOUNT, run.target)?.business.name;
  const companyOnly = (gap: ForgeGap): boolean =>
    root !== undefined &&
    gap.kind === 'required_field_missing' &&
    gap.objectApiName === ACCOUNT &&
    gap.field !== undefined &&
    gap.field === companyName;
  if (!gaps.some((gap) => personOnly(gap) || companyOnly(gap))) return [...gaps];
  const others = gaps.filter((gap) => !personOnly(gap));
  if (!run.source.some((field) => field.name === PERSON_ACCOUNT_FLAG)) return others;
  const holds = await run.ask(personAccountSoql(root)).catch(() => undefined);
  // The account cloned is a company's: the accounts it hangs from or leads to may be persons.
  if (holds === false && root === undefined) return others;
  const whole = !isRecordScoped(run.scope) && run.scope.maxRecordsPerObject === undefined;
  const surely = holds === true && (whole || root !== undefined);
  return gaps.map((gap): ForgeGap => {
    if (personOnly(gap)) {
      return {
        ...gap,
        severity: surely ? gap.severity : 'warning',
        detail: { ...gap.detail, personAccountsOnly: true },
      };
    }
    return companyOnly(gap) && holds !== false ? { ...gap, severity: 'warning' } : gap;
  });
}
