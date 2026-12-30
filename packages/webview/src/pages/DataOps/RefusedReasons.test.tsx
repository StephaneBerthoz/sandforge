import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../../i18n';
import { RefusedReasons } from './RefusedReasons';

afterEach(cleanup);

const group = (code: string, count: number) => ({
  code,
  fields: [],
  count,
  example: `${code}: said by the org`,
});

describe('RefusedReasons', () => {
  it('names each object, its reasons grouped, each with its count over the whole run', () => {
    render(
      <RefusedReasons
        testIdPrefix="run"
        refusals={[
          {
            objectApiName: 'Contact',
            records: 1200,
            groups: [
              group('FIELD_CUSTOM_VALIDATION_EXCEPTION', 1199),
              group('UNABLE_TO_LOCK_ROW', 1),
            ],
          },
          { objectApiName: 'Lead', records: 2, groups: [group('REQUIRED_FIELD_MISSING', 2)] },
        ]}
      />,
    );
    expect(screen.getByText('Contact')).toBeInTheDocument();
    expect(screen.getByTestId('run-error-group-Contact-0')).toHaveTextContent('1,199 × FIELD');
    expect(screen.getByTestId('run-error-group-Contact-1')).toHaveTextContent('1 × UNABLE');
    expect(screen.getByTestId('run-errors-Lead')).toHaveTextContent('2 × REQUIRED_FIELD_MISSING');
    // Every record is counted: nothing is said of a list cut short.
    expect(screen.queryByTestId('run-errors-listed-Contact')).toBeNull();
  });

  it('says nothing of a run the org refused nothing of', () => {
    const { container } = render(<RefusedReasons testIdPrefix="run" refusals={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
