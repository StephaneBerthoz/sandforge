import { describe, expect, it } from 'vitest';
import { HIDDEN_FLOW_LABEL, HIDING_PACKAGE, readHiddenFlowOn } from './hiddenFlowOrg.js';

describe('readHiddenFlowOn', () => {
  it('gives the one flow of the org, on the first object named, with the package that hides it', async () => {
    const read = await readHiddenFlowOn(['Task', 'Contact']);

    expect(read.objectsRead).toEqual(['Task', 'Contact']);
    expect(read.unread).toEqual([]);
    expect(read.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Task',
        flows: [
          expect.objectContaining({
            label: HIDDEN_FLOW_LABEL,
            condition: 'unreadable',
            hiddenByPackage: HIDING_PACKAGE,
          }),
        ],
      }),
    ]);
  });
});
