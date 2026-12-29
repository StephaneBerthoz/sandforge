import { describe, expect, it } from 'vitest';
import {
  rolesWithTheirOpportunityNote,
  tasksWithTheirEmailNote,
  teamLinkedNote,
  withTheirAccountNote,
  writtenIn,
} from './platformNotes.js';

const RUN = writtenIn({ dryRun: false });
const SIMULATION = writtenIn({ dryRun: true });

describe('what a line says the platform wrote with the records of a run', () => {
  it('says it written after a run, and in the conditional of a simulation, which wrote nothing', () => {
    expect(withTheirAccountNote(RUN, 2)).toBe(
      ', 2 written by the platform with their person account',
    );
    expect(withTheirAccountNote(SIMULATION, 2)).toBe(
      ', 2 would be written by the platform with their person account',
    );
    expect(teamLinkedNote(SIMULATION, 1, 0)).toBe(
      ', 1 would be written by the platform with their opportunity, for its owner',
    );
    expect(rolesWithTheirOpportunityNote(SIMULATION, 1, 0)).toBe(
      ', 1 would be written by the platform with their opportunity, for its contact',
    );
  });

  it('counts the contacts of the person accounts outside a sample, and says them apart', () => {
    expect(withTheirAccountNote(RUN, 10, 60)).toBe(
      ', 70 written by the platform with their person account ' +
        '(60 of them outside the sample, with an account the run wrote)',
    );
  });

  it('says apart the rows of a team the target held already', () => {
    expect(teamLinkedNote(RUN, 1, 2)).toBe(
      ', 1 written by the platform with their opportunity, for its owner' +
        ', 2 on the team of their opportunity in the target already',
    );
  });

  it('says how many roles were given the fields they lacked', () => {
    expect(rolesWithTheirOpportunityNote(RUN, 3, 1)).toBe(
      ", 3 written by the platform with their opportunity, for its contact, 1 given the source's fields it lacked",
    );
    expect(rolesWithTheirOpportunityNote(RUN, 3, 2)).toContain('they lacked');
  });

  it('says the tasks written with their email, and how many were given the source’s fields', () => {
    expect(tasksWithTheirEmailNote(RUN, 2, 0)).toBe(', 2 written by the platform with their email');
    expect(tasksWithTheirEmailNote(RUN, 2, 1)).toBe(
      ", 2 written by the platform with their email, 1 given the source's fields it lacked",
    );
    expect(tasksWithTheirEmailNote(SIMULATION, 3, 2)).toBe(
      ", 3 would be written by the platform with their email, 2 given the source's fields they lacked",
    );
  });

  it('says nothing where there is none', () => {
    expect(withTheirAccountNote(RUN, 0)).toBe('');
    expect(teamLinkedNote(RUN, 0, 0)).toBe('');
    expect(rolesWithTheirOpportunityNote(RUN, 0, 0)).toBe('');
    expect(tasksWithTheirEmailNote(RUN, 0, 0)).toBe('');
  });
});
