/**
 * Where a masking run is, read from the step its progress names: the
 * extension says it in English, `Anonymized Contact (412/1000)`, and of a run
 * in slices `Backing up Contact slice 2 of about 4` before a slice is masked,
 * then `Anonymized Contact slice 2 of about 4 (412/1000)` as its rows are; a
 * resumed slice may name no `of about`. The page says it in the interface
 * language.
 */
export type SliceProgress =
  | { phase: 'maskingWhole'; object: string; done: number; total: number }
  | { phase: 'backingUp'; object: string; index: number; about?: number }
  | {
      phase: 'masking';
      object: string;
      index: number;
      about?: number;
      done: number;
      total: number;
    };

const BACKING_UP = /^Backing up (\S+) slice (\d+)(?: of about (\d+))?$/;
const MASKING_WHOLE = /^Anonymized (\S+) \((\d+)\/(\d+)\)$/;
const MASKING = /^Anonymized (\S+) slice (\d+)(?: of about (\d+))? \((\d+)\/(\d+)\)$/;

/** The object, the slice and the phase a progress step names, or undefined for another step. */
export function sliceProgressOf(step: string | undefined): SliceProgress | undefined {
  if (step === undefined) return undefined;
  const backingUp = BACKING_UP.exec(step);
  if (backingUp) {
    return {
      phase: 'backingUp',
      object: backingUp[1],
      index: Number(backingUp[2]),
      ...(backingUp[3] !== undefined ? { about: Number(backingUp[3]) } : {}),
    };
  }
  const whole = MASKING_WHOLE.exec(step);
  if (whole) {
    return {
      phase: 'maskingWhole',
      object: whole[1],
      done: Number(whole[2]),
      total: Number(whole[3]),
    };
  }
  const masking = MASKING.exec(step);
  if (masking) {
    return {
      phase: 'masking',
      object: masking[1],
      index: Number(masking[2]),
      ...(masking[3] !== undefined ? { about: Number(masking[3]) } : {}),
      done: Number(masking[4]),
      total: Number(masking[5]),
    };
  }
  return undefined;
}
