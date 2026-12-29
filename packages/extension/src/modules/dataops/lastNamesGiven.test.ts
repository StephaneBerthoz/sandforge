import { describe, expect, it } from 'vitest';

import { LastNamesGiven } from './lastNamesGiven.js';

describe('LastNamesGiven', () => {
  it('says a last name was given to whoever is gone from a text, by any of their names', () => {
    const lasts = new LastNamesGiven();
    lasts.note(['paul roy', 'roy'], 'hale');
    lasts.note(['kim park', 'park'], 'hale');
    expect(lasts.isGivenFor('hale', ['roy'])).toBe(true);
    expect(lasts.isGivenFor('hale', ['martinez', 'kim park'])).toBe(true);
    expect(lasts.isGivenFor('hale', ['martinez'])).toBe(false);
    expect(lasts.isGivenFor('hale', [])).toBe(false);
    expect(lasts.isGivenFor('roy', ['paul roy'])).toBe(false);
  });

  it('takes a last name written as it was for no other', () => {
    const lasts = new LastNamesGiven();
    lasts.note(['hale'], 'hale');
    expect(lasts.isGivenFor('hale', ['hale'])).toBe(false);
  });
});
