/** Why a button does not answer: the work it started, or something it waits for. */
export interface HeldButtonState {
  /** What it was pressed for is under way. */
  busy: boolean;
  /** It has nothing to act on yet: a field to fill in, an org to pick. */
  unavailable?: boolean;
}

/** What {@link heldButton} puts on a `<button>`. */
export interface HeldButtonProps {
  disabled: boolean;
  'aria-disabled': true | undefined;
  'aria-busy': true | undefined;
  onClick: (() => void) | undefined;
}

/**
 * A `<button>` of its own markup held while the work it started goes on, as
 * `Button` holds one that is `loading`: it says it is busy and ignores its
 * clicks, and keeps the keyboard. The `disabled` attribute, which it takes
 * only while it has nothing to act on, hands the keyboard to the page: the
 * next Tab started again from the top of the panel.
 */
export function heldButton(
  onClick: () => void,
  { busy, unavailable = false }: HeldButtonState,
): HeldButtonProps {
  return {
    disabled: unavailable && !busy,
    'aria-disabled': busy || undefined,
    'aria-busy': busy || undefined,
    onClick: busy ? undefined : onClick,
  };
}
