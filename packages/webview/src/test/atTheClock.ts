/** An instant as a page writes it in English, at the clock of the machine the test runs on. */
export const atTheClock = (at: string, timeStyle: 'short' | 'medium'): string =>
  new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle }).format(new Date(at));
