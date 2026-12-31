/**
 * What the `dataops_verify` tool of `sandforge mcp` hands an agent of a
 * masking's verification: its attestation — counts and names, never a value
 * nor a record Id — and the SHA-256 of its JSON, which the file
 * `sandforge dataops verify --out` writes holds byte for byte; and the lines
 * a person reads, the Ids of the records a value is left on left out. The
 * page and the terminal list them, to open or mask them again; an agent's
 * context is no place for them. Nor for the filter of a masking that stopped
 * before its end, which its user typed and may name a person: the agent is
 * told that it has one.
 */

import type { MaskingWaiting } from '@sandforge/shared';

import { attestationJson } from '../src/modules/dataops/maskingAttestation.js';
import { byHowTheyEnded, maskingsInWords } from '../src/modules/dataops/maskingsWaiting.js';
import { commandOf } from './invocation.js';
import { isMaskingVerification, verificationLines, withoutRecordIds } from './verificationWords.js';

/** A masking that waits, stopped or ended with something left, as the tool says it: names and counts. */
export type MaskingLeftSaid = Pick<
  MaskingWaiting,
  | 'id'
  | 'setId'
  | 'templateName'
  | 'objects'
  | 'stoppedAt'
  | 'left'
  | 'unanswered'
  | 'goesOn'
  | 'wentToEnd'
  | 'notResumed'
> & { filtered?: true };

/** {@link MaskingLeftSaid} of one the script lists. */
function leftSaidOf(one: MaskingWaiting): MaskingLeftSaid {
  return {
    id: one.id,
    ...(one.setId !== undefined ? { setId: one.setId } : {}),
    ...(one.templateName !== undefined ? { templateName: one.templateName } : {}),
    objects: one.objects,
    ...(one.where !== undefined ? { filtered: true as const } : {}),
    ...(one.stoppedAt !== undefined ? { stoppedAt: one.stoppedAt } : {}),
    ...(one.left !== undefined ? { left: one.left } : {}),
    ...(one.unanswered ? { unanswered: one.unanswered } : {}),
    ...(one.goesOn ? { goesOn: true as const } : {}),
    ...(one.wentToEnd ? { wentToEnd: true as const } : {}),
    ...(one.notResumed !== undefined ? { notResumed: one.notResumed } : {}),
  };
}

/**
 * Those that stopped, in a line, those that went to their end and left what
 * the org refused, in another, then those another process still writes: their
 * records keep their values, whatever the verification found.
 */
function leftLines(waiting: readonly MaskingWaiting[]): string[] {
  const { stopped, ended, on } = byHowTheyEnded(waiting);
  const left = (ones: readonly MaskingWaiting[], how: string): string[] =>
    ones.length > 0
      ? [
          `${ones.length} masking(s) of the org ${how}, and what they left keeps its values, ` +
            `whatever is found here, unless another masking has gone over it since: ` +
            `${maskingsInWords(ones)}. A person carries each on, or gives it up: ${commandOf('dataops')} anonymize, with --resume or --abandon <its id>.`,
        ]
      : [];
  return [
    ...left(stopped, 'stopped before their end'),
    ...left(ended, 'ended with something left'),
    ...(on.length > 0
      ? [
          `${on.length} masking(s) of the org go on in another process, and what they have not ` +
            `masked yet keeps its values, whatever is found here: ${maskingsInWords(on)}.`,
        ]
      : []),
  ];
}

/** A verification as the tool answers it. */
export interface AttestedVerification {
  answer: {
    tool: 'sandforge-dataops';
    command: 'verify';
    verdict: 'clean' | 'left' | 'incomplete';
    sha256: string;
    attestation: unknown;
    /** The maskings of the org that wait, stopped or ended with something left; absent when none does. */
    waiting?: MaskingLeftSaid[];
  };
  lines: string[];
}

/**
 * The verification `sandforge dataops verify --json` printed, as its
 * attestation and its lines; none when it printed none — a refusal, said as
 * the script said it.
 */
export function attestedVerificationOf(stdout: string): AttestedVerification | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const verification = (raw as { verification?: unknown } | null)?.verification;
  if (!isMaskingVerification(verification)) return undefined;
  const { text, sha256 } = attestationJson(verification);
  const listed = (raw as { waiting?: unknown }).waiting;
  const waiting = Array.isArray(listed) ? (listed as MaskingWaiting[]) : [];
  return {
    answer: {
      tool: 'sandforge-dataops',
      command: 'verify',
      verdict: verification.verdict,
      sha256,
      attestation: JSON.parse(text) as unknown,
      ...(waiting.length > 0 ? { waiting: waiting.map(leftSaidOf) } : {}),
    },
    lines: [
      ...verificationLines(withoutRecordIds(verification)),
      `attestation: SHA-256 of its JSON ${sha256}, counts and names, no value and no record Id`,
      ...leftLines(waiting),
    ],
  };
}
