import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import { CarriedChoicesNote } from './CarriedChoicesNote';
import type { CarriedLine } from './useCarriedChoices';

const LINES: CarriedLine[] = [
  { kind: 'excluded', objects: ['Contact', 'Task'], by: 'template', name: 'Open cases' },
  { kind: 'excluded', objects: ['Event'], by: 'review', name: '' },
  {
    kind: 'writing',
    objects: [],
    keys: ['ignoredGaps', 'picklistValueMappings', 'fieldMappings', 'owners', 'ownerMappings'],
    by: 'run',
    name: '',
  },
  {
    kind: 'writing',
    objects: [],
    keys: ['applyAssignmentRules', 'defaultValues', 'truncateFields'],
    by: 'review',
    name: '',
  },
];

describe('CarriedChoicesNote', () => {
  it('says each choice the next run takes, and who made it', () => {
    render(<CarriedChoicesNote lines={LINES} takeBack={vi.fn()} />);

    expect(screen.getByTestId('forge-carried').textContent).toContain(
      'Chosen before this run, and still in it:',
    );
    expect(screen.getByTestId('forge-carried-excluded-template').textContent).toBe(
      'Objects left out: Contact, Task (set by the template “Open cases”)',
    );
    expect(screen.getByTestId('forge-carried-excluded-review').textContent).toBe(
      'Objects left out: Event (chosen on the run before)',
    );
    expect(screen.getByTestId('forge-carried-writing-run').textContent).toBe(
      'How rows are written: gaps left as they are, values mapped, fields mapped, owners ' +
        '(set by the past run put back in the form)',
    );
    expect(screen.getByTestId('forge-carried-writing-review').textContent).toBe(
      'How rows are written: assignment rules applied, default values, texts cut to fit ' +
        '(chosen on the run before)',
    );
  });

  it('takes back the choice whose button is pressed, which a screen reader is told', () => {
    const takeBack = vi.fn();
    render(<CarriedChoicesNote lines={LINES} takeBack={takeBack} />);
    const drop = screen.getByTestId('forge-carried-drop-excluded-review');

    expect(document.getElementById(drop.getAttribute('aria-describedby')!)?.textContent).toContain(
      'Event',
    );
    fireEvent.click(drop);
    expect(takeBack).toHaveBeenCalledExactlyOnceWith(LINES[1]);
  });

  it('says nothing of a run that takes none', () => {
    const { container } = render(<CarriedChoicesNote lines={[]} takeBack={vi.fn()} />);
    expect(container.textContent).toBe('');
  });
});
