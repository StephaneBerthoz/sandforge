import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { CopiedAsReadBefore } from './CopiedAsReadBefore';

describe('CopiedAsReadBefore', () => {
  it('names by object the fields the records written before hold as the source does, and the way out', () => {
    render(
      <CopiedAsReadBefore
        copied={{
          objects: [
            { objectApiName: 'Account', fields: ['Phone', 'Website'] },
            { objectApiName: 'Contact', fields: [] },
          ],
        }}
      />,
    );

    const said = screen.getByTestId('forge-copied-as-read-before').textContent;
    expect(said).toContain(
      'The records written before this part of the run hold these personal fields as the source does:',
    );
    expect(said).toContain('Account: Phone, Website');
    expect(said).toContain('Contact: its fields could not be read');
    expect(said).toContain('This part anonymized them.');
    expect(said).toContain('delete them from the history and clone again, or mask them in DataOps');
    expect(said).not.toContain('unticked');
  });

  it('says what it cannot tell of a part kept from its journal alone, whose fields may have been unticked', () => {
    render(
      <CopiedAsReadBefore
        copied={{
          objects: [{ objectApiName: 'Account', fields: ['Name'] }],
          unsure: true,
          mayBeUnticked: true,
        }}
      />,
    );

    const said = screen.getByTestId('forge-copied-as-read-before').textContent;
    expect(said).toContain('may hold these personal fields as the source does:');
    expect(said).toContain('Some of them may have been unticked for that part');
  });

  it('shows nothing of a run whose first part left none', () => {
    const { container } = render(<CopiedAsReadBefore copied={undefined} />);
    expect(container.textContent).toBe('');
  });
});
