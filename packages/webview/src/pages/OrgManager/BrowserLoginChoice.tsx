import React from 'react';
import { useTranslation } from 'react-i18next';
import { Globe } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';

/** Where every org but a sandbox or a scratch org logs in. */
export const LOGIN_PRODUCTION = 'https://login.salesforce.com';
/** Where a sandbox or a scratch org logs in. */
export const LOGIN_SANDBOX = 'https://test.salesforce.com';

/** Props of {@link BrowserLoginChoice}. */
export interface BrowserLoginChoiceProps {
  alias: string;
  onAlias: (alias: string) => void;
  /** Open the browser on this login page. */
  onStart: (loginUrl: string) => void;
  /** Ask for the org's own login page (My Domain) in place of the two. */
  onCustom: () => void;
  onCancel: () => void;
  disabled: boolean;
  /** The button the last sign-in was started from, for the focus to go back to. */
  lastStarted: string | null;
  startRef: React.Ref<HTMLButtonElement>;
}

/** The two login pages, a button each. */
const CHOICES = [
  { url: LOGIN_SANDBOX, labelKey: 'auth.webSandbox', testId: 'org-web-sandbox' },
  { url: LOGIN_PRODUCTION, labelKey: 'auth.webDeveloper', testId: 'org-web-developer' },
] as const;

/**
 * Which login page a browser sign-in opens, asked as two buttons that open
 * it. A list set to production by default sent people who came to connect a
 * sandbox to a page that refuses their username and password, with nothing
 * there to say why.
 */
export const BrowserLoginChoice: React.FC<BrowserLoginChoiceProps> = ({
  alias,
  onAlias,
  onStart,
  onCustom,
  onCancel,
  disabled,
  lastStarted,
  startRef,
}) => {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 max-w-lg" data-testid="org-web-choice">
      <Input
        label={t('org.alias')}
        value={alias}
        onChange={(e) => onAlias(e.target.value)}
        placeholder={t('org.aliasPlaceholder')}
        hint={t('org.aliasOptionalHint')}
        data-testid="inline-alias-input"
      />
      <div role="group" aria-labelledby="org-web-which" className="grid gap-2">
        <p id="org-web-which" className="text-xs font-medium text-text-primary">
          {t('auth.webWhich')}
        </p>
        <div className="flex flex-wrap gap-2">
          {CHOICES.map(({ url, labelKey, testId }) => (
            <Button
              key={url}
              ref={url === (lastStarted ?? CHOICES[0].url) ? startRef : undefined}
              icon={<Globe className="w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => onStart(url)}
              disabled={disabled}
              data-testid={testId}
            >
              {t(labelKey)}
            </Button>
          ))}
        </div>
        <p className="text-xs text-text-secondary">{t('auth.webWhichHint')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onCustom} data-testid="org-web-custom">
          {t('auth.loginCustom')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
};
