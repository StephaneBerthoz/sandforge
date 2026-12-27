/**
 * A command that reads one org and writes to, or compares with, another,
 * given the same org under two names: an alias and its username, or two
 * aliases of one org. Two words that differ passed for two orgs, and a clone
 * wrote copies of its records into the org it read them from. The page of
 * each keeps its run disabled then.
 *
 * Told by the ids `sf` shows of the two orgs, before either is asked
 * anything: a dry run is refused too.
 */
import { saidLine } from './saidLine.js';
import type { SfOrg } from './sfSession.js';

/** What is read of an org to tell it from another. */
type OrgNamed = Pick<SfOrg, 'alias' | 'orgId'>;

/** Exit code of a bad command line, as each command documents it. */
export const ONE_ORG_EXIT = 2;

/**
 * Why a command is refused when `source` and `target` are one org, or
 * nothing when they are two, or when an id is not known.
 *
 * @param why - What the command does with two orgs, after a colon.
 */
export function oneOrgTwiceRefusal(
  source: OrgNamed,
  target: OrgNamed,
  why: string,
): string | undefined {
  const same =
    source.alias === target.alias ||
    (source.orgId !== undefined &&
      target.orgId !== undefined &&
      source.orgId.slice(0, 15) === target.orgId.slice(0, 15));
  if (!same) return undefined;
  const named =
    source.alias === target.alias
      ? `--source and --target both name ${target.alias}`
      : `--source ${source.alias} and --target ${target.alias} are the same org, by the ` +
        'Organization Id of each';
  return `${named}: ${why}. Give --target the alias of another org. Nothing was read or written.`;
}

/** End a command given one org twice: its line on stderr, exit {@link ONE_ORG_EXIT}. */
export function refuseOneOrgTwice(source: OrgNamed, target: OrgNamed, why: string): void {
  const refusal = oneOrgTwiceRefusal(source, target, why);
  if (refusal === undefined) return;
  process.stderr.write(`${saidLine(refusal)}\n`);
  process.exit(ONE_ORG_EXIT);
}
