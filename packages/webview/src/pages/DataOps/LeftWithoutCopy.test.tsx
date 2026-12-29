import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { LeftWithoutCopy, readLeftWithoutCopy } from './LeftWithoutCopy';

afterEach(cleanup);

describe('LeftWithoutCopy', () => {
  it('counts by object the records a masking left for want of a copy, and says to apply again', () => {
    const objects = readLeftWithoutCopy({
      objects: [
        { objectApiName: 'Contact', notMasked: 1200, notInSnapshot: 1200, notInSnapshotIds: [] },
        { objectApiName: 'Account', notMasked: 3 },
        { objectApiName: 'Lead', notMasked: 1, notInSnapshot: 1, notInSnapshotIds: [] },
      ],
    });

    render(<LeftWithoutCopy objects={objects} />);

    const line = screen.getByTestId('anonymize-left-without-copy').textContent;
    expect(line).toContain('1,201 records keep their values (Contact 1,200, Lead 1)');
    expect(line).toContain('the backup holds no copy of them');
    expect(line).toContain(
      'Apply again to mask them: the new run masks every record of the objects again, not these alone',
    );
  });

  it('says nothing of a masking that left none so, nor of an answer that is not one', () => {
    for (const answer of [null, {}, { objects: 'none' }, { objects: [null, { notMasked: 2 }] }]) {
      expect(readLeftWithoutCopy(answer)).toEqual([]);
    }
    const { container } = render(<LeftWithoutCopy objects={[]} />);
    expect(container.textContent).toBe('');
  });

  it('says that what the run left could not be kept with its backup, even when it left none', () => {
    render(<LeftWithoutCopy objects={[]} notKept />);

    expect(screen.getByTestId('anonymize-left-not-kept').textContent).toContain(
      'verifying it says incomplete',
    );
    expect(screen.queryByTestId('anonymize-left-without-copy')).toBeNull();
  });
});
