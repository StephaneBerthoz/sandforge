import { describe, expect, it } from 'vitest';
import { composedNameOf } from './composedName.js';

const both = [{ name: 'Name' }, { name: 'FirstName' }, { name: 'LastName' }];

describe('composedNameOf', () => {
  it('composes the name of the first and the last name the run writes, or of the one there is', () => {
    expect(composedNameOf('Name', { FirstName: 'Riley', LastName: 'Ashton' }, both)).toBe(
      'Riley Ashton',
    );
    expect(composedNameOf('Name', { FirstName: null, LastName: 'Ashton' }, both)).toBe('Ashton');
    expect(composedNameOf('Name', { LastName: 'Ashton' }, both)).toBe('Ashton');
  });

  it('keeps with the one made up the other, written as read, as the copy’s own name will read', () => {
    expect(
      composedNameOf('Name', { FirstName: 'Ottoline', LastName: 'Ashton' }, [{ name: 'LastName' }]),
    ).toBe('Ottoline Ashton');
  });

  it('gives none where both are written as read, empty or missing, nor for a name the run writes', () => {
    const real = { FirstName: 'Ottoline', LastName: 'Quenneville' };
    expect(composedNameOf('Name', real, [{ name: 'Name' }])).toBeUndefined();
    // The first name is empty, and the last one is the real one.
    expect(
      composedNameOf('Name', { FirstName: null, LastName: 'Quenneville' }, [{ name: 'FirstName' }]),
    ).toBeUndefined();
    expect(composedNameOf('Name', { FirstName: '', LastName: null }, both)).toBeUndefined();
    expect(composedNameOf('Name', {}, both)).toBeUndefined();
    expect(composedNameOf('Name', { Name: 'Acme Corp', LastName: 'Ashton' }, both)).toBeUndefined();
    expect(composedNameOf('Site', { LastName: 'Ashton' }, both)).toBeUndefined();
  });
});
