import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { ProductionEndpoints } from '@sandforge/shared';
import '../../i18n';
import { ProductionEndpointsLine } from './ProductionEndpointsLine';

const FOUND: ProductionEndpoints = {
  productionHosts: ['acme.my.salesforce.com', 'login.salesforce.com'],
  found: [
    {
      source: 'namedCredential',
      name: 'Prod_Org',
      url: 'https://acme.my.salesforce.com/services',
      host: 'acme.my.salesforce.com',
      why: 'myDomain',
    },
    {
      source: 'outboundMessage',
      name: 'Contact.Notify_ERP',
      url: 'https://login.salesforce.com/ws',
      host: 'login.salesforce.com',
      why: 'login',
    },
  ],
};

describe('ProductionEndpointsLine', () => {
  it('names each integration that still names production by its URL, and the hosts looked for', () => {
    render(<ProductionEndpointsLine endpoints={FOUND} org="UAT" testId="endpoints" />);
    const line = screen.getByTestId('endpoints');
    expect(line).toHaveTextContent(
      '2 integrations of UAT still name production: what runs as the run writes may call them.',
    );
    expect(screen.getAllByTestId('endpoints-place').map((one) => one.textContent)).toEqual([
      "Named Credential Prod_Org: https://acme.my.salesforce.com/services (production's My Domain)",
      'Outbound message Contact.Notify_ERP: https://login.salesforce.com/ws (login.salesforce.com)',
    ]);
    expect(line).toHaveTextContent(
      'Only acme.my.salesforce.com, login.salesforce.com are looked for: an ERP or a middleware is ' +
        'found by sandforge env audit, from the productionHosts a sandforge.yaml lists. SandForge ' +
        'changes none of them.',
    );
    expect(screen.queryByTestId('endpoints-unread')).toBeNull();
  });

  it('says a part not read beside what was found, and alone when nothing was', () => {
    const { rerender } = render(
      <ProductionEndpointsLine
        endpoints={{ ...FOUND, unread: 'Remote Sites: refused' }}
        org="UAT"
        testId="endpoints"
      />,
    );
    expect(screen.getByTestId('endpoints-unread')).toHaveTextContent(
      'Part of UAT could not be read (Remote Sites: refused)',
    );
    rerender(
      <ProductionEndpointsLine
        endpoints={{ ...FOUND, found: [], unread: 'Remote Sites: refused' }}
        org="UAT"
        testId="endpoints"
      />,
    );
    expect(screen.getByTestId('endpoints')).toHaveTextContent(
      'What of the integrations of UAT still names production could not be read (Remote Sites: refused).',
    );
  });

  it('says nothing when nothing names production', () => {
    const { container } = render(
      <ProductionEndpointsLine endpoints={{ ...FOUND, found: [] }} org="UAT" testId="endpoints" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
