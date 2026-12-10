import { describe, expect, it } from 'vitest';
import { IndicatorEngine, registerBuiltInIndicators } from '@tradecanvas/core';
import { indicatorSource } from '@tradecanvas/commons';
import { readsChartPrices } from '../WidgetLegendView.js';

const engine = new IndicatorEngine();
registerBuiltInIndicators(engine);
const descriptors = new Map(engine.getAvailableIndicators().map(d => [d.id, d]));
const indicator = (id: string, params: Record<string, unknown> = {}) => ({ id, descriptor: descriptors.get(id)!, params });

describe('indicator readout price units', () => {
  it.each(['atr', 'adr', 'tr', 'macd', 'mom', 'po', 'stddev', 'ema', 'bb'])('uses the chart price precision for %s regardless of pane placement', id => {
    expect(readsChartPrices(indicator(id))).toBe(true);
  });
  it.each(['rsi', 'adx', 'roc', 'obv', 'sigma', 'ppo'])('keeps %s in its own units', id => {
    expect(readsChartPrices(indicator(id))).toBe(false);
  });
  it('does not apply the chart decimals to an independent overlay or unrelated left scale', () => {
    expect(readsChartPrices({ ...indicator('ema'), scale: 'left' })).toBe(false);
    const ema = indicator('ema');
    expect(readsChartPrices({ ...ema, descriptor: { ...ema.descriptor, independentScale: true } })).toBe(false);
  });
  it('does not apply the chart decimals to a moving average of another study', () => {
    expect(readsChartPrices(indicator('ema', { source: indicatorSource('rsi_1', 'value') }))).toBe(false);
  });
});
