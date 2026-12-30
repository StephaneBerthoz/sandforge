import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { questionConfirmed, questionLeft } from '../../hooks/useOutcomeFocus';
import { MaskingEnded } from './MaskingEnded';
import type { MaskingEndedSaid } from './readMaskingEnded';

afterEach(cleanup);

/** What a run that wrote everything it read says, with what `more` changes of it. */
const said = (more: Partial<MaskingEndedSaid>): MaskingEndedSaid => ({
  why: 'ended',
  processed: 0,
  notMasked: 0,
  inPart: [],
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
    expect(line).toHaveTextContent('The masking of DevSandbox ended. 1,200 records processed.');
    expect(line).not.toHaveTextContent('original values');

    rerender(
      <MaskingEnded
        said={said({ processed: 1, notMasked: 2, nothingToMask: 0 })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(
      'The masking of DevSandbox ended. 1 record processed. 2 keep their original values.',
    );
    expect(line).not.toHaveTextContent('nothing to mask');

    rerender(
      <MaskingEnded
        said={said({ processed: 201, notMasked: 630, nothingToMask: 1 })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(
      'The masking of DevSandbox ended. 201 records processed. 1 of them held nothing to mask. ' +
        '630 keep their original values.',
    );
  });

  it.each([
    ['cancelled', 'You stopped the masking of DevSandbox before its end.'],
    [
      'apiLimit',
      'The masking of DevSandbox stopped before its end: the org has used nearly all its API ' +
        'requests of the day.',
    ],
  ] as const)('says it stopped before its end, and why, when it did: %s', (why, words) => {
    const { rerender } = render(
      <MaskingEnded said={said({ why, processed: 400, notMasked: 200 })} org="DevSandbox" />,
    );
    const line = screen.getByTestId('anonymize-ended');
    expect(line).toHaveTextContent(
      `${words} 400 records processed. 200 keep their original values.`,
    );
    expect(line).not.toHaveTextContent('ended.');

    // Refused as far as it went: the stop is said before the refusal.
    rerender(
      <MaskingEnded
        said={said({ why, notMasked: 9, refused: 3, wroteNothing: true, refusals: [REFUSED] })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(`${words} 0 records processed. The org refused 3 records`);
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
      'The masking of DevSandbox ended. 0 records processed. The org refused 3 records, which ' +
        'keep their original values.',
    );
  });

  it('says how many records it masked in part and the fields they keep, where it read "0 records processed"', () => {
    const fields = ['Description', 'LastName', 'Email'].map((field) => ({ field, records: 8 }));
    const inPart = [{ objectApiName: 'Lead', records: 8, fields }];
    const { rerender } = render(
      <MaskingEnded said={said({ notMasked: 8, inPart })} org="DevSandbox" />,
    );
    const line = screen.getByTestId('anonymize-ended');
    expect(line).toHaveTextContent(
      'The masking of DevSandbox ended. 8 records masked in part: Description, LastName and ' +
        'Email kept.',
    );
    expect(line).not.toHaveTextContent('processed');
    expect(line).not.toHaveTextContent('original values');

    rerender(
      <MaskingEnded
        said={said({ processed: 4, notMasked: 12, inPart, refused: 3 })}
        org="DevSandbox"
      />,
    );
    expect(line).toHaveTextContent(
      '4 records processed. 8 records masked in part: Description, LastName and Email kept. The ' +
        'org refused 3 records, which keep their original values. 1 other record keeps its own too.',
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

  it('tells the records someone changed while their update waited from those the org refused', () => {
    render(
      <MaskingEnded
        said={said({ processed: 5, notMasked: 3, refused: 1, changedMeanwhile: 2 })}
        org="DevSandbox"
      />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'The org refused 1 record, which keeps its original values. 2 records were left as someone ' +
        'changed them while their update waited to go again: the org refused nothing.',
    );
    expect(screen.getByTestId('anonymize-ended')).not.toHaveTextContent(/other record/);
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
