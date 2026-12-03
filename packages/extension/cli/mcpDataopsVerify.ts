/**
 * What the `dataops_verify` tool of `sandforge mcp` hands an agent of a
 * masking's verification: its attestation — counts and names, never a value
 * nor a record Id — and the SHA-256 of its JSON, which the file
 * `sandforge dataops verify --out` writes holds byte for byte; and the lines
 * a person reads, the Ids of the records a value is left on left out. The
 * page and the terminal list them, to open or mask them again; an agent's
 * context is no place for them.
 */

import { attestationJson } from '../src/modules/dataops/maskingAttestation.js';
import { isMaskingVerification, verificationLines, withoutRecordIds } from './verificationWords.js';

/** A verification as the tool answers it. */
export interface AttestedVerification {
  answer: {
    tool: 'sandforge-dataops';
    command: 'verify';
    verdict: 'clean' | 'left' | 'incomplete';
    sha256: string;
    attestation: unknown;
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
  return {
    answer: {
      tool: 'sandforge-dataops',
      command: 'verify',
      verdict: verification.verdict,
      sha256,
      attestation: JSON.parse(text) as unknown,
    },
    lines: [
      ...verificationLines(withoutRecordIds(verification)),
      `attestation: SHA-256 of its JSON ${sha256}, counts and names, no value and no record Id`,
    ],
  };
}
