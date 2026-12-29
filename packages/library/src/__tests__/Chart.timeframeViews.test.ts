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
const show = (timeframe: '1m' | '1h', bars: OHLCBar[]) => {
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
    const target = END - 2500 * MIN;
    show('1h', series(500, HOUR));
    chart.goToTime(target);
    show('1m', series(1000, MIN));
    chart.prependBars(series(3000, MIN).slice(0, 2000));
    expect(Math.abs(centre() - target)).toBeLessThan(2 * MIN);
  });

  it('is off by default: a new timeframe opens at the latest bar', () => {
    chart.setRememberTimeframeViews(false);
    chart.goToTime(END - 600 * MIN);
    show('1h', series(500, HOUR));
    expect((chart as unknown as Probe).viewport.isAtEnd()).toBe(true);
  });
});
