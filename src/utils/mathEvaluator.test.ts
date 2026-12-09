import { describe, expect, it } from 'vitest';
import { evaluateMathExpression } from './mathEvaluator';

const answer = (input: string) => evaluateMathExpression(input)?.formattedResult ?? null;

describe('evaluateMathExpression', () => {
  it('evaluates plain arithmetic', () => {
    expect(answer('45 * 12=')).toBe('540');
    expect(answer('(100 + 50) / 2=')).toBe('75');
    expect(answer('10 / 4=')).toBe('2.5');
  });

  it('reads a thousands separator as part of the number', () => {
    expect(answer('1,000 + 500=')).toBe('1,500');
    expect(answer('$1,200 + $300=')).toBe('1,500');
    expect(answer('0.5 * 1,000=')).toBe('500');
    expect(answer('1,000,000 / 4=')).toBe('250,000');
  });

  it('can reuse its own formatted answer on the next line', () => {
    const first = answer('125 * 40=');
    expect(first).toBe('5,000');
    expect(answer(`${first} * 12=`)).toBe('60,000');
  });

  it('gives no answer for a comma that is not a thousands separator', () => {
    expect(answer('12,5 * 2=')).toBeNull();
    expect(answer('1,2 + 3=')).toBeNull();
    expect(answer('(1, 2)=')).toBeNull();
  });

  it('reads a number with leading zeros as decimal', () => {
    expect(answer('010 + 1=')).toBe('11');
    expect(answer('007 * 2=')).toBe('14');
    expect(answer('0.05 + 1.05=')).toBe('1.1');
  });

  it('keeps powers, roots and percentages working', () => {
    expect(answer('2^8=')).toBe('256');
    expect(answer('-2^2=')).toBe('-4');
    expect(answer('sqrt(144)=')).toBe('12');
    expect(answer('15% of 850=')).toBe('127.5');
    expect(answer('15% of 1,000=')).toBe('150');
  });

  it('gives no answer for text that is not arithmetic', () => {
    expect(answer('total=')).toBeNull();
    expect(answer('Math=')).toBeNull();
    expect(answer('a + 1=')).toBeNull();
  });
});
