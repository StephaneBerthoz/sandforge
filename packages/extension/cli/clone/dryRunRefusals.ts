/**
 * What a clone's dry run says a real run would be refused for, in the real
 * run's own words and under its code.
 *
 * The real run types its target before it reads a row, and refuses a
 * production org (`productionRefusal`): the dry run did not type it, read a
 * production org, ended on 0 with nothing under `wouldBeRefused`, and the
 * real run after it was refused before its first read. A dry run only reads,
 * so it reads a production org all the same, and names the refusal the real
 * run meets there, as a seed's and a sync's dry runs name theirs.
 *
 * In a module of its own so that the clone only calls it.
 */
import type { Connection } from 'jsforce';
import { productionRefusal, typeOrg, type TypedOrg } from './remove.js';
import { wouldBeRefusedLine, type RunRefusal } from '../runRefused.js';
import { noteRefusal, ORG_UNTYPED } from '../jsonFailure.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';

/** The target a dry run read, typed, and the refusal a real run meets there, when it would. */
export interface DryRunCloneTarget {
  org: TypedOrg;
  /** A production org's: `PRODUCTION_TARGET`, in the real run's words. */
  production?: RunRefusal;
}

/**
 * The target of a clone, typed by `typeOrg`. What it throws goes on out of
 * the clone's `main`, noted under `ORG_UNTYPED` first, as Seed and Sync note
 * an org they cannot tell from a production one: under `--json`, the answer
 * of the failure said `FAILED`, which a pipeline could not tell from a crash.
 */
export async function typeCloneTarget(conn: Connection): Promise<TypedOrg> {
  try {
    return await typeOrg(conn);
  } catch (err: unknown) {
    noteRefusal(ORG_UNTYPED, extractErrorMessage(err));
    throw err;
  }
}

/**
 * Type the target of a dry run as the real run types it, and say the line a
 * production org is refused on by a real run, its code named. A target that
 * cannot be typed ends the dry run as it ends the real run: what `typeOrg`
 * throws goes out of the clone's `main`, noted under `ORG_UNTYPED`.
 */
export async function typeDryRunCloneTarget(
  conn: Connection,
  alias: string,
  say: (line: string) => void,
): Promise<DryRunCloneTarget> {
  const org = await typeCloneTarget(conn);
  const refusal = productionRefusal(alias, org, 'clone');
  if (refusal === undefined) return { org };
  const production: RunRefusal = { code: 'PRODUCTION_TARGET', message: refusal };
  say(`  ${wouldBeRefusedLine(production)}`);
  return { org, production };
}
