import { describe, it, expect } from 'vitest';
import { TimeframeViews, placeOf } from '../TimeframeViews.js';

const MIN = 60_000;
const bars = (n: number, step = MIN) => Array.from({ length: n }, (_, i) => ({ time: i * step }));
const view = (offset: number, barWidth = 8, barSpacing = 2, width = 400) => ({ barWidth, barSpacing, offset, chartRect: { width } });
const AUTO = { auto: true as const };
const past = (time: number) => ({ latest: false as const, time });

describe('placeOf', () => {
  it('reads the moment at the centre of the plot between two bars', () => {
    // Centre at 10.5 units: half way through bar 10; the last bar is off screen.
    expect(placeOf(bars(500), view(105 - 200), MIN)).toEqual(past(10.5 * MIN));
  });
  it('keeps the latest bar by its distance from the right edge while it is on screen', () => {
    // Bar 49 is drawn at 49 * 10 + 4 - 194 = 300: 100 px from the right edge.
    expect(placeOf(bars(50), view(194), MIN)).toEqual({ latest: true, fromRight: 100 });
  });
  it('gives null without bars', () => {
    expect(placeOf([], view(0), MIN)).toBeNull();
  });
});

describe('TimeframeViews', () => {
  it('brings each timeframe back with its own price scale, none for one not shown yet', () => {
    const views = new TimeframeViews();
    views.leave('5m', '1h', view(0), past(1), { auto: false, min: 10, max: 20 });
    expect(views.priceFor('1h')).toBeUndefined();
    views.placedAt(view(0), true);
    views.leave('1h', '5m', view(0), past(1), AUTO);
    expect(views.priceFor('5m')).toEqual({ auto: false, min: 10, max: 20 });
    expect(views.priceFor('1h')).toEqual(AUTO);
  });

  it('brings each timeframe back as it was left', () => {
    const views = new TimeframeViews();
    views.leave('5m', '1h', view(0, 12, 3), { latest: true, fromRight: 40 }, AUTO);
    // 1h has not been shown: it opens where 5m was looking.
    expect(views.pendingFor('1h', view(0))).toEqual({ latest: true, fromRight: 40 });
    views.placedAt(view(10), true);
    views.leave('1h', '5m', view(-300, 4, 1), past(42), AUTO);
    expect(views.pendingFor('5m', view(0))).toEqual({ latest: true, fromRight: 40 });
    expect(views.zoomFor('5m')).toBe(15);
    expect(views.zoomFor('1h')).toBe(5);
    views.placedAt(view(0), true);
    views.leave('5m', '1h', view(0, 12, 3), { latest: true, fromRight: 40 }, AUTO);
    expect(views.pendingFor('1h', view(0))).toEqual(past(42));
  });

  it('opens a timeframe not shown yet where the last one was looking', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0), past(100), AUTO);
    views.placedAt(view(0), true);
    views.leave('5m', '15m', view(0), past(200), AUTO);
    expect(views.pendingFor('15m', view(0))).toEqual(past(200));
    expect(views.zoomFor('15m')).toBeUndefined();
  });

  it('stops waiting for older bars once the user moves the view', () => {
    const views = new TimeframeViews();
    views.leave('1h', '1m', view(0), past(5), AUTO);
    views.placedAt(view(10), false);
    expect(views.pendingFor('1m', view(10))).toEqual(past(5));
    expect(views.pendingFor('1m', view(200))).toBeNull();
    expect(views.pendingFor('1m', view(10))).toBeNull();
  });

  it('switching again before a series came saves nothing for the skipped timeframe', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0, 8, 2), past(77), AUTO);
    views.leave('5m', '15m', view(0, 8, 2), past(99), AUTO);
    expect(views.zoomFor('5m')).toBeUndefined();
    expect(views.pendingFor('15m', view(0))).toEqual(past(77));
  });

  it('opens as without it when there was nothing to look at', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0), null, AUTO);
    expect(views.pendingFor('5m', view(0))).toBeNull();
  });
});
