import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import type { PersonalFieldsReadSaid } from '../../utils/forgePersonalFields';
import { requestForgePlan } from './forgePlanRequest';
import { ReviewPersonalFieldsRead } from './ReviewPersonalFieldsRead';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';

vi.mock('./forgePlanRequest', () => ({ requestForgePlan: vi.fn() }));

const NOT_READ: PersonalFieldsReadSaid = {
  reading: false,
  notRead: ['Contact', 'Lead'],
  unticked: ['Contact.Phone'],
};

const shown = (): string => screen.getByTestId('anonymization-fields-not-read').textContent ?? '';

describe('ReviewPersonalFieldsRead', () => {
  beforeEach(() => vi.mocked(requestForgePlan).mockClear());

  it('says the read is under way, and offers no other', () => {
    render(<ReviewPersonalFieldsRead read={{ ...NOT_READ, reading: true }} anonymizes />);

    expect(screen.getByRole('status').textContent).toBe(
      'The personal fields of these objects are being read from the source org…',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names the objects not read, and the fields unticked there that the run anonymizes', async () => {
    const { rerender } = render(<ReviewPersonalFieldsRead read={NOT_READ} anonymizes />);

    expect(shown()).toContain('The personal fields of 2 objects could not be read.');
    expect(screen.getByTestId('anonymization-objects-not-read').textContent).toBe('Contact, Lead');
    expect(screen.getByTestId('anonymization-unticked-not-kept').textContent).toBe(
      'Unticked for the last run: Contact.Phone',
    );

    pressFromTheKeyboard(screen.getByRole('button', { name: 'Read them again' }));
    expect(requestForgePlan).toHaveBeenCalledTimes(1);
    rerender(<ReviewPersonalFieldsRead read={{ ...NOT_READ, reading: true }} anonymizes />);
    expect(await keyboardWentOnTo()).toBe('anonymization-fields-reading');
  });

  it('says a run that does not anonymize writes them as they are, and nothing of the unticked', () => {
    render(<ReviewPersonalFieldsRead read={NOT_READ} anonymizes={false} />);

    expect(shown()).toContain('The run writes them as the source holds them.');
    expect(shown()).not.toContain('Contact.Phone');
  });
});
