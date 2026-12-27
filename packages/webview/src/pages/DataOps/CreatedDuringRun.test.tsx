import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { CreatedDuringRun, readCreatedDuringRun } from './CreatedDuringRun';

afterEach(cleanup);

describe('CreatedDuringRun', () => {
  it('counts by object the records created behind a masking, and says what masks them', () => {
    const said = readCreatedDuringRun({
      objects: [
        { objectApiName: 'Contact', notMasked: 1200, createdDuring: 1200, createdDuringIds: [] },
        { objectApiName: 'Account', notMasked: 3 },
        { objectApiName: 'Lead', notMasked: 1, createdDuring: 1, createdDuringIds: [] },
      ],
    });

    render(<CreatedDuringRun said={said} />);

    const line = screen.getByTestId('anonymize-created-during').textContent;
    expect(line).toContain('1,201 records were created while the run was under way');
    expect(line).toContain('to mask them (Contact 1,200, Lead 1): they keep their values');
    expect(line).toContain('Resume, when offered, masks them alone');
    expect(screen.queryByTestId('anonymize-created-untold')).toBeNull();
  });

  it('names the objects of which the run could not tell, and never says there were none', () => {
    render(
      <CreatedDuringRun said={readCreatedDuringRun({ lateNotCounted: ['Contact', 'Lead'] })} />,
    );

    const line = screen.getByTestId('anonymize-created-untold').textContent;
    expect(line).toContain('could not check whether records were created in Contact, Lead');
    expect(line).toContain('Apply again while nothing else writes to the org');
    expect(screen.queryByTestId('anonymize-created-during')).toBeNull();
  });

  it('says nothing of a masking that left none so, nor of an answer that is not one', () => {
    const answers = [null, {}, { objects: 'none', lateNotCounted: 2 }, { objects: [null, {}] }];
    for (const answer of answers) {
      expect(readCreatedDuringRun(answer)).toEqual({ objects: [], untold: [] });
    }
    const { container } = render(<CreatedDuringRun said={{ objects: [], untold: [] }} />);
    expect(container.textContent).toBe('');
  });
});
