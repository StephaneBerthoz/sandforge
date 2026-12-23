import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { NOTHING_ACCEPTED } from './ChangedSinceBoxes';
import { UndoChangedSince } from './UndoChangedSince';

const MASKED = { fields: ['Contact.Email', 'Contact.Phone'], at: '2026-10-22T14:09:00.000Z' };
const ERASED = { objects: ['Case', 'Contact'], at: '2026-10-23T08:00:00.000Z' };

describe('what an undo would bring back from before a masking or an erasure', () => {
  it('names the fields masked since beside a box of its own, unticked', () => {
    const onAccepted = vi.fn();
    render(
      <UndoChangedSince
        since={{ maskedSince: MASKED }}
        accepted={NOTHING_ACCEPTED}
        onAccepted={onAccepted}
      />,
    );
    const said = screen.getByTestId('checkpoint-undo-masked-since');
    expect(said).toHaveTextContent('Contact.Email and Contact.Phone');
    expect(said).toHaveTextContent('Oct 22, 2026');
    expect(said).toHaveTextContent('The undo would bring back the values from before the masking.');
    expect(screen.queryByTestId('checkpoint-undo-erased-since')).toBeNull();
    const box = screen.getByTestId('checkpoint-undo-accept-unmask');
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(onAccepted).toHaveBeenCalledWith({ unmask: true, erased: false });
  });

  it('says apart, under the same box, the fields it may bring back and when they were masked', () => {
    const maskedSince = {
      ...MASKED,
      fields: [...MASKED.fields, 'Task.Description'],
      mayComeBack: ['Task.Description'],
      maskedAt: {
        'Contact.Email': '2026-10-20T14:09:00.000Z',
        'Contact.Phone': '2026-10-21T14:09:00.000Z',
        'Task.Description': MASKED.at,
      },
    };
    const props = { accepted: NOTHING_ACCEPTED, onAccepted: vi.fn() };
    const { rerender } = render(<UndoChangedSince since={{ maskedSince }} {...props} />);
    const lines = (): string[] =>
      [...screen.getByTestId('checkpoint-undo-masked-since').querySelectorAll('p')].map(
        (line) => line.textContent ?? '',
      );
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toMatch(/masked Contact\.Email and Contact\.Phone .*Oct 21, 2026.*would/);
    expect(lines()[1]).toMatch(/masked Task\.Description .*Oct 22, 2026.*the undo may bring them/);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);

    const alone = { ...maskedSince, fields: maskedSince.mayComeBack };
    rerender(<UndoChangedSince since={{ maskedSince: alone }} {...props} />);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toContain('may bring them back');
  });

  it('names the objects a person was erased from beside a box of its own', () => {
    const onAccepted = vi.fn();
    render(
      <UndoChangedSince
        since={{ maskedSince: MASKED, erasedSince: ERASED }}
        accepted={{ unmask: true, erased: false }}
        onAccepted={onAccepted}
      />,
    );
    expect(screen.getByTestId('checkpoint-undo-erased-since')).toHaveTextContent(
      "erased a person's records from Case and Contact",
    );
    expect(screen.getByTestId('checkpoint-undo-accept-unmask')).toBeChecked();
    fireEvent.click(screen.getByTestId('checkpoint-undo-accept-erased'));
    expect(onAccepted).toHaveBeenCalledWith({ unmask: true, erased: true });
  });
});
