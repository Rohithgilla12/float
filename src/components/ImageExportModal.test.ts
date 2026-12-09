import { describe, expect, it } from 'vitest';
import { cardLayout, cardLines, MAX_CARD_LINES } from './ImageExportModal';

describe('cardLines', () => {
  it('draws open and done todos differently', () => {
    expect(cardLines('- [ ] buy milk\n- [x] call mum\n* [X] pay rent')).toEqual([
      '☐ buy milk',
      '☑ call mum',
      '☑ pay rent',
    ]);
  });

  it('drops the title heading and blank lines, strips other heading marks, and bullets lists', () => {
    expect(cardLines('# Title\n\n## Plan\n- first\n* second\nplain')).toEqual([
      'Plan',
      '• first',
      '• second',
      'plain',
    ]);
  });

  it('keeps at most the lines the card shows', () => {
    const content = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(cardLines(content)).toHaveLength(MAX_CARD_LINES);
  });
});

describe('cardLayout', () => {
  it('matches the preview card height for a full note', () => {
    expect(cardLayout(438, 6, { trafficLights: true, watermark: true }).height).toBe(373);
  });

  for (const trafficLights of [true, false]) {
    for (const watermark of [true, false]) {
      for (let lines = 0; lines <= MAX_CARD_LINES; lines++) {
        it(`keeps text inside the window and clear of the footer (lights ${trafficLights}, footer ${watermark}, ${lines} lines)`, () => {
          const layout = cardLayout(438, lines, { trafficLights, watermark });
          const { win, body, footer } = layout;
          const contentTop = win.y + 1 + 20;
          const contentBottom = win.y + win.h - 1 - 20;

          expect(layout.titleY).toBe(contentTop + (trafficLights ? 26 : 0));
          expect(body.lineYs).toHaveLength(lines);
          for (const y of body.lineYs) {
            expect(y).toBeGreaterThanOrEqual(layout.titleY + 24);
            expect(y + body.lineHeight).toBeLessThanOrEqual(footer ? footer.ruleY : contentBottom);
          }
          if (footer) {
            expect(footer.textY + footer.lineHeight).toBe(contentBottom);
          } else {
            expect(footer).toBeNull();
          }
          expect(win.y + win.h + 32).toBe(layout.height);
          expect(layout.textX + layout.textWidth).toBe(win.x + win.w - 1 - 20);
        });
      }
    }
  }
});
