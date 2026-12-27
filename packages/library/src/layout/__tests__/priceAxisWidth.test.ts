import { describe, it, expect } from 'vitest';
import { PRICE_AXIS_WIDTH, autoPricePrecision } from '@tradecanvas/commons';
import { requiredPriceAxisWidth, nextPriceAxisWidth, AXIS_SHRINK_SLACK } from '../priceAxisWidth.js';

/** 6px per character, regardless of font. */
const measure = (text: string) => text.length * 6;
const base = { lastPrice: null, tagPrecision: null, locale: 'en-US', fontFamily: 'sans-serif', fontSizeSmall: 11, measure };

describe('autoPricePrecision', () => {
  it('matches the axis: 2 for normal assets, more for sub-dollar and sub-cent ones', () => {
    expect(autoPricePrecision(82_000, 86_000)).toBe(2);
    expect(autoPricePrecision(0.335, 0.342)).toBe(4);
    expect(autoPricePrecision(0.0000042, 0.0000045)).toBe(9); // four figures of the price: its step alone needs 8
    expect(autoPricePrecision(5, 5)).toBe(2); // degenerate range
  });
});

describe('requiredPriceAxisWidth', () => {
  it('measures the scale’s labels in the market’s decimals too', () => {
    // With 0 decimals every label is "123,456,789": 11 chars → 66px + 14px of margins = 80.
    // ("123,456,789.00" on the scale would need 14 chars: 84px + 14px label chrome = 98 → 100.)
    expect(requiredPriceAxisWidth({ ...base, min: 123_456_000, max: 123_456_789, tagPrecision: 0 })).toBe(80);
  });

  it('measures the scale’s labels as the axis writes them, in percent too', () => {
    const w = requiredPriceAxisWidth({ ...base, min: 25_000, max: 26_000, tagPrecision: 0, scaleLabel: () => '+1,234.56%' });
    // "+1,234.56%" = 10 chars → 60px + 14px label chrome = 74 → 76.
    expect(w).toBeGreaterThanOrEqual(74);
  });

  it('makes room for what the indicator panes write on the same axis', () => {
    // Prices of 110 fit the default; a CVD pane's tag "-1,766,028.9" is 12 chars → 72px + 14px tag chrome = 86 → 88.
    expect(requiredPriceAxisWidth({ ...base, min: 100, max: 120, paneTags: ['-1,766,028.9'] })).toBe(88);
    // Its scale's "-1,750,000" is 10 chars → 60px + 14px label chrome = 74 → 76.
    expect(requiredPriceAxisWidth({ ...base, min: 100, max: 120, paneLabels: ['-1,750,000'] })).toBe(76);
    expect(requiredPriceAxisWidth({ ...base, min: 100, max: 120, paneLabels: [], paneTags: [] })).toBe(PRICE_AXIS_WIDTH);
  });

  it('keeps the default width when labels are short', () => {
    expect(requiredPriceAxisWidth({ ...base, min: 10, max: 20 })).toBe(PRICE_AXIS_WIDTH);
  });

  it('goes below the default only as far as the labels allow, when given a lower minimum', () => {
    // "3,651.9" is 7 chars → 42px + 14px of margins = 56.
    const gold = { ...base, min: 3_630, max: 3_680, lastPrice: 3_651.9, tagPrecision: 1 };
    expect(requiredPriceAxisWidth(gold)).toBe(PRICE_AXIS_WIDTH);
    expect(requiredPriceAxisWidth({ ...gold, minWidth: 48 })).toBe(56);
    // Longer prices still get the room they need.
    expect(requiredPriceAxisWidth({ ...base, min: 123_456_000, max: 123_456_789, tagPrecision: 0, minWidth: 48 })).toBe(80);
  });

  it('makes room for the bar countdown where it is wider than the prices', () => {
    const gold = { ...base, min: 3_630, max: 3_680, lastPrice: 3_651.9, tagPrecision: 1, minWidth: 48 };
    expect(requiredPriceAxisWidth({ ...gold, countdown: '0:00' })).toBe(56);
    // "00:00:00" is 8 chars → 48px + 14px of margins = 62 → 64.
    expect(requiredPriceAxisWidth({ ...gold, countdown: '00:00:00' })).toBe(64);
    expect(requiredPriceAxisWidth({ ...gold, countdown: null })).toBe(56);
  });

  it('widens for sub-cent labels so the price tag is not clipped', () => {
    const w = requiredPriceAxisWidth({ ...base, min: 0.0000042, max: 0.0000045, lastPrice: 0.000004349 });
    // "0.000004349" = 11 chars → 66px + 14px of margins = 80.
    expect(w).toBe(80);
  });

  it('accounts for a longer explicit market precision', () => {
    const auto = requiredPriceAxisWidth({ ...base, min: 0.0000042, max: 0.0000045 });
    const fixed = requiredPriceAxisWidth({ ...base, min: 0.0000042, max: 0.0000045, tagPrecision: 12 });
    expect(fixed).toBeGreaterThan(auto);
  });
});

describe('nextPriceAxisWidth', () => {
  it('grows immediately', () => {
    expect(nextPriceAxisWidth(70, 88)).toBe(88);
  });

  it('only shrinks once enough room is spare, so panning does not twitch the axis', () => {
    expect(nextPriceAxisWidth(88, 88 - AXIS_SHRINK_SLACK + 4)).toBe(88);
    expect(nextPriceAxisWidth(88, 88 - AXIS_SHRINK_SLACK)).toBe(88 - AXIS_SHRINK_SLACK);
  });
});
