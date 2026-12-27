/**
 * Why `sf` gave no answer to read: it is not installed, it ended without an
 * error and printed nothing, or it was stopped at its limit.
 */
export type SfNoAnswer = 'missing' | 'silent' | 'timeout';

/**
 * `sf` gave no answer, which says nothing of the org it was asked for: the
 * next command would fare the same. A read made of several commands stops at
 * the first one, where it went on to the others and waited for each.
 */
export class SfNoAnswerError extends Error {
  /** @param timeoutMs - The limit it was stopped at, for `timeout`. */
  constructor(
    readonly why: SfNoAnswer,
    message: string,
    readonly timeoutMs?: number,
  ) {
    super(message);
    this.name = 'SfNoAnswerError';
  }
}

/** What `/bin/sh` says of an `sf` it does not find: `/bin/sh: 1: sf: not found`. */
const SH_KNOWS_NO_SF = /\bsh: (?:(?:line )?\d+: )?sf: (?:command )?not found/;

/**
 * Whether `sf` could not be started at all. Node says ENOENT; on Windows the
 * line goes through `cmd.exe`, which starts, knows no `sf` and ends on 9009.
 * A line whose output goes to files is run by `/bin/sh` elsewhere, which ends
 * on 127: so does an `sf` that does not know the command, and the words tell.
 *
 * @param err - What the run failed with: Node's `code`, or `status` for its
 *   exit code, and what it printed on `stderr`.
 */
export function sfIsMissing(err: unknown, platform: NodeJS.Platform = process.platform): boolean {
  const failed = (typeof err === 'object' && err !== null ? err : {}) as {
    code?: unknown;
    status?: unknown;
    stderr?: unknown;
  };
  if (failed.code === 'ENOENT') return true;
  const said = String(failed.stderr ?? '');
  if (platform !== 'win32') return SH_KNOWS_NO_SF.test(said);
  return (
    failed.status === 9009 ||
    failed.code === 9009 ||
    /is not recognized as an internal or external command/i.test(said)
  );
}
