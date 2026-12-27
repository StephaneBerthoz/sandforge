import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { USERS } from './testing/checkpointFixtures';
import { WrittenOver, type WrittenOverProps } from './WrittenOver';

const lineOf = (over: WrittenOverProps['writtenOver'][number]): string => {
  render(
    <WrittenOver
      writtenOver={[over]}
      orgName="DEV-SB"
      userNames={{ [USERS.alice]: 'Alice Martin' }}
    />,
  );
  return (
    screen.getByTestId(`checkpoint-result-written-over-${over.objectApiName}`).textContent ?? ''
  );
};

describe('WrittenOver', () => {
  it('names who changed a record just before the rewind wrote it, by the name the rewind read', () => {
    expect(
      lineOf({
        objectApiName: 'Account',
        by: USERS.unnamed,
        byName: 'Grace Tester',
        count: 1,
        ids: ['001000000000001AAA'],
      }),
    ).toBe(
      'Account: 1 record changed by Grace Tester in the second before the rewind wrote it (001000000000001AAA)',
    );
    expect(
      screen.getByText('The field history of these records in DEV-SB shows what was changed.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Maybe written over' })).toBeInTheDocument();
  });

  it('falls back on the name the preview read, and names three records at most', () => {
    expect(
      lineOf({
        objectApiName: 'Case',
        by: USERS.alice,
        count: 1200,
        ids: [
          '500000000000001AAA',
          '500000000000002AAA',
          '500000000000003AAA',
          '500000000000004AAA',
        ],
      }),
    ).toBe(
      'Case: 1,200 records changed by Alice Martin in the second before the rewind wrote them (500000000000001AAA, 500000000000002AAA, 500000000000003AAA, …)',
    );
  });

  it('gives the Id of someone neither named', () => {
    expect(
      lineOf({ objectApiName: 'Case', by: USERS.unnamed, count: 2, ids: ['500000000000001AAA'] }),
    ).toContain(`changed by ${USERS.unnamed} in the second`);
  });
});
