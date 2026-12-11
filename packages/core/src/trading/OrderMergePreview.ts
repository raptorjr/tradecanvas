import type { TradingOrder, ViewportState } from '@tradecanvas/commons';
import { priceToY } from '../viewport/ScaleMapping.js';
import { inPlot } from './plot.js';
import { TAG_COLLISION_DISTANCE } from './tradingTags.js';

export type MergeAllowed = (source: TradingOrder, destination: TradingOrder, quantity: number) => boolean;

/** Merge geometry uses the same distance as label collision; preview only. */
export function mergeDestination(source: TradingOrder, price: number, quantity: number, orders: TradingOrder[], viewport: ViewportState, allowed?: MergeAllowed): TradingOrder | undefined {
  if (!source.quantitySplitDraggable || source.draggable === false || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > source.quantity) return undefined;
  const y = priceToY(price, viewport);
  if (!inPlot(y, viewport)) return undefined;
  const compatible = (o: TradingOrder) => o.id !== source.id && o.quantitySplitDraggable === true && o.draggable !== false
    && o.side === source.side && o.type === source.type && o.label === source.label
    && Number.isSafeInteger(o.quantity) && o.quantity > 0
    && [source, o].every(x => x.stopLoss === undefined && x.takeProfit === undefined && x.trailingStop === undefined && x.stopPrice === undefined);
  const near = orders.filter(compatible).map(o => ({ o, y: priceToY(o.price, viewport) }))
    .filter(x => inPlot(x.y, viewport) && Math.abs(x.y - y) < TAG_COLLISION_DISTANCE)
    .sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y));
  const first = near[0];
  if (!first || near[1] && Math.abs(Math.abs(first.y - y) - Math.abs(near[1].y - y)) < 1e-6) return undefined;
  if (allowed && !allowed(source, first.o, quantity)) return undefined;
  return first.o;
}

export function mergedPreview(orders: TradingOrder[], source: TradingOrder, destination: TradingOrder, quantity: number): TradingOrder[] {
  const disabled = { draggable: false, quantityEditable: false, quantitySplitDraggable: false };
  return orders.flatMap(o => {
    if (o.id === source.id) return quantity < o.quantity ? [{ ...o, ...disabled, quantity: o.quantity - quantity }] : [];
    if (o.id === destination.id) return [{ ...o, ...disabled, quantity: o.quantity + quantity }];
    return [o];
  });
}

export function mergeBookKey(orders: TradingOrder[]): string {
  return JSON.stringify(orders.map(o => [o.id, o.side, o.type, o.label, o.price, o.quantity, o.draggable, o.quantitySplitDraggable, o.stopLoss, o.takeProfit, o.stopPrice, o.trailingStop]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
