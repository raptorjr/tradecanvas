import type { OrderQuantityDragPayload, Point, TradingOrder, ViewportState } from '@tradecanvas/commons';
import { priceToY, yToPrice } from '../viewport/ScaleMapping.js';
import { PRICE_AXIS_WIDTH } from '@tradecanvas/commons';
import { clampToPlot } from './plot.js';
import { PICKER_LOCK_DISTANCE, PICKER_SLIDE_DISTANCE, quantityChoices, slideStep } from './quantityPicker.js';
import { mergeDestination, mergedPreview, matchingMergeOrders, marketTickPrice, type MergeAllowed } from './OrderMergePreview.js';

/** Host-owned quantity drag; preview copies never enter the order book. */
export class OrderQuantityGesture {
  private digits = '';
  private moved = false;
  private price: number;
  private viewport: ViewportState;
  private readonly offset: number;
  /** The numbers a slide picks from; none without a picker, or for one contract. */
  readonly choices: readonly number[];
  /** The number slid to, until digits are typed over it. */
  private slid: number | null = null;
  /** How far along the row the slide is, px, and the point it last got to. */
  private along = 0;
  private reached: Point;

  constructor(private readonly source: TradingOrder, readonly start: Point, viewport: ViewportState, picker?: { presets?: readonly number[] }) {
    this.source = { ...source };
    this.start = { ...start };
    this.reached = { ...start };
    this.price = source.price;
    this.viewport = viewport;
    this.offset = priceToY(source.price, viewport) - start.y;
    this.choices = picker && source.quantity > 1 ? quantityChoices(source.quantity, picker.presets) : [];
  }

  static enabled(order: TradingOrder | undefined): order is TradingOrder {
    return !!order && order.quantitySplitDraggable === true && order.draggable !== false
      && Number.isSafeInteger(order.quantity) && order.quantity > 0 && Number.isFinite(order.price);
  }

  matches(order: TradingOrder | undefined): boolean {
    return OrderQuantityGesture.enabled(order) && order.id === this.source.id && order.price === this.source.price
      && order.quantity === this.source.quantity && order.side === this.source.side && order.type === this.source.type
      && order.label === this.source.label;
  }

  get orderId(): string { return this.source.id; }
  get quantity(): number { return Math.min(this.source.quantity, Math.max(1, this.digits === '' ? this.slid ?? 1 : Number(this.digits))); }
  get dragging(): boolean { return this.moved; }
  get plainClick(): boolean { return !this.moved && this.digits === '' && this.slid === null; }

  key(key: string, repeat: boolean): boolean {
    if (/^\d$/.test(key)) {
      // Ignore auto-repeat so a held 2 does not become 22.
      if (!repeat && this.digits.length < 32) this.digits += key;
      return true;
    }
    if (key === 'Backspace') {
      this.digits = this.digits.slice(0, -1);
      return true;
    }
    return false;
  }

  move(pos: Point, viewport: ViewportState, threshold: number): void {
    this.viewport = viewport;
    if (!this.moved && (this.choices.length ? this.slide(pos, viewport) : Math.abs(pos.y - this.start.y) < threshold)) return;
    this.moved = true;
    this.price = yToPrice(clampToPlot(pos.y + this.offset, viewport), viewport);
  }

  /**
   * Before the line moves: right for more, left for fewer. Judged from where
   * the slide last got to, not from each small move, so an unsteady finger or
   * a thumb's arc still slides, and setting off up or down at an angle does
   * not change the number. True while the line stays put.
   */
  private slide(pos: Point, viewport: ViewportState): boolean {
    const dx = pos.x - this.reached.x;
    const dy = Math.abs(pos.y - this.reached.y);
    if (Math.abs(dx) >= PICKER_SLIDE_DISTANCE && Math.abs(dx) >= dy) {
      this.reached = { ...pos };
      const step = slideStep(this.choices.length, this.start.x, viewport);
      // Held within the row, so turning back at either end acts at once.
      this.along = Math.min(step * (this.choices.length - 1), Math.max(0, this.along + dx));
      const n = this.choices[Math.round(this.along / step)];
      if (n !== (this.slid ?? 1)) {
        this.slid = n;
        this.digits = '';
      }
      return true;
    }
    return dy < PICKER_LOCK_DISTANCE;
  }

  destination(orders: TradingOrder[], allowed?: MergeAllowed, tickSize?: number): TradingOrder | undefined {
    return this.moved ? mergeDestination(this.source, this.price, this.quantity, orders, this.viewport, allowed, tickSize) : undefined;
  }

  // Copies share the source ID only in the renderer; no preview controls
  // are enabled. The host's actual order book stays intact.
  preview(orders: TradingOrder[], allowed?: MergeAllowed, tickSize?: number): TradingOrder[] {
    if (!this.moved) return orders;
    const selected = this.quantity;
    const price = marketTickPrice(this.price, tickSize);
    if (price === this.source.price) return orders;
    const destination = this.destination(orders, allowed, tickSize);
    if (destination) return mergedPreview(orders, this.source, destination, selected);
    return orders.flatMap(order => {
      if (order.id !== this.source.id) return [order];
      const base = { ...order, draggable: false, quantityEditable: false, quantitySplitDraggable: false };
      return [
        ...(selected < order.quantity ? [{ ...base, quantity: order.quantity - selected }] : []),
        { ...base, quantity: selected, price },
      ];
    });
  }

  finish(pos: Point | undefined, orders: TradingOrder[], allowed?: MergeAllowed, tickSize?: number): OrderQuantityDragPayload | null {
    if (!this.moved || !pos) return null;
    const { chartRect: r } = this.viewport;
    // A slide to the last number may well end on the price axis.
    const right = r.x + r.width + (this.choices.length ? PRICE_AXIS_WIDTH : 0);
    if (pos.x < r.x || pos.x > right || pos.y < r.y || pos.y > r.y + r.height) return null;
    // Release uses the last pointer-move preview, not a different rounded price.
    const destination = this.destination(orders, allowed, tickSize);
    if (!destination && matchingMergeOrders(this.source, this.price, this.quantity, orders, this.viewport, tickSize).length) return null;
    const price = destination?.price ?? marketTickPrice(this.price, tickSize);
    if (!Number.isFinite(price) || price === this.source.price) return null;
    return { orderId: this.source.id, quantity: this.source.quantity, moveQuantity: this.quantity, previousPrice: this.source.price, newPrice: price };
  }
}
