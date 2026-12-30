/**
 * The org a dry run of a command that writes reads, typed as the real run it
 * stands for types it before anything else (`refuseProductionTarget`).
 *
 * A seed's dry run did not type its org: it read a production org, answered
 * as if a real run would go — exit 0, nothing under `wouldBeRefused` — and
 * the real run after it was refused before its first read. A dry run only
 * reads, so it reads a production org all the same, and says under
 * `wouldBeRefused` the refusal the real run meets there, `PRODUCTION_TARGET`.
 * An org that will not say what it is refuses the dry run as it refuses the
 * real run, the same words under `ORG_UNTYPED`: nothing the dry run went on
 * to read could say whether a real run would go.
 */

import type { Connection } from 'jsforce';
import { refusedLine, refusedSummary, type RunRefusal } from './runRefused.js';
import {
  REFUSED_EXIT,
  productionTargetRefusal,
  typeTarget,
  untypedTargetCode,
  untypedTargetRefusal,
  type RefusingCommand,
  type TypedTarget,
} from './targetKind.js';

/** The org a dry run reads, and the refusal a real run meets there, when it would. */
export interface DryRunTarget {
  org: TypedTarget;
  /** A production org's: `PRODUCTION_TARGET`, in the real run's words. */
  production?: RunRefusal;
}

/** How a refused dry run is said: with `--json`, its summary on stdout too. */
export interface DryRunSaid {
  json: boolean;
  tool: string;
  elapsedMs: () => number;
}

/**
 * Type the org a dry run reads, as the real run types it. An org that will
 * not say what it is ends the dry run as it ends the real run: its line on
 * stderr under `ORG_UNTYPED` (the code of what refused the call on the
 * way, a proxy or a certificate), with `--json` its refused summary on stdout,
 * exit {@link REFUSED_EXIT}, before anything else is read.
 */
export async function typeDryRunTarget(
  conn: Pick<Connection, 'query'>,
  alias: string,
  command: RefusingCommand,
  said: DryRunSaid,
): Promise<DryRunTarget> {
  let org: TypedTarget;
  try {
    org = await typeTarget(conn);
  } catch (err: unknown) {
    const refused: RunRefusal = {
      code: untypedTargetCode(err),
      message: untypedTargetRefusal(alias, err, command),
    };
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (said.json) {
      process.stdout.write(
        refusedSummary(
          { tool: said.tool, target: alias, dryRun: true, elapsedMs: said.elapsedMs() },
          refused,
        ),
      );
    }
    return process.exit(REFUSED_EXIT);
  }
  const production = productionTargetRefusal(alias, org, command);
  return production === undefined
    ? { org }
    : { org, production: { code: 'PRODUCTION_TARGET', message: production } };
}
