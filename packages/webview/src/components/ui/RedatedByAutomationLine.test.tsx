import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { RedatedByAutomationLine, type WrittenBy } from './RedatedByAutomationLine';

const INTEGRATION = '005000000000003AAA';
const JOB = '005000000000004AAA';

describe('RedatedByAutomationLine', () => {
  it.each<[WrittenBy, RegExp]>([
    ['run', /^4 last changed as the run wrote by Data Integration, 005000000000004AAA, who/],
    ['load', /^4 last changed as the load wrote by Data Integration, 005000000000004AAA, who/],
    ['replay', /^4 last changed as the replay wrote by Data Integration, 005000000000004AAA, who/],
    ['rewind', /^4 last changed as the rewind wrote by Data Integration, 005000000000004AAA, who/],
  ])('names, for what a %s wrote, who last changed the records taken all the same', (of, said) => {
    render(
      <RedatedByAutomationLine
        redated={{ count: 4, users: [INTEGRATION, JOB] }}
        userNames={{ [INTEGRATION]: 'Data Integration' }}
        of={of}
        testId="line"
      />,
    );

    expect(screen.getByTestId('line').textContent).toMatch(said);
  });

  it.each<WrittenBy>(['run', 'load', 'replay', 'rewind'])(
    'says of what a %s wrote that some changed within seconds of being created, once it had ended',
    (of) => {
      render(
        <RedatedByAutomationLine
          redated={{ count: 1, users: [INTEGRATION], afterRun: 1 }}
          userNames={undefined}
          of={of}
          testId="line"
        />,
      );

      expect(screen.getByTestId('line').textContent).toContain(
        `1 last changed as the ${of} wrote, or within 10 s of being created once it had ended, by ${INTEGRATION}, who`,
      );
    },
  );

  it('says nothing where none was read so', () => {
    const { container, rerender } = render(
      <RedatedByAutomationLine redated={undefined} userNames={undefined} testId="line" />,
    );
    expect(container.childElementCount).toBe(0);

    rerender(
      <RedatedByAutomationLine
        redated={{ count: 0, users: [] }}
        userNames={undefined}
        testId="line"
      />,
    );
    expect(container.childElementCount).toBe(0);
  });
});
