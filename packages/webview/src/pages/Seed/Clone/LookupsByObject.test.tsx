import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { LookupsByObject } from './LookupsByObject';

describe('LookupsByObject', () => {
  it('names each object, its lookups and how many records go without each', () => {
    render(
      <LookupsByObject
        title="Written without:"
        testId="lookups"
        objects={[
          {
            objectApiName: 'Contact',
            lookups: [
              { field: 'AccountId', records: 3 },
              { field: 'OwnerId', records: 1 },
            ],
          },
          { objectApiName: 'Task', lookups: [{ field: 'WhatId', records: 2 }] },
        ]}
      />,
    );

    expect(screen.getByTestId('lookups').textContent).toContain('Written without:');
    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toEqual([
      'Contact — AccountId on 3 records, OwnerId on 1 record',
      'Task — WhatId on 2 records',
    ]);
  });
});
