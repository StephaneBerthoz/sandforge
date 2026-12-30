import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import '../../i18n';
import { NeverChanged } from './NeverChanged';

afterEach(cleanup);

describe('NeverChanged', () => {
  const sent = [{ objectApiName: 'EmailMessage', neverChanged: 2 }];

  it('says before Apply that the emails sent or received are left', () => {
    render(<NeverChanged testId="never" objects={sent} nothingElse={false} />);
    const said = screen.getByTestId('never').textContent;
    expect(said).toContain('Not masked: 2 EmailMessage');
    expect(said).not.toContain('Apply will be refused');
  });

  it('says that Apply will be refused when there is nothing else to mask', () => {
    render(<NeverChanged testId="never" objects={sent} nothingElse />);
    expect(screen.getByTestId('never')).toHaveTextContent(
      /^There is nothing else to mask: Apply will be refused/,
    );
  });

  it('says nothing where every record may be changed', () => {
    const { container } = render(
      <NeverChanged testId="never" objects={[{ objectApiName: 'Contact' }]} nothingElse={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
