import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { BackupNotes } from './BackupNotes';

describe('BackupNotes', () => {
  it('says how many of the tasks a backup holds the org has archived, and nothing of the other objects', () => {
    const { container } = render(
      <BackupNotes
        id="op-1"
        objects={[{ objectApiName: 'Contact' }, { objectApiName: 'Task', archived: 1_200 }]}
      />,
    );

    expect(screen.getByTestId('backup-archived-op-1-Task').textContent).toBe(
      'Task: archived records held too: 1,200.',
    );
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });
});
