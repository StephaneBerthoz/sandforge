/**
 * What the MCP server says of a run another server handed back, read off the
 * disk: how far its summary says it went, whether another process of this
 * machine still runs it, and the calls that take it up and back.
 *
 * A server knows its own runs only. Asked of a run a second session's server
 * was running, it said that server had ended and the run was stopped, to
 * `run_stop` as well, while the clone went on writing.
 */

import { answered, type ToolResult } from './mcpAnswerDigest.js';
import { readClonePlan } from './mcpClonePlans.js';
import { takeBackWords } from './mcpClonePlanRuns.js';
import type { RunOnDisk, RunSummaryRead } from './mcpRuns.js';

/** What a run's summary says of it so far, as `run_status` says it. */
export function summaryWords(summary: RunSummaryRead, records: number | undefined): string {
  return (
    `${summary.written} records written` +
    (records !== undefined ? ` of the ${records} its plan counted` : '') +
    `, of ${summary.objectsWritten} objects` +
    (summary.failed > 0 ? `, ${summary.failed} refused by the org` : '') +
    (summary.journal !== undefined ? `; its journal is ${summary.journal}` : '')
  );
}

/** How a run that no process runs any longer ended, as its summary says it. */
function endWords(summary: RunSummaryRead | undefined): string {
  switch (summary?.state) {
    case 'running':
      return 'its summary was last written while it ran: it was cut without saying it stopped';
    case 'interrupted':
      return 'it stopped part way, as its summary says';
    case 'failed':
      return 'it ended on an error, as its summary says';
    case 'ended':
      return 'it ended, as its summary says';
    default:
      return 'no summary of it is left';
  }
}

/** Where the run is: with another server of this machine, its script alone, ended, gone with its server, or not known yet. */
function whereWords(handle: string, { meta, heldBy, unsure }: RunOnDisk): string {
  const notHere = `run "${handle}" of ${meta.tool} is not one of this server's`;
  if (unsure !== undefined) {
    return (
      `${notHere}, and whether it goes on is not known yet: the server that started it at ` +
      `${meta.startedAt} has not said so for more than five minutes, and process ${unsure.pid}, ` +
      'its own then, runs. This machine may have just woken up, or that server ended and its ' +
      `process number went to another program. Ask again in ${unsure.againInSeconds} seconds: ` +
      'its file says which by then.'
    );
  }
  if (heldBy?.script === true) {
    return (
      `${notHere}: the server that started it at ${meta.startedAt} has ended without stopping ` +
      `it, and its script still writes (process ${heldBy.pid}).`
    );
  }
  if (heldBy !== undefined) {
    return (
      `${notHere}: another server of this machine started it at ${meta.startedAt} and still ` +
      `runs it (process ${heldBy.pid}).`
    );
  }
  return meta.endedAt !== undefined
    ? `${notHere}: another server of this machine started it at ${meta.startedAt}, and saw it ` +
        `end at ${meta.endedAt}.`
    : `${notHere}: the server that started it at ${meta.startedAt} has ended, which stopped it ` +
        'as Ctrl-C stops it.';
}

/**
 * What is known of the run `handle` another server handed back, `run_stop`
 * having been asked of it (`stop`) or `run_status`. One another process still
 * runs is said so, and `run_stop` of it answers an error: this server cannot
 * stop it. So does it of one that may still run, whose calls are held back too.
 */
export async function offDiskResult(
  journalDir: string,
  handle: string,
  onDisk: RunOnDisk,
  stop: boolean,
): Promise<ToolResult> {
  const { meta, summary, heldBy, unsure } = onDisk;
  const plan = meta.plan !== undefined ? await readClonePlan(journalDir, meta.plan) : undefined;
  const far = summary ? summaryWords(summary, plan?.totalRows) : undefined;
  const run = {
    run: handle,
    state: heldBy !== undefined ? 'elsewhere' : unsure !== undefined ? 'unconfirmed' : 'gone',
    tool: meta.tool,
    startedAt: meta.startedAt,
    ...(meta.endedAt !== undefined ? { endedAt: meta.endedAt } : {}),
    ...(heldBy !== undefined ? { process: heldBy.pid } : {}),
    ...(unsure !== undefined
      ? { process: unsure.pid, askAgainInSeconds: unsure.againInSeconds }
      : {}),
    ...(meta.target !== undefined ? { target: meta.target } : {}),
    ...(meta.plan !== undefined ? { plan: meta.plan } : {}),
    ...(summary ? { summary } : {}),
  };
  const calls = [
    ...(meta.tool === 'clone_org' && meta.plan !== undefined && meta.target !== undefined
      ? [
          `clone_org with plan "${meta.plan}", resume: true and confirm "${meta.target}" takes ` +
            'it up, writing nothing twice.',
        ]
      : []),
    ...(summary?.journal !== undefined && meta.target !== undefined
      ? [takeBackWords(meta.target, summary.journal)]
      : []),
  ];
  const where = whereWords(handle, onDisk);
  if (heldBy === undefined && unsure === undefined) {
    return answered(
      [`${where} ${endWords(summary)}${far !== undefined ? `: ${far}` : ''}.`, ...calls],
      { run },
      false,
    );
  }
  const stopIt =
    heldBy?.script === true
      ? `Only a person can stop it now, by ending process ${heldBy.pid} on this machine, or let it end.`
      : `${heldBy === undefined ? 'If it goes on, it' : 'It'} is stopped from the session that started it: run_stop there, or closing that session.`;
  const lines = [
    where,
    ...(stop ? ['Nothing was stopped: a server stops its own runs only.'] : []),
    ...(far !== undefined ? [`So far: ${far}.`] : []),
    stopIt,
    ...(calls.length > 0 ? ['Once it has ended, and not before:', ...calls] : []),
  ];
  if (!stop) return answered(lines, { run }, false);
  return answered(
    lines,
    { refusal: { code: 'RUN_ELSEWHERE', message: `${where} ${stopIt}` }, run },
    true,
  );
}
