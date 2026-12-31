import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import { questionAsked, questionConfirmed, questionLeft } from '../../hooks/useOutcomeFocus';
import { ErrorBanner } from './ErrorBanner';
import { loadHintWords } from '../../hooks/useHintWords';

/** Install a stub clipboard (jsdom ships none) and return its writeText spy. */
function stubClipboard(impl: (text: string) => Promise<void>): ReturnType<typeof vi.fn> {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
    writable: true,
  });
  return writeText;
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ErrorBanner', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    vi.useRealTimers();
  });

  it('should render error message', () => {
    render(<ErrorBanner message="Something went wrong" />);
    expect(screen.getByText('Something went wrong')).toBeDefined();
  });

  it('says a run its own file stopped in the words of the page, and copies the message as it came', async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    const message =
      "The run's file could not take the line of a call of Case (EACCES): the call was not sent, " +
      'nor any after it, and the run stopped there.';
    render(<ErrorBanner message={message} />);

    expect(screen.getByText(/^The call of Case was not sent/).textContent).toContain(
      'Your user may not write there (EACCES).',
    );

    fireEvent.click(screen.getByTestId('error-banner-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(message));
  });

  it('says what an org refused without the statement it quotes, and copies it with it', async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    const message = 'MALFORMED_QUERY: \nSELECT Id FROM\n       ^\nERROR at Row:1:Column:8\nno end';
    render(<ErrorBanner message={message} />);

    expect(screen.getByText('MALFORMED_QUERY: no end')).toBeDefined();
    fireEvent.click(screen.getByTestId('error-banner-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(message));
  });

  it('should have role alert', () => {
    render(<ErrorBanner message="Error" />);
    expect(screen.getByRole('alert')).toBeDefined();
  });

  it('should use default data-testid', () => {
    render(<ErrorBanner message="Error" />);
    expect(screen.getByTestId('error-banner')).toBeDefined();
  });

  it('should use custom data-testid', () => {
    render(<ErrorBanner message="Error" data-testid="custom-error" />);
    expect(screen.getByTestId('custom-error')).toBeDefined();
  });

  it('should show dismiss button when onDismiss provided', () => {
    const onDismiss = vi.fn();
    render(<ErrorBanner message="Error" onDismiss={onDismiss} />);
    const btn = screen.getByRole('button', { name: 'Dismiss' });
    expect(btn).toBeDefined();
    fireEvent.click(btn);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('should not show dismiss button when onDismiss not provided', () => {
    render(<ErrorBanner message="Error" />);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it("takes the keyboard when it says a confirmed act was refused, and not for a check of the page's own", () => {
    questionAsked();
    questionConfirmed(null);
    questionLeft(null);
    const { rerender } = render(<ErrorBanner message="Type the org's name" />);
    expect(document.activeElement).toBe(document.body);

    rerender(<ErrorBanner message="insufficient access" code="INSUFFICIENT_ACCESS" />);
    expect(document.activeElement).toBe(screen.getByTestId('error-banner'));
  });

  describe('copy to clipboard', () => {
    beforeEach(() => {
      stubClipboard(() => Promise.resolve());
    });

    it('should always offer a copy button, even without onDismiss', () => {
      render(<ErrorBanner message="INVALID_FIELD: Account.Foo__c" />);
      expect(screen.getByTestId('error-banner-copy')).toBeDefined();
      expect(screen.getByRole('button', { name: 'Copy' })).toBeDefined();
    });

    it('should derive the copy testid from a custom data-testid', () => {
      render(<ErrorBanner message="Error" data-testid="sync-error" />);
      expect(screen.getByTestId('sync-error-copy')).toBeDefined();
    });

    it('should keep dismiss as the first button so existing callers still hit it', () => {
      const onDismiss = vi.fn();
      render(<ErrorBanner message="Error" onDismiss={onDismiss} data-testid="run-error" />);

      const first = screen.getByTestId('run-error').querySelector('button');
      expect(first?.getAttribute('aria-label')).toBe('Dismiss');
      fireEvent.click(first as HTMLButtonElement);
      expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('should copy the exact message to the clipboard', async () => {
      const writeText = stubClipboard(() => Promise.resolve());
      const message = 'DUPLICATE_VALUE: duplicate value found on record 001Ax000003AbCdEFG';
      render(<ErrorBanner message={message} />);

      fireEvent.click(screen.getByTestId('error-banner-copy'));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(message);
      });
    });

    it('should confirm the copy on the button label', async () => {
      render(<ErrorBanner message="Error" />);
      fireEvent.click(screen.getByTestId('error-banner-copy'));
      expect(await screen.findByRole('button', { name: 'Copied!' })).toBeDefined();
    });

    it('should return to the copy label after the confirmation delay', async () => {
      render(<ErrorBanner message="Error" />);
      fireEvent.click(screen.getByTestId('error-banner-copy'));
      await screen.findByRole('button', { name: 'Copied!' });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Copy' })).toBeDefined();
      });
    });

    it('should not claim a copy when the clipboard rejects', async () => {
      stubClipboard(() => Promise.reject(new Error('denied')));
      render(<ErrorBanner message="Error" />);

      fireEvent.click(screen.getByTestId('error-banner-copy'));

      await Promise.resolve();
      expect(screen.queryByRole('button', { name: 'Copied!' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy' })).toBeDefined();
    });
  });

  it('should not throw when the host exposes no clipboard', () => {
    Reflect.deleteProperty(navigator, 'clipboard');
    render(<ErrorBanner message="Error" />);
    expect(() => fireEvent.click(screen.getByTestId('error-banner-copy'))).not.toThrow();
    expect(screen.queryByRole('button', { name: 'Copied!' })).toBeNull();
  });

  it('should keep long unbroken text and line breaks inside the banner', () => {
    const message = 'Row 1 failed\nRow 2 failed on 001Ax000003AbCdEFGHIJKLMNOPQRSTUVWXYZ012345';
    render(<ErrorBanner message={message} />);
    const banner = screen.getByTestId('error-banner');
    const text = banner.querySelector('span');
    expect(text).not.toBeNull();
    expect(text?.textContent).toBe(message);
    expect(text?.className).toContain('whitespace-pre-wrap');
    expect(text?.className).toContain('wrap-break-word');
  });
  describe('what the error means and what to do', () => {
    it('says it under a handler error, from its message, in the wording every module shares', () => {
      render(
        <ErrorBanner message="ENTITY_IS_LOCKED: entity is locked for editing" code="UNKNOWN" />,
      );

      const hint = screen.getByTestId('error-hint');
      expect(hint.textContent).toContain(i18n.t('errors.entityLocked.explanation'));
      expect(hint.textContent).toContain(i18n.t('errors.entityLocked.action'));
      // The raw line stays as it came, and is what the copy button copies.
      expect(screen.getByTestId('error-banner').querySelector('span')?.textContent).toBe(
        'ENTITY_IS_LOCKED: entity is locked for editing',
      );
      expect(screen.getByRole('alert').contains(hint)).toBe(true);
    });

    it('says it by the code the host sent when the message names none', () => {
      render(
        <ErrorBanner
          message="FLS violation on 'Account': fields [Rating] are not updateable."
          code="CRUD_FLS_DENIED"
        />,
      );
      expect(screen.getByTestId('error-hint').textContent).toContain(
        i18n.t('errors.permissionDenied.action'),
      );
    });

    it('reads the message of an error that came with no code', () => {
      render(
        <ErrorBanner message="UNABLE_TO_LOCK_ROW: unable to obtain exclusive access" code={null} />,
      );
      expect(screen.getByTestId('error-hint').textContent).toContain(
        i18n.t('errors.rowLocked.explanation'),
      );
    });

    it('takes the wording of the module it is in', () => {
      render(
        <ErrorBanner
          message="REQUIRED_FIELD_MISSING: Required fields are missing: [Name]"
          code={null}
          module="seed"
        />,
      );
      expect(screen.getByTestId('error-hint').textContent).toContain(
        i18n.t('errors.requiredFieldMissing.seed.action'),
      );
    });

    it('says nothing more of a message no code was asked for, as a check of the page’s own', () => {
      render(<ErrorBanner message="ENTITY_IS_LOCKED: entity is locked" />);
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });

    it('says nothing more of an error the panel already worded by its code', () => {
      render(
        <ErrorBanner
          message={i18n.t('errors.orgAuthExpired.explanation')}
          code="ORG_AUTH_EXPIRED"
        />,
      );
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });

    it('says once how a session is renewed, under a message that says it already', () => {
      const { rerender } = render(
        <ErrorBanner message="INVALID_SESSION_ID: Session expired or invalid" code="UNKNOWN" />,
      );
      expect(screen.getByTestId('error-hint')).toBeTruthy();
      rerender(
        <ErrorBanner
          message={
            'INVALID_SESSION_ID: Session expired or invalid — 12 records were written. ' +
            i18n.t('errors.orgAuthExpired.action')
          }
          code="UNKNOWN"
        />,
      );
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });

    it('says nothing more of a message it knows nothing of', () => {
      render(<ErrorBanner message="Bridge query timed out" code="UNKNOWN" />);
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });
  });

  describe('Report this run', () => {
    // The report is a part of its own, fetched the first time a banner draws it.
    beforeAll(async () => {
      await import('./RunReport');
    });

    /*
     * An org's error as it comes: a record Id, a username, an org alias and
     * an account's name in its words. The Ids are of the documentation's
     * `xx` pod.
     */
    const hostile =
      'REQUIRED_FIELD_MISSING: Required fields are missing: [Name] on 001xx000003DGb2AAG ' +
      'for jane.doe@example.com in acme-uat (Northwind Holdings)';

    it('offers the bug form under the error of a run, filled with its module and its code', async () => {
      render(
        <ErrorBanner
          message={hostile}
          code={null}
          module="seed"
          report={{ module: 'Seed', outcome: 'failed', orgType: 'Sandbox' }}
          data-testid="quick-seed-error"
        />,
      );
      const link = await screen.findByTestId('quick-seed-error-report-link');
      expect(link.textContent).toContain(i18n.t('report.thisRun'));
      expect(link.getAttribute('target')).toBe('_blank');
      const url = new URL(link.getAttribute('href') ?? '');
      expect(`${url.origin}${url.pathname}`).toBe(
        'https://github.com/StephaneBerthoz/sandforge/issues/new',
      );
      expect(url.searchParams.get('module')).toBe('Seed');
      expect(url.searchParams.get('orgtype')).toBe('Sandbox');
      expect(url.searchParams.get('title')).toBe('[Bug]: Seed run failed (REQUIRED_FIELD_MISSING)');
    });

    it('puts nothing of the message in the address', async () => {
      render(
        <ErrorBanner
          message={hostile}
          code={null}
          report={{ module: 'Seed', outcome: 'failed' }}
        />,
      );
      const href = (await screen.findByTestId('error-banner-report-link')).getAttribute('href');
      const readable = decodeURIComponent((href ?? '').replace(/\+/g, ' '));
      for (const word of [
        '001xx000003DGb2AAG',
        'jane',
        'example.com',
        'acme',
        'Northwind',
        '[Name]',
      ]) {
        expect(readable).not.toContain(word);
      }
    });

    it('takes the code the host sent with the error', async () => {
      render(
        <ErrorBanner
          message="The run stopped."
          code="SYNC_TARGET_UNWRITABLE"
          report={{ module: 'Sync', outcome: 'refused' }}
        />,
      );
      const href = (await screen.findByTestId('error-banner-report-link')).getAttribute('href');
      expect(new URL(href ?? '').searchParams.get('title')).toBe(
        '[Bug]: Sync run refused (SYNC_TARGET_UNWRITABLE)',
      );
    });

    it('offers nothing under an error that is not a run’s', () => {
      render(<ErrorBanner message={hostile} code={null} />);
      expect(screen.queryByTestId('error-banner-report')).toBeNull();
      expect(screen.queryByText(i18n.t('report.thisRun'))).toBeNull();
    });
  });
});
