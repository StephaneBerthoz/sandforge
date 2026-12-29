import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { questionConfirmed, questionLeft } from '../../hooks/useOutcomeFocus';
import {
  leftTheOrgAsItWas,
  MaskingEnded,
  readMaskingEnded,
  type MaskingEndedSaid,
} from './MaskingEnded';

afterEach(cleanup);

/** What a run that wrote everything it read says, with what `more` changes of it. */
const said = (more: Partial<MaskingEndedSaid>): MaskingEndedSaid => ({
  processed: 0,
  notMasked: 0,
  nothingToMask: 0,
  refused: 0,
  wroteNothing: false,
  refusals: [],
  ...more,
});
const REFUSED = {
  objectApiName: 'Contact',
  records: 3,
  groups: [
    {
      code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      fields: ['Email'],
      count: 3,
      example: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Keep the email [Email]',
    },
  ],
};

describe('MaskingEnded', () => {
  it('says how many records the run went through, and how many keep their values', () => {
    const { rerender } = render(
      <MaskingEnded
        said={said({ processed: 1200, notMasked: 0, nothingToMask: 0 })}
        org="DevSandbox"
      />,
    );
    const line = screen.getByTestId('anonymize-ended');
    expect(line).toHaveTextContent('Masking of DevSandbox ended: 1,200 records processed.');
    expect(line).not.toHaveTextContent('original values');

    rerender(
      <MaskingEnded
        said={said({ processed: 1, notMasked: 2, nothingToMask: 0 })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(
      'Masking of DevSandbox ended: 1 record processed. 2 keep their original values.',
    );
    expect(line).not.toHaveTextContent('nothing to mask');

    rerender(
      <MaskingEnded
        said={said({ processed: 201, notMasked: 630, nothingToMask: 1 })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(
      'Masking of DevSandbox ended: 201 records processed. 1 of them held nothing to mask. ' +
        '630 keep their original values.',
    );
  });

  it('names the maskings that had stopped it gave up, having masked what they left', () => {
    render(
      <MaskingEnded said={said({ processed: 9, covered: ['Contact', 'Lead'] })} org="DevSandbox" />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'It also masked what 2 maskings that had stopped, of Contact, Lead, had left, by the same ' +
        'rules: they are given up, with nothing left to resume.',
    );
  });

  it('says that the org refused every record, and why, where it read "0 records processed"', () => {
    const refused = { notMasked: 3, refused: 3, refusals: [REFUSED] };
    const { rerender } = render(
      <MaskingEnded said={said({ ...refused, wroteNothing: true })} org="DevSandbox" />,
    );
    const line = screen.getByTestId('anonymize-ended');
    expect(line).toHaveTextContent(
      'Masking of DevSandbox wrote nothing: the org refused 3 records, which keep their ' +
        'original values.',
    );
    expect(line).not.toHaveTextContent('processed');
    expect(screen.getByTestId('anonymize-errors-Contact')).toHaveTextContent('Keep the email');

    // Of a resume, the run before wrote some: this one says what it did.
    rerender(<MaskingEnded said={said(refused)} org="DevSandbox" />);
    expect(line).toHaveTextContent(
      'Masking of DevSandbox ended: 0 records processed. The org refused 3 records, which keep ' +
        'their original values.',
    );
  });

  it('tells the records the org refused from the others that keep their values', () => {
    render(
      <MaskingEnded said={said({ processed: 5, notMasked: 7, refused: 3 })} org="DevSandbox" />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'The org refused 3 records, which keep their original values. 4 other records keep theirs too.',
    );
  });

  it('takes the keyboard once the confirmation that started the run waits for it', () => {
    questionConfirmed(null);
    questionLeft(null);
    render(
      <MaskingEnded
        said={said({ processed: 3, notMasked: 0, nothingToMask: 0 })}
        org="DevSandbox"
      />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveFocus();
  });
});

describe('readMaskingEnded', () => {
  it('reads the counts of an answer, and none of one that counts nothing', () => {
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNotMasked: 1 })).toEqual(
      said({ processed: 4, notMasked: 1 }),
    );
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNothingToMask: 3 })).toEqual(
      said({ processed: 4, nothingToMask: 3 }),
    );
    expect(readMaskingEnded({ recordsProcessed: 4, covered: [{ objects: ['Contact'] }] })).toEqual(
      said({ processed: 4, covered: ['Contact'] }),
    );
    expect(readMaskingEnded({ status: 'partial' })).toBeNull();
    expect(readMaskingEnded(null)).toBeNull();
  });

  it('reads what the org refused and why, and leaves its count to the slices of a run in slices', () => {
    const answer = {
      recordsProcessed: 0,
      recordsNotMasked: 3,
      recordsFailed: 3,
      wroteNothing: true,
      refusals: [REFUSED],
    };
    const read = said({ notMasked: 3, refused: 3, wroteNothing: true, refusals: [REFUSED] });
    expect(readMaskingEnded(answer)).toEqual(read);
    expect(readMaskingEnded({ ...answer, slices: {} })).toEqual({ ...read, refused: 0 });
  });
});

describe('leftTheOrgAsItWas', () => {
  it('holds of a run that wrote nothing and left records, not of one that found nothing to mask', () => {
    expect(leftTheOrgAsItWas(said({ wroteNothing: true, notMasked: 3 }))).toBe(true);
    expect(leftTheOrgAsItWas(said({ wroteNothing: true, processed: 4, nothingToMask: 4 }))).toBe(
      false,
    );
    expect(leftTheOrgAsItWas(said({ processed: 1, notMasked: 3 }))).toBe(false);
    expect(leftTheOrgAsItWas(null)).toBe(false);
  });
});
