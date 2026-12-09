import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { haptics, useSoundProfile } from './audioHaptics';

describe('sound profile', () => {
  it('tells subscribers when Settings picks a profile', () => {
    const seen: string[] = [];
    const unsubscribe = haptics.subscribe(() => seen.push(haptics.profile));
    haptics.setProfile('silent');
    haptics.setProfile('crisp');
    unsubscribe();
    haptics.setProfile('thock');
    expect(seen).toEqual(['silent', 'crisp']);
  });

  it('turns sounds off when they are on, and never on, after Settings chose Silent', () => {
    haptics.setProfile('bubble');
    haptics.setProfile('silent');
    expect(haptics.toggleSounds()).toBe('bubble');
    expect(haptics.toggleSounds()).toBe('silent');
  });

  it('brings back the profile the user picked, not a fixed one', () => {
    haptics.setProfile('crisp');
    expect(haptics.toggleSounds()).toBe('silent');
    expect(haptics.toggleSounds()).toBe('crisp');
  });

  it('renders on the server, where the landing page prerenders the demo app', () => {
    haptics.setProfile('crisp');
    const Probe = () => createElement('span', null, useSoundProfile());
    expect(renderToString(createElement(Probe))).toBe('<span>crisp</span>');
  });
});
