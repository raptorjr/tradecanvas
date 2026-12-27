import { describe, it, expect } from 'vitest';
import { mergeDestination, marketTickPrice } from '../OrderMergePreview.js';
import { unitViewport } from '../../drawings/__tests__/fixtures.js';
import { layoutTags } from '../tradingTags.js';
describe('tick-based merge resolution', () => {
  it('matches only the same rounded tick at every zoom, including decimal ticks and both approaches', () => {
    for (const tick of [.1, .25, 1]) for (const range of [{ min: 0, max: 100 }, { min: 30, max: 90 }, { min: 1, max: 1000 }]) {
      const viewport = { ...unitViewport, priceRange: range };
      const source = { id: 's', side: 'sell' as const, type: 'limit' as const, price: 80, quantity: 2, quantitySplitDraggable: true };
      const target = { ...source, id: 'd', price: 40, quantity: 1 };
      for (const direction of [-1, 1]) {
        expect(mergeDestination(source, 40 + direction * .49 * tick, 1, [source, target], viewport, undefined, tick)).toBe(target);
        expect(mergeDestination(source, 40 + direction * .51 * tick, 1, [source, target], viewport, undefined, tick)).toBeUndefined();
        expect(mergeDestination(source, 40 + direction * tick, 1, [source, target], viewport, undefined, tick)).toBeUndefined();
        expect(marketTickPrice(40 + direction * .49 * tick, tick)).toBe(40);
        expect(marketTickPrice(40 + direction * .8 * tick, tick)).toBeCloseTo(40 + direction * tick);
      }
      expect(mergeDestination(source, 40, 1, [source, target], viewport, undefined, tick)).toBe(target);
      expect(mergeDestination(source, 40, 1, [source, target, { ...target, id: 'duplicate' }], viewport, undefined, tick)).toBeUndefined();
      expect(mergeDestination(source, 40, 1, [source, target], viewport)).toBeUndefined();
      expect(mergeDestination(source, 40, 1, [source, target], viewport, () => false, tick)).toBeUndefined();
    }
  });
  it('floating tags overlap without displacing static tags and normal layout still separates them', () => {
    for (const side of ['left', 'right'] as const) {
      const tags = [{ y: 20, width: 60 }, { y: 23, width: 60, floating: true }, { y: 26, width: 60 }];
      const plot = { left: 0, right: 300 };
      const staticOnly = layoutTags([tags[0], tags[2]], plot, side);
      const preview = layoutTags(tags, plot, side);
      expect(preview[0]).toEqual(staticOnly[0]); expect(preview[2]).toEqual(staticOnly[1]);
      expect(preview[1].x).toBe(preview[0].x);
      const settled = layoutTags(tags.map(t => ({ ...t, floating: false })), plot, side);
      expect(new Set(settled.map(x => x.x)).size).toBe(3);
    }
  });
});
