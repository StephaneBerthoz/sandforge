import { describe, expect, it } from 'vitest';

import { TasksGoneWithEmails } from './tasksGoneWithEmails.js';

const EMAIL = '02s000000000001AAA';
const TASK = '00T000000000001AAA';
const OTHER = '00T000000000002AAA';

describe('the tasks a removal deletes with the emails that name them', () => {
  it('are its own once it deleted their email, though the org answers them gone already', () => {
    const tasks = new TasksGoneWithEmails();
    tasks.names(EMAIL, TASK);

    expect(tasks.deletedByIt('EmailMessage', EMAIL, true)).toBe(true);
    // By either of its two ids.
    expect(tasks.deletedByIt('Task', TASK.slice(0, 15), false)).toBe(true);
    expect(tasks.deletedByIt('Task', OTHER, false)).toBe(false);
  });

  it('are nobody’s it can tell when the email itself was gone already', () => {
    const tasks = new TasksGoneWithEmails();
    tasks.names(EMAIL, TASK);

    expect(tasks.deletedByIt('EmailMessage', EMAIL, false)).toBe(false);
    expect(tasks.deletedByIt('Task', TASK, false)).toBe(false);
  });

  it('are told each as the org answered it when sent before their email', () => {
    const tasks = new TasksGoneWithEmails();
    tasks.names(EMAIL, TASK);

    expect(tasks.deletedByIt('Task', TASK, true)).toBe(true);
    expect(tasks.deletedByIt('EmailMessage', EMAIL, true)).toBe(true);
    expect(tasks.deletedByIt('Contact', '003000000000001AAA', true)).toBe(true);
    expect(tasks.deletedByIt('Contact', '003000000000001AAA', false)).toBe(false);
  });
});
