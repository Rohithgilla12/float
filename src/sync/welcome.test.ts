import { expect, it } from 'vitest';
import { FREE_NOTE_LIMIT } from '../utils/license';
import { WELCOME_NOTES } from './welcome';

it('leaves a free user room for a new tab on a fresh install', () => {
  expect(WELCOME_NOTES.length).toBeLessThan(FREE_NOTE_LIMIT);
});
