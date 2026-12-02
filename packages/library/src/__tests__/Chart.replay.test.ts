// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OHLCBar } from '@tradecanvas/commons';
import { Chart } from '../Chart.js';
import { installChartStubs, sizedHost } from './chartTestEnv.js';

function bars(n: number): OHLCBar[] {
  const t0 = Date.UTC(2026, 0, 1);
  return Array.from({ length: n }, (_, i) => {
    const p = 100 + Math.sin(i / 5) * 3;
    return { time: t0 + i * 60_000, open: p, high: p + 1, low: p - 1, close: p + 0.5, volume: 1000 };
  });
}

type ViewportProbe = {
  viewport: {
    getState(): { visibleRange: { from: number; to: number } };
    isAtEnd(): boolean;
    scrollBy(deltaPixels: number): void;
  };
};

let host: HTMLDivElement;
let chart: Chart;

beforeEach(() => {
  vi.useFakeTimers();
  installChartStubs();
  host = sizedHost();
  chart = new Chart(host, { chartType: 'candlestick' });
  chart.setData(bars(300));
});

afterEach(() => {
  chart.destroy();
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const probe = () => (chart as unknown as ViewportProbe).viewport;

describe('Chart replay', () => {
  it('keeps the newest replayed bar on screen as bars arrive', () => {
    chart.replayStart({ startIndex: 20, interval: 100, speed: 1 });
    for (let step = 1; step <= 150; step++) {
      vi.advanceTimersByTime(100);
      const newest = 20 + step - 1;
      const { to } = probe().getState().visibleRange;
      expect(to, `step ${step}`).toBeGreaterThanOrEqual(newest);
    }
    expect(probe().isAtEnd()).toBe(true);
  });

  it('starts at the replay position, not where the full series was scrolled', () => {
    // Look at old history first, then replay from bar 40.
    probe().scrollBy(-5000);
    chart.replayStart({ startIndex: 40, interval: 100, speed: 1 });
    vi.advanceTimersByTime(100);
    const { from, to } = probe().getState().visibleRange;
    expect(to).toBeGreaterThanOrEqual(40);
    expect(from).toBeLessThanOrEqual(40);
  });

  it('stops following while the user looks at history, like live data', () => {
    chart.replayStart({ startIndex: 150, interval: 100, speed: 1 });
    vi.advanceTimersByTime(100);
    probe().scrollBy(-3000); // drag back into history
    const before = probe().getState().visibleRange;
    vi.advanceTimersByTime(500);
    expect(probe().getState().visibleRange).toEqual(before);
  });

  it('jumps forward to the scrubbed bar even while the user looks at history', () => {
    chart.replayStart({ startIndex: 150, interval: 100, speed: 1 });
    vi.advanceTimersByTime(100);
    chart.replayPause();
    probe().scrollBy(-3000);
    chart.replaySeek(250);
    const { from, to } = probe().getState().visibleRange;
    expect(to).toBeGreaterThanOrEqual(250);
    expect(from).toBeLessThanOrEqual(250);
  });

  it('starts over at the new position when replay is restarted', () => {
    chart.replayStart({ startIndex: 200, interval: 100, speed: 1 });
    vi.advanceTimersByTime(300);
    chart.replayStop();
    chart.replayStart({ startIndex: 30, interval: 100, speed: 1 });
    vi.advanceTimersByTime(100);
    const { from, to } = probe().getState().visibleRange;
    expect(to).toBeGreaterThanOrEqual(30);
    expect(from).toBeLessThanOrEqual(30);
  });

  it('jumps to the scrubbed bar on seek', () => {
    chart.replayStart({ startIndex: 200, interval: 100, speed: 1 });
    vi.advanceTimersByTime(100);
    chart.replayPause();
    chart.replaySeek(60);
    const { from, to } = probe().getState().visibleRange;
    expect(to).toBeGreaterThanOrEqual(60);
    expect(from).toBeLessThanOrEqual(60);
  });
});

describe('Chart replay session', () => {
  const last = () => (chart.getData() as OHLCBar[]).at(-1)!;
  const priceLine = () => (chart as unknown as { currentPriceLine: { getPrice(): number | null } }).currentPriceLine.getPrice();

  it('shows the cut at once when started paused', () => {
    chart.replayStart({ startIndex: 120, interval: 100, speed: 1, paused: true });
    expect(chart.getData().length).toBe(121);
    expect(chart.getReplayState()).toBe('paused');
    expect(chart.isReplayActive()).toBe(true);
  });

  it('keeps live bars out of the replay and brings them back on stop', () => {
    const live = bars(300);
    chart.replayStart({ startIndex: 100, interval: 100, speed: 1, paused: true });
    const next = { ...live[299], time: live[299].time + 60_000, close: 999 };
    chart.appendBar(next);
    chart.updateLastBar({ ...next, close: 1001 });
    expect(chart.getData().length).toBe(101);
    expect(last().close).not.toBe(1001);

    chart.replayStop();
    expect(chart.isReplayActive()).toBe(false);
    expect(chart.getData().length).toBe(301);
    expect(last().close).toBe(1001);
  });

  it('puts the price line on the replayed close', () => {
    const live = bars(300);
    chart.replayStart({ startIndex: 50, interval: 100, speed: 1, paused: true });
    expect(priceLine()).toBe(live[50].close);
    chart.replaySeek(80);
    expect(priceLine()).toBe(live[80].close);
  });

  it('goes on over a new series, at the same time', () => {
    chart.replayStart({ startIndex: 50, interval: 100, speed: 1, paused: true });
    const at = chart.getData()[50].time;
    chart.setData(bars(300).map((b) => ({ ...b, close: b.close + 1 })));
    expect(chart.isReplayActive()).toBe(true);
    expect(chart.getData().at(-1)?.time).toBe(at);
    chart.replayStop();
    expect(chart.getData().length).toBe(300);
  });

  it('turns auto-scale back on for the replay', () => {
    chart.setAutoScale(false);
    chart.replayStart({ startIndex: 50, interval: 100, speed: 1, paused: true });
    expect(chart.isAutoScale()).toBe(true);
  });

  it('keeps live ticks and setCurrentPrice off the replayed bar and price line', () => {
    const live = bars(300);
    chart.replayStart({ startIndex: 100, interval: 100, speed: 1, paused: true });
    chart.updateLastBarFromTick({ price: 4242, time: live[299].time });
    chart.setCurrentPrice(4343);
    expect(last().close).toBe(live[100].close);
    expect(priceLine()).toBe(live[100].close);

    chart.replayStop();
    expect(last().close).toBe(4242);
    expect(priceLine()).toBe(4343);
  });

  it('a restart replays the live series including bars that arrived meanwhile', () => {
    const live = bars(300);
    chart.replayStart({ startIndex: 100, interval: 100, speed: 1, paused: true });
    chart.appendBar({ ...live[299], time: live[299].time + 60_000, close: 777 });
    chart.replayStart({ startIndex: 300, interval: 100, speed: 1, paused: true });
    expect(chart.getData().length).toBe(301);
    expect(last().close).toBe(777);
  });

  it('does not open a session without data', () => {
    chart.setData([]);
    chart.replayStart({ startIndex: 0, paused: true });
    expect(chart.isReplayActive()).toBe(false);
    chart.appendBar(bars(1)[0]);
    expect(chart.getData().length).toBe(1);
  });

  it('pauses on the last bar at the end', () => {
    chart.replayStart({ startIndex: 297, interval: 100, speed: 1 });
    vi.advanceTimersByTime(1000);
    expect(chart.getReplayState()).toBe('paused');
    expect(chart.getReplayProgress().current).toBe(299);
    expect(chart.getData().length).toBe(300);
  });
});



describe('Host-owned replay viewport', () => {
  const state = () => (chart as unknown as { viewport: { getState(): {
    offset: number; barWidth: number; barSpacing: number; chartRect: { width: number };
  } } }).viewport.getState();
  const x = (index: number) => {
    const s = state();
    return index * (s.barWidth + s.barSpacing) + s.barWidth / 2 - s.offset;
  };

  it('keeps existing candle positions and zoom until the replay frontier reaches the right margin', () => {
    const source = bars(300);
    chart.setData(source.slice(0, 30));
    chart.setHostReplayViewport(true);
    const s = state();
    const slot = s.barWidth + s.barSpacing;
    chart.scrollBars((x(29) - s.chartRect.width * 0.4) / slot);
    const originalX = x(29);
    const originalUnit = state().barWidth + state().barSpacing;
    expect(originalX).toBeCloseTo(s.chartRect.width * 0.4, 1);
    chart.appendBar(source[30]);
    expect(x(29)).toBeCloseTo(originalX, 1);
    expect(state().barWidth + state().barSpacing).toBeCloseTo(originalUnit);
    let i = 31;
    while (i < source.length && x(i - 1) + originalUnit < state().chartRect.width * 0.9) chart.appendBar(source[i++]);
    expect(x(29)).toBeCloseTo(originalX, 1);
    chart.appendBar(source[i++]);
    expect(x(i - 1)).toBeCloseTo(state().chartRect.width * 0.9, 1);
    chart.appendBar(source[i]);
    expect(x(i)).toBeCloseTo(state().chartRect.width * 0.9, 1);
  });

  it('preserves the latest candle anchor on a timeframe resample', () => {
    const source = bars(30);
    chart.setData(source);
    chart.setHostReplayViewport(true);
    const s = state();
    chart.scrollBars((x(29) - s.chartRect.width * 0.55) / (s.barWidth + s.barSpacing));
    const originalX = x(29);
    const originalUnit = state().barWidth + state().barSpacing;
    chart.setData(source.filter((_, i) => i % 5 === 0));
    expect(x(5)).toBeCloseTo(originalX, 1);
    expect(state().barWidth + state().barSpacing).toBeCloseTo(originalUnit);
  });

  it('keeps a manually held price range through host timeframe resampling', () => {
    const source = bars(60);
    chart.setData(source);
    chart.setHostReplayViewport(true);
    // The price-axis drag holds the scale without changing the configured
    // default (Auto). Reproduce that exact operation without pointer input.
    const held = chart as unknown as { holdPriceScale(): void; viewport: { scalePriceRange(factor: number): void } };
    held.holdPriceScale();
    held.viewport.scalePriceRange(1.5);
    const before = chart.captureHostReplayView()!;
    expect(before.autoScale).toBe(false);
    chart.setData(source.filter((_, i) => i % 5 === 0));
    const after = chart.captureHostReplayView()!;
    expect(after.autoScale).toBe(false);
    expect(after.priceRange).toEqual(before.priceRange);
    chart.setData(source);
    expect(chart.captureHostReplayView()!.priceRange).toEqual(before.priceRange);
    // A different symbol is not a same-series update. Its price range must
    // fit the new prices and the configured automatic default is restored.
    chart.setHostReplayViewport(false);
    chart.setData(source.map(b => ({ ...b, open: b.open + 1000, high: b.high + 1000, low: b.low + 1000, close: b.close + 1000 })));
    chart.setHostReplayViewport(true);
    expect(chart.isAutoScale()).toBe(true);
    expect(chart.captureHostReplayView()!.priceRange.min).toBeGreaterThan(900);
  });

  it('still fits price ranges when host replay auto-scale is enabled', () => {
    chart.setHostReplayViewport(true);
    chart.setAutoScale(true);
    const before = chart.captureHostReplayView()!;
    chart.setData(bars(30).map(b => ({ ...b, open: b.open + 100, high: b.high + 100, low: b.low + 100, close: b.close + 100 })));
    expect(chart.isAutoScale()).toBe(true);
    expect(chart.captureHostReplayView()!.priceRange.min).toBeGreaterThan(before.priceRange.max);
  });

  it('does not pull a historical view to the newest candle', () => {
    const source = bars(301);
    chart.setHostReplayViewport(true);
    chart.scrollBars(-100);
    const before = state().offset;
    chart.appendBar(source[300]);
    expect(state().offset).toBeCloseTo(before);
  });
});
