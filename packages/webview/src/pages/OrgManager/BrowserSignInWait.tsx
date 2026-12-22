import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';

/** Props of {@link BrowserSignInWait}. */
export interface BrowserSignInWaitProps {
  /** Stop the sign-in, and the `sf` that waits for the browser. */
  onCancel: () => void;
}

/**
 * What a browser sign-in shows while it waits. A tab closed by mistake left
 * the page two minutes with every way in disabled and nothing to click. It
 * replaces the form whose button was just pressed, so focus is moved onto
 * what it says rather than lost with the button.
 */
export const BrowserSignInWait: React.FC<BrowserSignInWaitProps> = ({ onCancel }) => {
  const { t } = useTranslation();
  const saidRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    saidRef.current?.focus();
  }, []);

  return (
    <div className="grid gap-2 max-w-lg justify-items-start" data-testid="org-web-wait">
      <p
        ref={saidRef}
        tabIndex={-1}
        role="status"
        className="flex items-start gap-1.5 text-xs text-text-primary outline-hidden"
      >
        <Loader2 className="w-3.5 h-3.5 mt-px shrink-0 animate-spin" aria-hidden="true" />
        <span>{t('auth.webWaiting')}</span>
      </p>
      <p className="text-xs text-text-secondary">{t('auth.webWaitingClosed')}</p>
      <Button variant="secondary" size="sm" onClick={onCancel} data-testid="org-web-cancel">
        {t('auth.deviceCancel')}
      </Button>
    </div>
  );
};
