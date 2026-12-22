import React from 'react';
import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../theme';

/** Props of {@link BrowserInstead}. */
export interface BrowserInsteadProps {
  /** Open the browser sign-in in place of the password form. */
  onBrowser: () => void;
  disabled: boolean;
  className?: string;
}

/**
 * Before a password is typed, and again after a login that failed: the orgs
 * of someone who starts now refuse this login by default, and "Login failed"
 * read as a wrong password. It says the rule, not that it is the cause here:
 * the refusal does not tell the two apart.
 */
export const BrowserInstead: React.FC<BrowserInsteadProps> = ({
  onBrowser,
  disabled,
  className,
}) => {
  const { t } = useTranslation();
  return (
    <div
      className={cn('grid gap-2 justify-items-start text-xs text-text-primary', className)}
      data-testid="org-browser-instead"
    >
      <p>{t('auth.passwordRefused')}</p>
      <Button
        variant="secondary"
        size="sm"
        icon={<Globe className="w-3.5 h-3.5" aria-hidden="true" />}
        onClick={onBrowser}
        disabled={disabled}
        data-testid="org-browser-instead-button"
      >
        {t('auth.oauthWeb')}
      </Button>
    </div>
  );
};
