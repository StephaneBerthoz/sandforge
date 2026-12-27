import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { RemadeRequired, type RemadeRequiredProps } from './RemadeRequired';

const TICK = '“Give back the values from before the masking, unmasking the org”';
const AT = '2026-10-21T09:30:00.000Z';

const said = (props: Omit<RemadeRequiredProps, 'objectApiName'>, testId: string): string => {
  render(<RemadeRequired objectApiName="Contact" {...props} />);
  return screen.getByTestId(testId).textContent ?? '';
};

describe('RemadeRequired', () => {
  it('counts the records made with a made-up value, and names the box that writes what the checkpoint holds', () => {
    expect(
      said(
        { required: { madeUp: { count: 1200, fields: ['LastName', 'Nickname__c'] } } },
        'checkpoint-preview-made-up-Contact',
      ),
    ).toBe(
      'Made with a made-up value in LastName and Nickname__c: 1,200. Salesforce requires a value there, and DataOps has since masked, in the org, what this checkpoint holds. What is made up names no one, and the org stays masked. To write what the checkpoint holds instead, tick ' +
        `${TICK} in the preview.`,
    );
  });

  it('says of a field its owner set aside too that it is to be compared again first', () => {
    expect(
      said(
        {
          required: { madeUp: { count: 1, fields: ['LastName'] } },
          maskedSince: { fields: [], notCompared: ['Contact.LastName'], at: AT },
        },
        'checkpoint-preview-made-up-Contact',
      ),
    ).toContain(`untick LastName under More, Stop comparing fields…, then tick ${TICK}`);
  });

  it('says Salesforce refuses a record nothing can be made up for, and what has it made', () => {
    const refused = 'checkpoint-preview-remake-refused-Contact';
    expect(
      said(
        { required: { refused: { count: 2, fields: ['Level__c'], masked: ['Level__c'] } } },
        refused,
      ),
    ).toBe(
      'Refused by Salesforce: 2. It makes no such record without Level__c, which DataOps masked since this checkpoint, and no made-up value fits. To have them made, tick ' +
        `${TICK} in the preview.`,
    );
  });

  it('names the field to compare again when its owner stopped comparing it', () => {
    expect(
      said(
        { required: { refused: { count: 2, fields: ['LastName'] } } },
        'checkpoint-preview-remake-refused-Contact',
      ),
    ).toBe(
      'Refused by Salesforce: 2. It makes no such record without LastName, which you chose not to compare. To have them made, untick LastName under More, Stop comparing fields…, then preview the rewind again.',
    );
  });

  it('names the two when one field was masked and another is not compared', () => {
    expect(
      said(
        {
          required: {
            refused: { count: 2, fields: ['LastName', 'Level__c'], masked: ['Level__c'] },
          },
        },
        'checkpoint-preview-remake-refused-Contact',
      ),
    ).toContain(`untick LastName under More, Stop comparing fields…, then tick ${TICK}`);
  });

  it('says nothing when there is none', () => {
    const { container } = render(<RemadeRequired objectApiName="Contact" required={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
