/**
 * What a connection that failed shows from the outside. The two signs that
 * tell its causes apart — another `sf` than the terminal's, a security tool
 * that holds its output, a slow machine — and that a public report may say:
 * the message itself names folders and users.
 */
export interface ConnectionSymptoms {
  /** The CLI ended and nothing it printed reached the extension. */
  noOutput: boolean;
  /** A run, or the page's own wait, reached its time limit. */
  timeLimit: boolean;
}

/** How the connection's own sentences say that the CLI printed nothing. */
const NO_OUTPUT = /printed nothing|failed with no output|\(0 chars\)|failed without saying why/i;

/** How they say that a run was stopped at its limit. */
const TIME_LIMIT = /did not (?:finish|answer) within \d|\bits \d+ s limit/i;

/** The codes that mean it by themselves: the CLI's check, and the page's own wait. */
const TIME_LIMIT_CODES: readonly string[] = ['SF_CLI_TIMED_OUT', 'REQUEST_TIMED_OUT'];

/**
 * Read the two signs in the failure the extension answered with.
 *
 * @param message - The message of the failure, as the extension wrote it.
 * @param code - Its code.
 */
export function connectionSymptomsOf(
  message: string | null | undefined,
  code: string | null | undefined,
): ConnectionSymptoms {
  return {
    noOutput: NO_OUTPUT.test(message ?? ''),
    timeLimit: TIME_LIMIT.test(message ?? '') || TIME_LIMIT_CODES.includes(code ?? ''),
  };
}
