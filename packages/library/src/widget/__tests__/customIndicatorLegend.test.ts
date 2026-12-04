import { expect, it } from 'vitest';
import { widgetIndicatorLabel } from '../indicatorInputWords.js';
import type { Translator } from '../i18n.js';
const t = ((key: string) => key) as Translator;
it('uses a custom label instead of numeric or choice parameters, including updated settings', () => {
  const descriptor = { defaultConfig: { opacity: 10, asia: true, london: false }, shortName: 'Sessions',
    legendLabel: (p: Readonly<Record<string, unknown>>) => 'Sessions · ' + (p.asia ? 'Asia' : 'London') };
  expect(widgetIndicatorLabel({ id: 'sessions', params: { opacity: 20, asia: true }, descriptor }, t)).toBe('Sessions · Asia');
  expect(widgetIndicatorLabel({ id: 'sessions', params: { opacity: 20, asia: false }, descriptor }, t)).toBe('Sessions · London');
  expect(widgetIndicatorLabel({ id: 'ema', params: { period: 20 }, descriptor: { defaultConfig: { period: 10 }, shortName: 'EMA' } }, t)).toBe('EMA 20');
});
