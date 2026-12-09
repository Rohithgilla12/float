import { describe, expect, it } from 'vitest';
import { pointerMoves } from './SlashCommandMenu';

describe('pointerMoves', () => {
  it('ignores the event sent when the menu appears under a resting pointer', () => {
    const moved = pointerMoves();
    expect(moved({ clientX: 40, clientY: 120 })).toBe(false);
  });

  it('ignores events at the same spot, which a list scrolling under the pointer sends', () => {
    const moved = pointerMoves();
    moved({ clientX: 40, clientY: 120 });
    expect(moved({ clientX: 40, clientY: 120 })).toBe(false);
    expect(moved({ clientX: 40, clientY: 120 })).toBe(false);
  });

  it('reports a pointer that really moved', () => {
    const moved = pointerMoves();
    moved({ clientX: 40, clientY: 120 });
    expect(moved({ clientX: 40, clientY: 121 })).toBe(true);
    expect(moved({ clientX: 40, clientY: 121 })).toBe(false);
    expect(moved({ clientX: 39, clientY: 121 })).toBe(true);
  });
});
