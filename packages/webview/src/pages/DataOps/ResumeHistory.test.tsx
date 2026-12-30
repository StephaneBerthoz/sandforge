import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { ResumeHistory } from './ResumeHistory';

const object = (objectApiName: string, historyOf?: number) => ({
  ...{ objectApiName, done: true, toReadBack: 0, toRetry: 0 },
  ...(historyOf === undefined ? {} : { historyOf }),
});

describe('what a resume deletes of the history and the posts a run left', () => {
  it('says the records of every object whose history it deletes, for good', () => {
    render(
      <ResumeHistory
        objects={[object('Contact', 1200), object('Lead', 40), object('Case')]}
        testId="history"
      />,
    );
    expect(screen.getByTestId('history')).toHaveTextContent(
      'It deletes for good what the field history and the feed still hold of 1,240 records',
    );
  });

  it('says nothing of a run that left none to delete', () => {
    const { container, rerender } = render(
      <ResumeHistory objects={[object('Contact')]} testId="history" />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(<ResumeHistory objects={undefined} testId="history" />);
    expect(container).toBeEmptyDOMElement();
  });
});
