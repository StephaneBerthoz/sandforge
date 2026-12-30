/**
 * The other runs of this machine that wrote to the target while the calls a
 * clone's journal leaves open may have run, as a resume or a removal of it is
 * told of them (`InFlightTarget.otherRuns`): what one of them names is none of
 * the calls', and what one names none of is nobody's to say.
 */
import type { RunsDuring } from '../../src/modules/forge/runsBesideCalls.js';
import { runNotRead } from '../../src/modules/forge/runsNotRead.js';
import { otherRunsOf } from '../removal/sweepCli.js';

export function runsBesideClone(clone: {
  /** The target, by its Organization Id, and the alias a Sync or a Seed run file may name it by alone. */
  organizationId: string;
  alias: string;
  /** Its journal: a copy of it is no other run. */
  journal: string;
  /** The folder the runs are kept in: this machine's unless told. */
  journalDir?: string;
}): RunsDuring {
  const { journal, ...org } = clone;
  return (calls) =>
    otherRunsOf({ ...org, span: calls, own: { journal, ids: [] }, calls: [calls] }).catch(() => [
      runNotRead(),
    ]);
}
