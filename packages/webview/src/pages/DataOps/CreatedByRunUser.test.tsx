import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { CreatedByRunUser, readCreatedByRunUser } from './CreatedByRunUser';

afterEach(cleanup);

const said = (answer: Record<string, unknown>): string => {
  render(<CreatedByRunUser said={readCreatedByRunUser(answer)} />);
  return screen.getByTestId('anonymize-created-by-run-user').textContent ?? '';
};

describe('CreatedByRunUser', () => {
  const objects = [
    { objectApiName: 'Contact', notInSnapshot: 1200, createdByRunUser: 1100 },
    { objectApiName: 'Account', notMasked: 3 },
    { objectApiName: 'Lead', notInSnapshot: 1, createdByRunUser: 0 },
    { objectApiName: 'Case', notInSnapshot: 2, createdByRunUser: 2 },
  ];

  it('counts them by object, says another run would leave new ones, and names the box that mutes', () => {
    const line = said({ objects });

    expect(line).toContain('1,102 of the records left were created by the user this run writes as');
    expect(line).toContain('(Contact 1,100, Case 2)');
    expect(line).toContain('another run would leave new ones');
    expect(line).toContain(`tick “${i18n.t('automationMute.box.labelShort')}” when Apply asks`);
  });

  it('names no box of a run that muted: what it left running has no bypass', () => {
    const line = said({ objects, mutedAutomation: { status: 'released' } });

    expect(line).toContain('The mute left running what the org has no bypass for');
    expect(line).not.toContain('“');
  });

  it('says nothing of a masking that left none of the user’s, nor of an answer that is not one', () => {
    for (const answer of [null, {}, { objects: 'none' }, { objects: [null, {}, objects[2]] }]) {
      expect(readCreatedByRunUser(answer)).toEqual({ objects: [], muted: false });
    }
    const { container } = render(<CreatedByRunUser said={{ objects: [], muted: false }} />);
    expect(container.textContent).toBe('');
  });
});
