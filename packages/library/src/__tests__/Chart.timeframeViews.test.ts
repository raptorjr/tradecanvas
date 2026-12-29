// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OHLCBar } from '@tradecanvas/commons';
import { Chart } from '../Chart.js';
import { installChartStubs, sizedHost } from './chartTestEnv.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const END = Date.UTC(2025, 0, 10);
const series = (n: number, step: number): OHLCBar[] =>
  Array.from({ length: n }, (_, i) => ({ time: END - (n - 1 - i) * step, open: 100, high: 101, low: 99, close: 100, volume: 1 }));

type Probe = { viewport: { getState(): { barWidth: number; barSpacing: number; offset: number; chartRect: { width: number } }; isAtEnd(): boolean } };
let host: HTMLDivElement;
let chart: Chart;
const state = () => (chart as unknown as Probe).viewport.getState();
const unit = () => state().barWidth + state().barSpacing;
/** The time at the centre of the plot. */
const centre = () => {
  const vs = state(), data = chart.getData();
  const position = (vs.offset + vs.chartRect.width / 2) / unit();
  const i = Math.floor(position);
  return data[i].time + (position - i) * (data[i + 1].time - data[i].time);
};
const priceRange = () => { const r = (state() as unknown as { priceRange: { min: number; max: number } }).priceRange; return { min: r.min, max: r.max }; };
/** Where the latest bar is drawn. */
const lastX = () => { const vs = state(); return (chart.getData().length - 1) * unit() + vs.barWidth / 2 - vs.offset; };
const show = (timeframe: '1m' | '5m' | '1h', bars: OHLCBar[]) => {
  chart.setDataTimeframe(timeframe);
  chart.setData(bars);
};

beforeEach(() => {
  installChartStubs();
  host = sizedHost();
  chart = new Chart(host, { chartType: 'candlestick' });
  chart.setRememberTimeframeViews(true);
  show('1m', series(3000, MIN));
});

afterEach(() => {
  chart.destroy();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Chart.setRememberTimeframeViews', () => {
  it('opens the new timeframe at the moment the chart was looking at', () => {
    const target = END - 600 * MIN;
    chart.goToTime(target);
    show('1h', series(500, HOUR));
    expect(Math.abs(centre() - target)).toBeLessThan(HOUR);
    show('1m', series(3000, MIN));
    expect(Math.abs(centre() - target)).toBeLessThan(2 * MIN);
  });

  it('brings each timeframe back to where it was left, not where the last one was', () => {
    // 1m at the latest bar, 100 px in from the right edge.
    chart.scrollToEnd();
    const vs = state();
    (chart as unknown as { viewport: { scrollBy(d: number): void } }).viewport.scrollBy(-(100 - (vs.chartRect.width - lastX())));
    const minuteGap = state().chartRect.width - lastX();
    show('1h', series(500, HOUR));
    chart.goToTime(END - 200 * HOUR);
    show('1m', series(3001, MIN));
    expect(state().chartRect.width - lastX()).toBeCloseTo(minuteGap, 0);
    show('1h', series(500, HOUR));
    expect(Math.abs(centre() - (END - 200 * HOUR))).toBeLessThan(HOUR);
  });

  it('brings each timeframe back with its own price scale', () => {
    chart.setHostReplayViewport(true);
    // 5m: a range of the user's (as a drag of the price axis leaves).
    show('5m', series(1000, 5 * MIN));
    (chart as unknown as { priceFit: { hold(): void } }).priceFit.hold();
    (chart as unknown as { viewport: { setPriceRange(a: number, b: number): void } }).viewport.setPriceRange(80, 120);
    // 1h, not shown yet, is fitted to its own bars, not given 5m's range.
    show('1h', series(500, HOUR));
    expect(chart.isAutoScale()).toBe(true);
    expect(priceRange().max).toBeLessThan(110);
    // Another range of the user's on 1h.
    (chart as unknown as { priceFit: { hold(): void } }).priceFit.hold();
    (chart as unknown as { viewport: { setPriceRange(a: number, b: number): void } }).viewport.setPriceRange(50, 150);
    show('5m', series(1000, 5 * MIN));
    expect(chart.isAutoScale()).toBe(false);
    expect(priceRange()).toEqual({ min: 80, max: 120 });
    show('1h', series(500, HOUR));
    expect(priceRange()).toEqual({ min: 50, max: 150 });
    // 1m was left fitted: it comes back fitted.
    show('1m', series(3000, MIN));
    expect(chart.isAutoScale()).toBe(true);
  });

  it('stays at the latest bar when the chart was there', () => {
    chart.goToTime(END - 600 * MIN);
    chart.scrollToEnd();
    show('1h', series(500, HOUR));
    expect((chart as unknown as Probe).viewport.isAtEnd()).toBe(true);
  });

  it('gives each timeframe its own zoom', () => {
    const minuteZoom = unit();
    show('1h', series(500, HOUR));
    chart.zoomIn();
    chart.zoomIn();
    const hourZoom = unit();
    expect(hourZoom).not.toBeCloseTo(minuteZoom);
    show('1m', series(3000, MIN));
    expect(unit()).toBeCloseTo(minuteZoom);
    show('1h', series(500, HOUR));
    expect(unit()).toBeCloseTo(hourZoom);
  });

  it('wins over a host replay view, which would keep the latest bar on screen', () => {
    chart.setHostReplayViewport(true);
    const target = END - 600 * MIN;
    chart.goToTime(target);
    show('1h', series(500, HOUR));
    show('1m', series(3000, MIN));
    expect(Math.abs(centre() - target)).toBeLessThan(2 * MIN);
  });

  it('goes on to the moment as older bars come in', () => {
    const target = END - 2500 * 2 * MIN;
    show('1h', series(500, HOUR));
    chart.goToTime(target);
    // 5m not shown yet: it opens at the moment 1h showed, once its bars reach it.
    show('5m', series(200, 5 * MIN));
    chart.prependBars(series(1000, 5 * MIN).slice(0, 800));
    expect(Math.abs(centre() - target)).toBeLessThan(2 * 5 * MIN);
  });

  it('is off by default: a new timeframe opens at the latest bar', () => {
    chart.setRememberTimeframeViews(false);
    chart.goToTime(END - 600 * MIN);
    show('1h', series(500, HOUR));
    expect((chart as unknown as Probe).viewport.isAtEnd()).toBe(true);
  });
});
