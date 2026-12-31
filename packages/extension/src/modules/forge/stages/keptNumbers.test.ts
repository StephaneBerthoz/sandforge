import { describe, expect, it } from 'vitest';

import type { AddressKept } from '../../../core/common/contactPointLists.js';
import { FictionalNumbers } from '../../dataops/fictionalNumbers.js';
import { ContactPointNeutralizer } from './ContactPointNeutralizer.js';

/*
 * The numbers a run gave, for the part that takes it up: about one in eight of
 * two thousand is drawn again because another number of the run has its first
 * draw, and a part that has met none of the others would give it that one.
 */

const NUMBERS = Array.from({ length: 2_000 }, (_, at) => `01 98 ${String(700_000 + at * 7)}`);

const fresh = (): ContactPointNeutralizer =>
  new ContactPointNeutralizer('run-key', { anyWriting: true });

/** What a run gave, and what it kept of it. */
function firstPart(give: (run: ContactPointNeutralizer) => void): AddressKept[] {
  const kept: AddressKept[] = [];
  const run = fresh();
  run.tell((one) => kept.push(one));
  give(run);
  return kept;
}

describe('the numbers a run gave, for the part that takes it up', () => {
  it('are given again whatever the order the records come in, and to no other number', () => {
    const first = new Map<string, string | null>();
    const kept = firstPart((run) => {
      for (const number of NUMBERS.slice(0, 1_000)) first.set(number, run.phone(number));
    });
    const second = fresh();
    second.goOnFrom(kept);

    const others = NUMBERS.slice(1_000).map((number) => second.phone(number));
    for (const [number, made] of first) expect(second.phone(number)).toBe(made);
    expect(new Set([...others, ...first.values()]).size).toBe(NUMBERS.length);
    // Without what the first part kept, some come out otherwise.
    const alone = fresh();
    for (const number of NUMBERS.slice(1_000)) alone.phone(number);
    expect([...first].filter(([number, made]) => alone.phone(number) !== made)).not.toEqual([]);
  });

  it('are those of the field for a text, and those of the text for a field met after it', () => {
    let inAText: string | null = null;
    let inAField: string | null = null;
    const kept = firstPart((run) => {
      inAText = run.inAText('+33 1 98 76 54 32');
      inAField = run.phone('01 98 76 54 33');
    });
    const second = fresh();
    second.goOnFrom(kept);

    expect(second.phone('+33198765432')).toBe(inAText);
    expect(second.inAText('+33 1 98 76 54 33')).toBe(
      `+33${String(inAField).replace(/ /g, '').slice(1)}`,
    );
  });

  it('keep the two of two countries apart, and one read with no country and then with it as one', () => {
    let french: string | null = null;
    let spanish: string | null = null;
    const kept = firstPart((run) => {
      french = run.phone('01 98 76 54 32');
      run.phone('+33 1 98 76 54 32');
      spanish = run.phone('+34 198 765 432');
    });
    const second = fresh();
    second.goOnFrom(kept);

    expect(second.phone('+34 198 765 432')).toBe(spanish);
    expect(second.phone('01 98 76 54 32')).toBe(french);
  });

  it('say nothing of the org’s numbers', () => {
    const kept = firstPart((run) => {
      run.phone('01 98 76 54 32');
      run.inAText('06 12 34 56 78');
    });

    expect(kept).toHaveLength(2);
    expect(JSON.stringify(kept)).not.toMatch(/98 ?76|987654|345678/);
  });

  it('are given again by a masking in place, past the range too', () => {
    const kept: AddressKept[] = [];
    const first = new FictionalNumbers('run-key', true);
    first.tell((one) => kept.push(one));
    const made = NUMBERS.slice(0, 1_000).map((number) => first.over(number));
    const second = new FictionalNumbers('run-key', true);
    second.goOnFrom(kept);

    expect(
      NUMBERS.slice(0, 1_000)
        .reverse()
        .map((number) => second.over(number))
        .reverse(),
    ).toEqual(made);
  });
});
