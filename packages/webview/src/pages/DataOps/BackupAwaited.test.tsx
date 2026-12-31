import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { MaskingWaiting } from '@sandforge/shared';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { AcceptAwaited, AwaitedNote } from './BackupAwaited';

const stopped: MaskingWaiting = {
  id: 'm-1',
  templateId: 'tpl-1',
  objects: ['Contact'],
  resume: {},
};

describe('a backup that a masking which did not end reads to go on', () => {
  it('says so, and why it stays, or that the masking still writes; nothing of any other', () => {
    const { rerender } = render(<AwaitedNote masking={stopped} testId="note" />);
    expect(screen.getByTestId('note').textContent).toBe(
      en.dataops.awaited.note.replace('{{objects}}', 'Contact'),
    );

    rerender(<AwaitedNote masking={{ ...stopped, objects: [], goesOn: true }} testId="note" />);
    expect(screen.getByTestId('note').textContent).toBe(
      en.dataops.awaited.noteWriting.replace('{{objects}}', en.common.masking.someObjects),
    );

    rerender(<AwaitedNote masking={undefined} testId="note" />);
    expect(screen.queryByTestId('note')).toBeNull();
  });

  it('counts the maskings its deletion ends, each object named once, and tells the box ticked', () => {
    const onAccept = vi.fn();
    render(
      <AcceptAwaited
        id="a-1"
        testId="delete"
        maskings={[stopped, { ...stopped, id: 'm-2', objects: ['Lead', 'Contact'] }]}
        accepted={false}
        onAccept={onAccept}
      />,
    );

    expect(document.getElementById('a-1')?.textContent).toBe(
      en.dataops.awaited.question_other
        .replace('{{count}}', '2')
        .replace('{{objects}}', 'Contact and Lead'),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: en.dataops.awaited.accept_other }));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith(true);
  });
});
