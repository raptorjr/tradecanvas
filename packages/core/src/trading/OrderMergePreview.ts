import type { TradingOrder, ViewportState } from '@tradecanvas/commons';
import { priceToY } from '../viewport/ScaleMapping.js';
import { inPlot } from './plot.js';

export type MergeAllowed = (source: TradingOrder, destination: TradingOrder, quantity: number) => boolean;

/** Explicit two-market-tick magnet, independent of zoom and label layout. */
export const ORDER_MERGE_TICKS = 2;
export function mergeDestination(source: TradingOrder, price: number, quantity: number, orders: TradingOrder[], viewport: ViewportState, allowed?: MergeAllowed, tickSize?: number): TradingOrder | undefined {
  if (typeof tickSize !== 'number' || !Number.isFinite(tickSize) || tickSize <= 0 || !Number.isFinite(price)) return undefined;
  if (!source.quantitySplitDraggable || source.draggable === false || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > source.quantity) return undefined;
  const y = priceToY(price, viewport);
  if (!inPlot(y, viewport)) return undefined;
  const compatible = (o: TradingOrder) => o.id !== source.id && o.quantitySplitDraggable === true && o.draggable !== false
    && o.side === source.side && o.type === source.type && o.label === source.label
    && Number.isSafeInteger(o.quantity) && o.quantity > 0
    && [source, o].every(x => x.stopLoss === undefined && x.takeProfit === undefined && x.trailingStop === undefined && x.stopPrice === undefined);
  // Compare actual price distance, not rounded pixels. A small tolerance
  // avoids excluding an exact boundary due to floating-point representation.
  const epsilon = tickSize * 1e-7;
  const near = orders.filter(compatible).map(o => ({ o, y: priceToY(o.price, viewport), distance: Math.abs(o.price - price) }))
    .filter(x => inPlot(x.y, viewport) && x.distance <= ORDER_MERGE_TICKS * tickSize + epsilon)
    .sort((a, b) => a.distance - b.distance);
  const first = near[0];
  if (!first || near[1] && Math.abs(first.distance - near[1].distance) <= epsilon) return undefined;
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
