import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { questionConfirmed, questionLeft } from '../../hooks/useOutcomeFocus';
import { MaskingEnded, readMaskingEnded } from './MaskingEnded';

afterEach(cleanup);

describe('MaskingEnded', () => {
  it('says how many records the run went through, and how many keep their values', () => {
    const { rerender } = render(
      <MaskingEnded said={{ processed: 1200, notMasked: 0, nothingToMask: 0 }} org="DevSandbox" />,
    );
    const line = screen.getByTestId('anonymize-ended');
    expect(line).toHaveTextContent('Masking of DevSandbox ended: 1,200 records processed.');
    expect(line).not.toHaveTextContent('original values');

    rerender(
      <MaskingEnded said={{ processed: 1, notMasked: 2, nothingToMask: 0 }} org="DevSandbox" />,
    );
    expect(line).toHaveTextContent(
      'Masking of DevSandbox ended: 1 record processed. 2 keep their original values.',
    );
    expect(line).not.toHaveTextContent('nothing to mask');

    rerender(
      <MaskingEnded said={{ processed: 201, notMasked: 630, nothingToMask: 1 }} org="DevSandbox" />,
    );
    expect(line).toHaveTextContent(
      'Masking of DevSandbox ended: 201 records processed. 1 of them held nothing to mask. ' +
        '630 keep their original values.',
    );
  });

  it('names the maskings that had stopped it gave up, having masked what they left', () => {
    render(
      <MaskingEnded
        said={{ processed: 9, notMasked: 0, nothingToMask: 0, covered: ['Contact', 'Lead'] }}
        org="DevSandbox"
      />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'It also masked what 2 maskings that had stopped, of Contact, Lead, had left, by the same ' +
        'rules: they are given up, with nothing left to resume.',
    );
  });

  it('takes the keyboard once the confirmation that started the run waits for it', () => {
    questionConfirmed(null);
    questionLeft(null);
    render(
      <MaskingEnded said={{ processed: 3, notMasked: 0, nothingToMask: 0 }} org="DevSandbox" />,
    );
    expect(screen.getByTestId('anonymize-ended')).toHaveFocus();
  });
});

describe('readMaskingEnded', () => {
  it('reads the counts of an answer, and none of one that counts nothing', () => {
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNotMasked: 1 })).toEqual({
      processed: 4,
      notMasked: 1,
      nothingToMask: 0,
    });
    expect(readMaskingEnded({ recordsProcessed: 4, recordsNothingToMask: 3 })).toEqual({
      processed: 4,
      notMasked: 0,
      nothingToMask: 3,
    });
    expect(readMaskingEnded({ recordsProcessed: 4, covered: [{ objects: ['Contact'] }] })).toEqual({
      processed: 4,
      notMasked: 0,
      nothingToMask: 0,
      covered: ['Contact'],
    });
    expect(readMaskingEnded({ status: 'partial' })).toBeNull();
    expect(readMaskingEnded(null)).toBeNull();
  });
});
