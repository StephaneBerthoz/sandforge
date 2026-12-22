import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { DEVELOPER_EDITION_SIGNUP_URL, FreeDeveloperEditionLink } from './FreeDeveloperEditionLink';

describe('FreeDeveloperEditionLink', () => {
  it("says a free org exists, and links to Salesforce's sign-up page in the browser", () => {
    render(<FreeDeveloperEditionLink testId="free-org" />);

    expect(screen.getByTestId('free-org')).toHaveTextContent(
      'No org yet? Get a free Developer Edition',
    );
    const link = screen.getByRole('link', { name: 'Get a free Developer Edition' });
    expect(link).toHaveAttribute('href', 'https://developer.salesforce.com/signup');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(DEVELOPER_EDITION_SIGNUP_URL).toBe('https://developer.salesforce.com/signup');
  });
});
