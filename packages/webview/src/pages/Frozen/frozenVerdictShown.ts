import type { FrozenVerifyVerdict } from '@sandforge/shared';
import type { BadgeVariant } from '../../components/ui/Badge';

/** How a verification's verdict is drawn: the key of its word, and its pill. */
export interface FrozenVerdictShown {
  label: string;
  variant: BadgeVariant;
}

const VARIANTS: Readonly<Record<FrozenVerifyVerdict['status'], BadgeVariant>> = {
  passed: 'success',
  partial: 'warning',
  unstable: 'warning',
  failed: 'error',
};

/**
 * The verdict of a verification as the page says it. One that `passed` with a
 * check that was not made is of the others alone: said "Not fully checked",
 * on a pill of no colour, never passed. A verdict that found something amiss
 * says that first, the check that was not made being in its list.
 */
export function frozenVerdictShown(
  status: FrozenVerifyVerdict['status'],
  notChecked: boolean,
): FrozenVerdictShown {
  return status === 'passed' && notChecked
    ? { label: 'frozen.verify.status.notFullyChecked', variant: 'default' }
    : { label: `frozen.verify.status.${status}`, variant: VARIANTS[status] };
}
