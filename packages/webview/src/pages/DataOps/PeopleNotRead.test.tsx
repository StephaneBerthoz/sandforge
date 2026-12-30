import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PAST_THE_NAMES_HELD } from '@sandforge/shared';
import '../../i18n';

import { PeopleNotRead } from './PeopleNotRead';

describe('PeopleNotRead', () => {
  it('says how many people were not looked for, or through what they were not read, and what to do of it', () => {
    const { container } = render(
      <PeopleNotRead
        testId="not-read"
        people={[
          { objectApiName: 'Contact', code: 'NAME_HIDDEN', people: 3, from: ['Case', 'Task'] },
          { objectApiName: 'CaseContactRole', code: 'INSUFFICIENT_ACCESS', from: ['Case'] },
        ]}
      />,
    );
    const [counted, through] = screen.getAllByTestId('not-read').map((line) => line.textContent);
    expect(counted).toBe(
      'Not looked for: the names of 3 Contact records that the Case, Task records point at, which could not be read (NAME_HIDDEN).',
    );
    expect(through).toContain('lead to through CaseContactRole');
    expect(container.textContent).toContain('then verify again');
  });

  it('says how many are past those a verification holds the names of, and nothing to do of it', () => {
    const { container } = render(
      <PeopleNotRead
        testId="not-read"
        people={[
          { objectApiName: 'Account', code: PAST_THE_NAMES_HELD, people: 2, from: ['Case'] },
        ]}
      />,
    );
    expect(screen.getByTestId('not-read').textContent).toContain('Account');
    expect(container.textContent).not.toContain(PAST_THE_NAMES_HELD);
    expect(container.textContent).not.toContain('then verify again');
  });

  it('says nothing where every name was read', () => {
    const { container } = render(<PeopleNotRead testId="not-read" people={[]} />);
    expect(container.textContent).toBe('');
  });
});
