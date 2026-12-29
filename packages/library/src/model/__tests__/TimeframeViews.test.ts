import { describe, it, expect } from 'vitest';
import { TimeframeViews, centreTime } from '../TimeframeViews.js';

const MIN = 60_000;
const bars = (n: number, step = MIN) => Array.from({ length: n }, (_, i) => ({ time: i * step }));
const view = (offset: number, barWidth = 8, barSpacing = 2, width = 400) => ({ barWidth, barSpacing, offset, chartRect: { width } });

describe('centreTime', () => {
  it('reads the moment at the centre of the plot between two bars', () => {
    // Centre at 10.5 units: half way through bar 10.
    expect(centreTime(bars(50), view(105 - 200), MIN)).toBe(10.5 * MIN);
  });
  it('carries on past the last bar with the interval', () => {
    expect(centreTime(bars(5), view(4.5 * 10 - 200), MIN)).toBe(4.5 * MIN);
  });
  it('gives null without bars', () => {
    expect(centreTime([], view(0), MIN)).toBeNull();
  });
});

describe('TimeframeViews', () => {
  it('keeps the latest bar, or the moment looked at, for the next timeframe', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0), true, 100);
    expect(views.pendingFor('5m', view(50))).toEqual({ latest: true });
    expect(views.pendingFor('1m', view(50))).toBeNull();
    views.placedAt(view(50), true);
    expect(views.pendingFor('5m', view(50))).toBeNull();
    views.leave('5m', '1m', view(-300), false, 42);
    expect(views.pendingFor('1m', view(0))).toEqual({ latest: false, time: 42 });
  });

  it('remembers each timeframe its own zoom', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0, 12, 3), false, 1);
    views.placedAt(view(0, 4, 1), true);
    views.leave('5m', '1m', view(0, 4, 1), false, 1);
    expect(views.zoomFor('1m')).toBe(15);
    expect(views.zoomFor('5m')).toBe(5);
    expect(views.zoomFor('1h')).toBeUndefined();
  });

  it('keeps the first moment while the user leaves the placed view alone', () => {
    const views = new TimeframeViews();
    views.leave('1m', '1h', view(0), false, 1000);
    views.placedAt(view(70), true);
    // 1h could not centre 1000 (edge of its data): its centre reads 1300.
    views.leave('1h', '1m', view(70), false, 1300);
    expect(views.pendingFor('1m', view(0))).toEqual({ latest: false, time: 1000 });
  });

  it('takes the new moment once the user has moved the view', () => {
    const views = new TimeframeViews();
    views.leave('1m', '1h', view(0), false, 1000);
    views.placedAt(view(70), true);
    views.leave('1h', '1m', view(-500), false, 600);
    expect(views.pendingFor('1m', view(0))).toEqual({ latest: false, time: 600 });
  });

  it('stops waiting for older bars once the user moves the view', () => {
    const views = new TimeframeViews();
    views.leave('1h', '1m', view(0), false, 5);
    views.placedAt(view(10), false);
    expect(views.pendingFor('1m', view(10))).toEqual({ latest: false, time: 5 });
    expect(views.pendingFor('1m', view(200))).toBeNull();
    expect(views.pendingFor('1m', view(10))).toBeNull();
  });

  it('switching again before a series came keeps the anchor and leaves the zoom alone', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0, 8, 2), false, 77);
    views.leave('5m', '15m', view(0, 8, 2), false, 99);
    expect(views.zoomFor('5m')).toBeUndefined();
    expect(views.pendingFor('15m', view(0))).toEqual({ latest: false, time: 77 });
  });

  it('opens as without it when there was nothing to look at', () => {
    const views = new TimeframeViews();
    views.leave('1m', '5m', view(0), false, null);
    expect(views.pendingFor('5m', view(0))).toBeNull();
  });
});
