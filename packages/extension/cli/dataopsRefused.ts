/**
 * What refused a DataOps run the handler answered `dataops:error`, for the
 * line and the JSON the command ends on.
 *
 * A refusal the command read before the run went under `refused`, its code on
 * stderr. One the handler decided as the run began did not: of two maskings
 * of an org started in the same second, the one that lost said the right
 * sentence, and its code was in `posted[].payload.code` alone, where no
 * script looks. So did a set of slices of the template left open.
 */
import { hasWritten } from '../src/core/connection/refusedSession.js';
import type { RunRefusal } from './runRefused.js';

/** A message the handler posted, as the command keeps it. */
export interface AnsweredByTheHandler {
  type?: string;
  payload?: Record<string, unknown>;
}

/** A handler's code for whatever failed it, which names no reason. */
const NAMES_NO_REASON = /^(?:UNKNOWN|[A-Z_]+_ERROR)$/;

/** `value` as a refusal, when it holds a code and its words. */
function refusalIn(value: unknown): RunRefusal | undefined {
  const { code, message, retryAt } = (value ?? {}) as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return undefined;
  return { code, message, ...(typeof retryAt === 'string' ? { retryAt } : {}) };
}

/**
 * Whether the run wrote nothing. A masking counts its objects before it
 * writes to any: an answer with none was refused before that, though the
 * mute it asked for was held and given back. Past it, none of its records
 * was written over, and no org took a write.
 */
function wroteNothing(payload: Record<string, unknown>, orgWrote: () => boolean): boolean {
  if (!orgWrote()) {
    const objects = Array.isArray(payload.objects) ? payload.objects : [];
    return objects.every(
      (each: { processed?: number; alreadyMasked?: number; failed?: number }) => {
        const written = (each.processed ?? 0) - (each.alreadyMasked ?? 0);
        return written <= 0 && (each.failed ?? 0) === 0;
      },
    );
  }
  return payload.objects === undefined && payload.mutedAutomation !== undefined;
}

/**
 * The refusals of a run that wrote nothing, the first one the answer's own;
 * none of an answer that is no error, of a failure with no reason to name,
 * or of a run that wrote.
 *
 * @param orgWrote - Whether an org took a write of this command.
 */
export function refusalsAnswered(
  answer: AnsweredByTheHandler,
  orgWrote: () => boolean = hasWritten,
): RunRefusal[] {
  if (answer.type !== 'dataops:error') return [];
  const payload = answer.payload ?? {};
  const first = refusalIn(payload);
  if (!first || NAMES_NO_REASON.test(first.code) || !wroteNothing(payload, orgWrote)) return [];
  const also = Array.isArray(payload.alsoRefused) ? payload.alsoRefused : [];
  return [first, ...also.flatMap((each) => refusalIn(each) ?? [])];
}
