import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { MaskingObjectNotes, readMaskingObjectNotes } from './MaskingObjectNotes';

afterEach(cleanup);

describe('MaskingObjectNotes', () => {
  it('says what the records hold where the org refused a phone or an email as the template masks it', () => {
    const answer = {
      objects: [
        {
          objectApiName: 'Contact',
          contactPoints: [
            { field: 'Phone', kind: 'phone', otherForm: 1240, emptied: 1 },
            { field: 'Email', kind: 'email', otherForm: 1, emptied: 0 },
          ],
        },
        { objectApiName: 'Lead', notMasked: 0 },
      ],
    };

    render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);

    const lines = [...screen.getByTestId('anonymize-object-notes').children].map(
      (line) => line.textContent,
    );
    expect(lines).toEqual([
      'The org refused Contact.Phone as the template masks it on 1,240 records, which now hold a phone number kept for fiction there.',
      'The org refused every value tried in Contact.Phone on 1 record: the field is empty there, and the rest of the record is masked.',
      'The org refused Contact.Email as the template masks it on 1 record, which now holds another address that reaches nobody.',
    ]);
  });

  it('says nothing of a masking the org took whole, nor of an answer that is not one', () => {
    for (const answer of [
      null,
      {},
      { objects: 'none' },
      { objects: [null, { contactPoints: 3 }] },
    ]) {
      const { container } = render(<MaskingObjectNotes said={readMaskingObjectNotes(answer)} />);
      expect(container.textContent).toBe('');
      cleanup();
    }
  });
});
