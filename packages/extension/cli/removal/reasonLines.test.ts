import { describe, expect, it } from 'vitest';
import { reasonLines } from './reasonLines.js';

const ACTIVATED =
  'ENTITY_IS_LOCKED: Unable to modify activated Order: cannot delete Order, or add or remove Order Products';
const RULE =
  'Not set back to Draft for the delete, and still Activated: the org refused it — ' +
  'FIELD_CUSTOM_VALIDATION_EXCEPTION: An activated order stays so';

describe('reasonLines', () => {
  it('says under a refusal of an activated order that no approval holds it, once', () => {
    const lines = reasonLines([ACTIVATED, RULE, ACTIVATED]);

    expect(lines.slice(0, 2)).toEqual([`      ${ACTIVATED}`, `      ${RULE}`]);
    const advice = lines.filter((line) => line.includes('what to do:'));
    expect(advice).toHaveLength(1);
    expect(advice[0]).toContain('the order is activated, and no approval holds it');
    expect(advice[0]).toContain('The note on the order says why it was not set back to Draft');
  });

  it('adds nothing to reasons whose own words are enough', () => {
    expect(reasonLines(['ENTITY_IS_LOCKED: the record is locked'])).toEqual([
      '      ENTITY_IS_LOCKED: the record is locked',
    ]);
    expect(reasonLines([])).toEqual([]);
  });
});
