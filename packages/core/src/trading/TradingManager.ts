import type { PointerReach } from '../interaction/pointerReach.js';
import type {
  TradingOrder,
  TradingPosition,
  TradingConfig,
  ViewportState,
  Theme,
  Point,
  FillEvent,
} from '@tradecanvas/commons';
import { DARK_THEME, DEFAULT_TRADING_CONFIG, priceTagText } from '@tradecanvas/commons';
import { droppedOnPlot, inPlot } from './plot.js';
import { priceToY, yToPrice } from '../viewport/ScaleMapping.js';
import { OrderRenderer } from './OrderRenderer.js';
import { PositionRenderer } from './PositionRenderer.js';
import { TradingDragHandler } from './TradingDragHandler.js';
import { drawQuantityPicker } from './quantityPicker.js';
import { OrderQuantityGesture } from './OrderQuantityGesture.js';
import { mergeDestination, mergedPreview, mergeBookKey, matchingMergeOrders, marketTickPrice } from './OrderMergePreview.js';
import { TradingContextMenu } from './TradingContextMenu.js';
import { BracketTool, bracketRiskReward } from './BracketTool.js';
import { OrderDraftTool } from './OrderDraftTool.js';
import { buttonAt, sameLineAction, type LineButton, type LineButtonAction } from './lineButtons.js';
import { renderFillMarks } from './fillMarks.js';
import { drawAxisBadge, drawTags, spreadAxisBadges, tagAt, type AxisBadge, type TagBox, type TagRect } from './tradingTags.js';
import { clampToPlot } from './plot.js';
import { AXIS_LABEL_HEIGHT } from '../ui/axisValueLabels.js';

/** Most fills kept for their marks; the oldest go first. */
const MAX_FILLS = 1000;
import type { OrderSide } from '@tradecanvas/commons';
import { tradingConfigFor } from '../style/overlayColors.js';

export class TradingManager {
  private orders: TradingOrder[] = [];
  private positions: TradingPosition[] = [];
  private currentPrice: number | null = null;
  private config: TradingConfig;

  private orderRenderer = new OrderRenderer();
  private positionRenderer = new PositionRenderer();
  private dragHandler: TradingDragHandler;
  private quantityGesture: OrderQuantityGesture | null = null;
  private mergeViewport: ViewportState | null = null;
  private mergePreviewId: string | undefined;
  private contextMenu = new TradingContextMenu();
  private bracket = new BracketTool();
  private orderDraft = new OrderDraftTool();
  /** The buttons on the lines as last drawn, for clicks and the cursor. */
  private buttons: LineButton[] = [];
  /** The tags that take their line when pressed, as last drawn. */
  private tagBoxes: TagBox[] = [];
  /** How far short of the plot's right edge the tags end (`setTagInset`). */
  private tagInset = 0;
  /** Where every tag was drawn last. */
  private drawnTags: TagRect[] = [];
  /** A press on a tag drags its line: how far the line sits from the pointer. */
  private grabOffset = 0;
  private fills: FillEvent[] = [];
  private realisedPnl = 0;

  private requestRender: (() => void) | null = null;
  private eventCallback: ((event: string, data: unknown) => void) | null = null;
  private container: HTMLElement | null = null;

  constructor(config?: Partial<TradingConfig>) {
    this.config = { ...DEFAULT_TRADING_CONFIG, ...config };
    this.dragHandler = new TradingDragHandler(this.config.dragThreshold);

    this.contextMenu.onItemSelect = (intent) => {
      this.eventCallback?.('orderPlace', intent);
    };
  }

  setContainer(container: HTMLElement): void {
    this.container = container;
  }

  setRequestRender(cb: () => void): void {
    this.requestRender = cb;
  }

  setEventCallback(cb: (event: string, data: unknown) => void): void {
    this.eventCallback = cb;
  }

  // --- State ---

  setOrders(orders: TradingOrder[]): void {
    const drag = this.dragHandler.getDragState();
    const optedInDrag = drag?.sourceType === 'order' && this.orders.find(o => o.id === drag.orderId)?.quantitySplitDraggable;
    if ((this.quantityGesture || optedInDrag) && mergeBookKey(this.orders) !== mergeBookKey(orders)) {
      this.cancelQuantityGesture();
      if (optedInDrag) this.dragHandler.cancel();
      this.mergePreviewId = undefined;
    }
    this.orders = orders;
    this.dropStaleStopDrag();
    const gesture = this.quantityGesture;
    if (gesture && !gesture.matches(orders.find(o => o.id === gesture.orderId))) this.cancelQuantityGesture();
    this.requestRender?.();
  }

  setPositions(positions: TradingPosition[]): void {
    this.positions = positions;
    this.dropStaleStopDrag();
    this.requestRender?.();
  }

  // --- Shown, and movable by hand ---

  /** The positions, orders and fills are left off the chart: none is drawn, none takes a press. */
  private hidden = false;
  /** Their lines and tags don't move by hand; the buttons on them still act. */
  private locked = false;

  /**
   * Hide or show the positions, the orders and the fill marks. Hidden, none
   * is drawn and none can be pressed; a bracket or an order being placed
   * still shows. They are still kept, and still change as the adapter says.
   */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    if (hidden) {
      this.dragHandler.cancel();
      this.cancelQuantityGesture();
      if (this.armed?.type === 'editOrderQuantity') this.armed = null;
    }
    this.requestRender?.();
  }

  isHidden(): boolean {
    return this.hidden;
  }

  /**
   * Lock or unlock the positions' and orders' lines: locked, neither a line
   * nor its tag is dragged (a stop, a target, an order's price), and a
   * position offers no SL or TP to drag out. Their buttons still act.
   */
  setLocked(locked: boolean): void {
    if (locked === this.locked) return;
    this.locked = locked;
    if (locked) {
      this.dragHandler.cancel();
      this.cancelQuantityGesture();
      if (this.armed?.type === 'editOrderQuantity') this.armed = null;
    }
    this.requestRender?.();
  }

  isLocked(): boolean {
    return this.locked;
  }

  /** The positions as drawn: none while hidden. */
  private shownPositions(): TradingPosition[] {
    return this.hidden ? [] : this.positions;
  }

  /** The orders as drawn: none while hidden. */
  private shownOrders(): TradingOrder[] {
    return this.hidden ? [] : this.orders;
  }

  /**
   * A stop or target being dragged whose position is gone, or one being added
   * that the position now has (the broker set it meanwhile): the drag is
   * called off, so letting go sends nothing for it.
   */
  private dropStaleStopDrag(): void {
    const drag = this.dragHandler.getDragState();
    if (!drag || drag.sourceType === 'order') return;
    const order = drag.created ? this.orders.find((o) => o.id === drag.orderId) : undefined;
    if (order?.addStops?.includes(drag.sourceType)) return;
    const position = this.positions.find((p) => p.id === drag.orderId);
    if (position && !(drag.created && position[drag.sourceType] !== undefined)) return;
    this.dragHandler.cancel();
    this.grabOffset = 0;
  }

  getOrders(): TradingOrder[] {
    return [...this.orders];
  }

  getPositions(): TradingPosition[] {
    return [...this.positions];
  }

  /** The latest price (`setCurrentPrice`), or null before the first. */
  getCurrentPrice(): number | null {
    return this.currentPrice;
  }

  setCurrentPrice(price: number): void {
    this.currentPrice = price;
    this.requestRender?.();
  }

  setConfig(config: Partial<TradingConfig>): void {
    Object.assign(this.config, config);
    if (!this.config.enabled) this.cancelQuantityGesture();
    this.requestRender?.();
  }

  // --- Fills ---

  /** Mark a fill on the chart (an execution adapter's `fill`). */
  addFill(fill: FillEvent): void {
    this.fills = [...this.fills.slice(-(MAX_FILLS - 1)), fill];
    this.realisedPnl += fill.pnl ?? 0;
    this.requestRender?.();
  }

  setFills(fills: readonly FillEvent[]): void {
    this.fills = fills.slice(-MAX_FILLS);
    this.realisedPnl = fills.reduce((sum, f) => sum + (f.pnl ?? 0), 0);
    this.requestRender?.();
  }

  /** The P&L the fills realised, all of them (the marks keep only the latest). */
  getRealisedPnl(): number {
    return this.realisedPnl;
  }

  getFills(): FillEvent[] {
    return [...this.fills];
  }

  // --- Buttons on the lines ---

  /** The button pressed: it acts when released over it (dragging off cancels). */
  private armed: LineButtonAction | null = null;

  /** Consume only quantity keys while a host-opted-in tag is held. */
  onQuantityGestureKeyDown(key: string, repeat = false): boolean {
    if (!this.quantityGesture) return false;
    if (key === 'Escape') return this.cancelQuantityGesture();
    if (!this.quantityGesture.key(key, repeat)) return false;
    this.requestRender?.();
    return true;
  }

  /** Whether the row of numbers is up: a quantity tag is held and its line has not moved yet. */
  isPickingQuantity(): boolean {
    return !!this.quantityGesture && !this.quantityGesture.dragging && this.quantityGesture.choices.length > 0;
  }

  /** Discard a quantity gesture without emitting an order intent. */
  cancelQuantityGesture(): boolean {
    if (!this.quantityGesture) return false;
    this.quantityGesture = null;
    this.mergePreviewId = undefined;
    this.armed = null;
    this.requestRender?.();
    return true;
  }

  /** Whether `pos` is over a button on an order or position line. */
  isOverButton(pos: Point): boolean {
    const button = buttonAt(this.buttons, pos);
    return this.config.enabled && button !== null && (button.action.type !== 'editOrderQuantity' || (!this.hidden && !this.locked));
  }

  /** A button's intent: cancel an order, close or reverse a position, remove a stop. */
  private runButton(action: LineButtonAction): void {
    switch (action.type) {
      case 'editOrderQuantity': {
        const order = this.orders.find(o => o.id === action.orderId);
        if (!this.hidden && !this.locked && this.config.enabled && order?.quantityEditable === true && order.draggable !== false && order.quantity === action.quantity && order.price === action.price) {
          this.eventCallback?.('orderQuantityClick', { orderId: order.id, quantity: order.quantity, price: order.price });
        }
        break;
      }
      case 'cancelOrder':
        this.eventCallback?.('orderCancel', { orderId: action.orderId });
        break;
      case 'closePosition':
        this.eventCallback?.('positionClose', { positionId: action.positionId });
        break;
      case 'reversePosition':
        this.eventCallback?.('positionReverse', { positionId: action.positionId });
        break;
      case 'removeStop':
        this.eventCallback?.('positionModify', { positionId: action.positionId, [action.which]: null });
        break;
      case 'trailStop':
        this.eventCallback?.('positionModify', { positionId: action.positionId, trailingStop: action.distance });
        break;
    }
  }

  // --- Bracket placement ---

  /** Begin placing a bracket (entry + SL + TP) at `entry` for `side`. */
  startBracket(side: OrderSide, entry: number): void {
    this.bracket.start(side, entry);
    this.requestRender?.();
  }

  cancelBracket(): void {
    if (!this.bracket.isActive()) return;
    this.bracket.cancel();
    this.requestRender?.();
  }

  /** Emit `bracketPlace` with the current draft and clear it. No-op if inactive. */
  confirmBracket(): boolean {
    const draft = this.bracket.getDraft();
    if (!draft) return false;
    this.eventCallback?.('bracketPlace', {
      side: draft.side,
      entry: draft.entry,
      stopLoss: draft.stopLoss,
      takeProfit: draft.takeProfit,
      riskReward: bracketRiskReward(draft),
    });
    this.bracket.cancel();
    this.requestRender?.();
    return true;
  }

  isBracketActive(): boolean {
    return this.bracket.isActive();
  }

  // --- Single-order placement (drag-to-create) ---

  /** Begin a draggable single-order draft at `price` for `side`. */
  startOrderDraft(side: OrderSide, price: number): void {
    this.orderDraft.start(side, price);
    this.requestRender?.();
  }

  cancelOrderDraft(): void {
    if (!this.orderDraft.isActive()) return;
    this.orderDraft.cancel();
    this.requestRender?.();
  }

  /** Emit `orderPlace` with the drafted order (type inferred vs the market). */
  confirmOrderDraft(): boolean {
    const intent = this.orderDraft.toIntent(this.currentPrice);
    if (!intent) return false;
    this.eventCallback?.('orderPlace', intent);
    this.orderDraft.cancel();
    this.requestRender?.();
    return true;
  }

  isOrderDraftActive(): boolean {
    return this.orderDraft.isActive();
  }

  /** Whether `pos` is over an order line or a position's SL/TP that can be dragged. */
  isOverDraggableLine(pos: Point, viewport: ViewportState, tolerance = 8): boolean {
    if (!this.config.enabled) return false;
    const tag = tagAt(this.tagBoxes, pos.x, pos.y);
    // Locked, an order's or a position's tag takes no drag; a bracket or an order being placed still does.
    if (tag && !buttonAt(this.buttons, pos)) return !this.locked || tag.grab.kind === 'bracket' || tag.grab.kind === 'draft';
    const near = (price: number | undefined) => {
      if (price === undefined) return false;
      const y = priceToY(price, viewport);
      return inPlot(y, viewport) && Math.abs(pos.y - y) <= tolerance;
    };
    if (this.locked) return false;
    for (const o of this.shownOrders()) {
      if (o.draggable !== false && near(o.price)) return true;
    }
    for (const p of this.shownPositions()) {
      if (near(p.stopLoss) || near(p.takeProfit)) return true;
    }
    return false;
  }

  // --- Pointer events ---

  /**
   * A press at `pos`. `reach` widens what it takes for a finger: the handles
   * of a bracket or order draft, the lines' buttons, the lines.
   */
  onPointerDown(pos: Point, viewport: ViewportState, reach?: Pick<PointerReach, 'handle' | 'order' | 'button'>): boolean {
    if (!this.config.enabled) return false;
    // A button on a tag acts; anywhere else on a tag takes its own line, whatever line is nearer.
    const button = buttonAt(this.buttons, pos, reach?.button);
    const tag = button ? null : tagAt(this.tagBoxes, pos.x, pos.y);
    if (tag && this.grabTag(tag, pos)) {
      this.requestRender?.();
      return true;
    }
    this.grabOffset = 0;
    // Bracket handles take priority over order/position drags while placing.
    if (this.bracket.isActive() && this.bracket.beginDrag(pos, viewport, reach?.handle)) {
      this.requestRender?.();
      return true;
    }
    if (this.orderDraft.isActive() && this.orderDraft.beginDrag(pos, viewport, reach?.handle)) {
      this.requestRender?.();
      return true;
    }
    // A button on a line before the line itself (an SL line is draggable too).
    if (button?.action.type === 'addStop') return this.dragOutStop(button.action, pos, viewport);
    if (button?.action.type === 'addOrderStop') return this.dragOutOrderStop(button.action, pos, viewport);
    if (button) {
      if (button.action.type === 'editOrderQuantity' && (this.hidden || this.locked)) return false;
      this.armed = button.action;
      if (button.action.type === 'editOrderQuantity') {
        const action = button.action;
        const order = this.orders.find(o => o.id === action.orderId);
        if (OrderQuantityGesture.enabled(order) && order.quantity === action.quantity && order.price === action.price) {
          this.quantityGesture = new OrderQuantityGesture(order, pos, viewport, this.config.quantityPicker);
          this.requestRender?.();
        }
      }
      return true;
    }
    if (this.locked) return false;
    return this.dragHandler.onPointerDown(pos, this.shownOrders(), this.shownPositions(), viewport, reach?.order ?? 8);
  }

  /**
   * Start dragging out the stop or target an SL or TP button adds, from where
   * the entry line. Only the small offset within the button is preserved.
   */
  private dragOutStop(action: Extract<LineButtonAction, { type: 'addStop' }>, pos: Point, viewport: ViewportState): boolean {
    const position = this.positions.find((p) => p.id === action.positionId);
    if (!position || this.locked) return false;
    const lineY = priceToY(position.entryPrice, viewport);
    if (!this.dragHandler.beginNewStop(position, action.which, position.entryPrice, lineY)) return false;
    this.grabOffset = lineY - pos.y;
    this.requestRender?.();
    return true;
  }

  /** The same from a working order's line. */
  private dragOutOrderStop(action: Extract<LineButtonAction, { type: 'addOrderStop' }>, pos: Point, viewport: ViewportState): boolean {
    const order = this.orders.find((o) => o.id === action.orderId);
    if (!order || this.locked || this.hidden) return false;
    const lineY = priceToY(order.price, viewport);
    if (!this.dragHandler.beginOrderStop(order, action.which, lineY)) return false;
    this.grabOffset = lineY - pos.y;
    this.requestRender?.();
    return true;
  }

  /** Start dragging the line `tag` is on, the line keeping its distance from the pointer at `pos`. */
  private grabTag(tag: TagBox, pos: Point): boolean {
    this.grabOffset = tag.lineY - pos.y;
    const grab = tag.grab;
    switch (grab.kind) {
      case 'bracket':
        return this.bracket.beginDragOn(grab.handle);
      case 'draft':
        return this.orderDraft.beginDragOn();
      case 'order': {
        if (this.locked) return false;
        const order = this.orders.find((o) => o.id === grab.orderId);
        return order !== undefined && this.dragHandler.beginOrder(order, tag.lineY);
      }
      case 'stop': {
        if (this.locked) return false;
        const position = this.positions.find((p) => p.id === grab.positionId);
        return position !== undefined && this.dragHandler.beginStop(position, grab.which, tag.lineY);
      }
    }
  }

  onPointerMove(pointer: Point, viewport: ViewportState): boolean {
    if (this.quantityGesture) {
      this.mergeViewport = viewport;
      this.quantityGesture.move(pointer, viewport, this.config.dragThreshold ?? 3);
      this.requestRender?.();
      return true;
    }
    if (this.armed) return true;
    // Dragged by its tag, the line keeps its distance from the pointer, and stays on the plot.
    const pos = this.grabOffset === 0 && !this.dragHandler.getDragState()?.created ? pointer : { x: pointer.x, y: clampToPlot(pointer.y + this.grabOffset, viewport) };
    if (this.bracket.isDragging()) {
      const consumed = this.bracket.drag(pos, viewport);
      if (consumed) this.requestRender?.();
      return consumed;
    }
    if (this.orderDraft.isDragging()) {
      const consumed = this.orderDraft.drag(pos, viewport);
      if (consumed) this.requestRender?.();
      return consumed;
    }
    if (!this.dragHandler.isActive()) return false;
    this.mergeViewport = viewport;
    const consumed = this.dragHandler.onPointerMove(pos, viewport);
    if (consumed) this.requestRender?.();
    return consumed;
  }

  /** End a press; `pos` is where it ended (none when the pointer left: a pressed button does nothing). */
  onPointerUp(pos?: Point): boolean {
    this.grabOffset = 0;
    const shownMerge = this.mergePreviewId;
    this.mergePreviewId = undefined;
    if (this.quantityGesture) {
      const gesture = this.quantityGesture;
      const action = this.armed;
      this.quantityGesture = null;
      this.armed = null;
      if (this.config.enabled && !this.hidden && !this.locked && gesture.matches(this.orders.find(o => o.id === gesture.orderId))) {
        const destination = gesture.destination(this.orders, this.config.orderMergeAllowed, this.config.orderMergeTickSize);
        // A merge has to have been shown. No merge at the end is a plain move,
        // even when the line passed another in the last frame drawn.
        const intent = !destination || destination.id === shownMerge ? gesture.finish(pos, this.orders, this.config.orderMergeAllowed, this.config.orderMergeTickSize) : null;
        if (intent) this.eventCallback?.('orderQuantityDrag', intent);
        else if (gesture.plainClick && action && pos) {
          const over = buttonAt(this.buttons, pos);
          if (over && sameLineAction(over.action, action)) this.runButton(action);
        }
      }
      this.requestRender?.();
      return true;
    }
    if (this.armed) {
      const action = this.armed;
      this.armed = null;
      const over = pos ? buttonAt(this.buttons, pos) : null;
      if (over && sameLineAction(over.action, action)) this.runButton(action);
      return true;
    }
    if (this.bracket.isDragging()) {
      this.bracket.endDrag();
      this.requestRender?.();
      return true;
    }
    if (this.orderDraft.isDragging()) {
      this.orderDraft.endDrag();
      this.requestRender?.();
      return true;
    }
    const hadDrag = this.dragHandler.isActive();
    const result = this.dragHandler.onPointerUp();
    if (result) {
      if (result.sourceType === 'order') {
        const source = this.orders.find(o => o.id === result.id);
        const destination = source && this.mergeViewport ? mergeDestination(source, result.newPrice, source.quantity, this.orders, this.mergeViewport, this.config.orderMergeAllowed, this.config.orderMergeTickSize) : undefined;
        const newPrice = destination?.price ?? (source?.quantitySplitDraggable ? marketTickPrice(result.newPrice, this.config.orderMergeTickSize) : result.newPrice);
        const blockedMerge = !!source && !!this.mergeViewport && !destination && matchingMergeOrders(source, result.newPrice, source.quantity, this.orders, this.mergeViewport, this.config.orderMergeTickSize).length > 0;
        // Never send a merge that was not displayed, or fall back to a raw
        // price after a displayed destination ceased being valid.
        if (!blockedMerge && newPrice !== result.previousPrice && (!destination || destination.id === shownMerge) && (!source?.quantitySplitDraggable || pos && this.mergeViewport && droppedOnPlot(pos, this.mergeViewport))) {
          this.eventCallback?.('orderModify', {
            orderId: result.id,
            newPrice,
            previousPrice: result.previousPrice,
          });
        }
      } else if (result.created && this.orders.some((o) => o.id === result.id && o.addStops?.includes(result.sourceType as 'stopLoss' | 'takeProfit'))) {
        this.eventCallback?.('orderStopAdd', { orderId: result.id, [result.sourceType]: result.newPrice });
      } else {
        this.eventCallback?.('positionModify', {
          positionId: result.id,
          [result.sourceType]: result.newPrice,
        });
      }
      this.requestRender?.();
      return true;
    }
    if (hadDrag) this.requestRender?.();
    return hadDrag;
  }

  /**
   * Call the press off (the browser took a touch back, a second finger
   * landed): a dragged line or handle goes back where it was, a pressed
   * button does nothing, and nothing is reported. True when there was one.
   */
  cancelPointer(): boolean {
    this.grabOffset = 0;
    let had = this.cancelQuantityGesture();
    if (this.armed) {
      this.armed = null;
      had = true;
    }
    if (this.bracket.isDragging()) {
      this.bracket.cancelDrag();
      had = true;
    }
    if (this.orderDraft.isDragging()) {
      this.orderDraft.cancelDrag();
      had = true;
    }
    if (this.dragHandler.cancel()) had = true;
    if (had) this.requestRender?.();
    return had;
  }

  onContextMenu(pos: Point, viewport: ViewportState): boolean {
    // Hidden, the orders would be placed out of sight: no menu to place them.
    if (!this.config.enabled || !this.config.contextMenu?.enabled || !this.container || this.hidden) return false;
    const price = yToPrice(pos.y, viewport);
    this.contextMenu.show(pos, price, this.container, this.config, (p) => priceTagText(p, viewport, this.config.pricePrecision));
    return true;
  }

  /** Where the tags were drawn last: what the legend leaves showing. */
  tagRects(): readonly TagRect[] {
    return this.drawnTags;
  }

  /**
   * Keep the tags `px` short of the plot's right edge, clear of a control
   * the chart draws there (the "+" by the price axis); 0 for none.
   */
  setTagInset(px: number): void {
    this.tagInset = Math.max(0, px);
  }

  // --- Render ---

  render(ctx: CanvasRenderingContext2D, viewport: ViewportState, theme: Theme): void {
    this.buttons = [];
    this.tagBoxes = [];
    this.drawnTags = [];
    if (!this.config.enabled) return;
    // Lines priced off the plot would otherwise paint over the time axis and
    // the panes below; restored even if a host callback (a label) throws.
    const { chartRect } = viewport;
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(chartRect.x, chartRect.y, chartRect.width, chartRect.height);
      ctx.clip();
      this.renderInPlot(ctx, viewport, theme);
    } finally {
      ctx.restore();
    }
  }

  private orderPreview(viewport: ViewportState): { orders: TradingOrder[]; drag: ReturnType<TradingDragHandler['getDragState']>; mergeId?: string; floatingOrder?: TradingOrder } {
    const orders = this.shownOrders(), drag = this.dragHandler.getDragState(), gesture = this.quantityGesture;
    if (gesture) {
      const mergeId = gesture.destination(orders, this.config.orderMergeAllowed, this.config.orderMergeTickSize)?.id;
      const preview = gesture.preview(orders, this.config.orderMergeAllowed, this.config.orderMergeTickSize);
      const source = orders.find(o => o.id === gesture.orderId);
      const floatingOrder = gesture.dragging && !mergeId ? preview.find(o => o.id === gesture.orderId && o.price !== source?.price) : undefined;
      return { orders: preview, drag, mergeId, floatingOrder };
    }
    const source = drag?.sourceType === 'order' && drag.currentPrice !== drag.startPrice ? orders.find(o => o.id === drag.orderId) : undefined;
    const destination = source && drag ? mergeDestination(source, drag.currentPrice, source.quantity, orders, viewport, this.config.orderMergeAllowed, this.config.orderMergeTickSize) : undefined;
    if (source && destination) return { orders: mergedPreview(orders, source, destination, source.quantity), drag: null, mergeId: destination.id };
    const roundedDrag = source?.quantitySplitDraggable && drag ? { ...drag, currentPrice: marketTickPrice(drag.currentPrice, this.config.orderMergeTickSize) } : drag;
    return { orders, drag: roundedDrag, floatingOrder: source?.quantitySplitDraggable && roundedDrag?.currentPrice !== source.price ? source : undefined };
  }

  private renderInPlot(ctx: CanvasRenderingContext2D, viewport: ViewportState, theme: Theme): void {
    // The config's colours, with the chart's style keys over them.
    const config = tradingConfigFor(this.config, theme);
    if (config.fillMarks !== false && !this.hidden) renderFillMarks(ctx, this.fills, viewport, config);

    // Static tags use the usual collision layout. An opted-in moving tag
    // may temporarily overlap them, without displacing the destination.
    // The tags laid out first keep the axis end: what is
    // being placed, then positions, then orders.
    const { orders, drag, mergeId, floatingOrder } = this.orderPreview(viewport);
    this.mergePreviewId = mergeId;
    this.mergeViewport = viewport;
    const positions = this.shownPositions();
    const gesture = this.quantityGesture;
    const orderConfig = gesture?.dragging || mergeId || floatingOrder ? { ...config, lineButtons: { ...config.lineButtons, cancel: false } } : config;
    // Locked, a position offers no stop or target to drag out.
    const positionConfig = this.locked ? { ...config, lineButtons: { ...config.lineButtons, addStops: false } } : config;
    this.positionRenderer.renderLines(ctx, positions, this.currentPrice, viewport, config, drag);
    this.orderRenderer.renderLines(ctx, orders, viewport, orderConfig, drag);
    this.bracket.renderLines(ctx, viewport, theme);
    this.orderDraft.renderLines(ctx, viewport, theme);
    const tags = [
      ...this.bracket.tags(viewport, theme),
      ...this.orderDraft.tags(viewport, theme, this.currentPrice),
      ...this.positionRenderer.tags(positions, this.currentPrice, viewport, positionConfig, drag),
      ...this.orderRenderer.tags(this.locked ? orders.map(o => o.quantityEditable || o.quantitySplitDraggable ? { ...o, quantityEditable: false, quantitySplitDraggable: false, addStops: undefined } : o.addStops ? { ...o, addStops: undefined } : o) : orders, viewport, orderConfig, drag, gesture && !gesture.dragging ? { orderId: gesture.orderId, quantity: gesture.quantity } : undefined, mergeId, floatingOrder),
    ];
    drawTags(ctx, tags, viewport, theme, this.buttons, this.tagBoxes, this.tagInset, this.drawnTags, config.tagSide);
    if (gesture && !gesture.dragging && gesture.choices.length) {
      const tag = tags.find(t => t.cells.some(c => c.kind === 'stamp' && c.action?.type === 'editOrderQuantity' && c.action.orderId === gesture.orderId));
      if (tag) drawQuantityPicker(ctx, gesture.choices, gesture.quantity, gesture.start, tag.y, tag.color, viewport, theme);
    }
  }

  /**
   * Draw position/order price badges on the price axis. Drawn after the
   * price axis so they paint ON TOP of the regular axis labels.
   */
  /**
   * The badges, spread among themselves; or, given `at` (one centre per line
   * of `axisBadgeLines`, as the chart placed all of its axis's tags), there.
   */
  renderAxisBadges(ctx: CanvasRenderingContext2D, viewport: ViewportState, theme: Theme, at?: readonly number[]): void {
    if (!this.config.enabled) return;
    if (at) {
      const { chartRect } = viewport;
      this.sortedAxisBadges(viewport, theme).forEach((badge, i) => {
        const y = at[i] ?? badge.y;
        // One pushed past the plot's edge is left out: it would sit on the time axis.
        if (!Number.isFinite(y) || y - AXIS_LABEL_HEIGHT / 2 < chartRect.y - 0.5 || y + AXIS_LABEL_HEIGHT / 2 > chartRect.y + chartRect.height + 0.5) return;
        drawAxisBadge(ctx, y, badge.text, badge.color, viewport, theme);
      });
      return;
    }
    for (const badge of spreadAxisBadges(this.axisBadges(viewport, theme), viewport)) {
      drawAxisBadge(ctx, badge.at, badge.text, badge.color, viewport, theme);
    }
  }

  /** Where the badges' lines are, top to bottom. */
  axisBadgeLines(viewport: ViewportState, theme: Theme = DARK_THEME): number[] {
    if (!this.config.enabled) return [];
    return this.sortedAxisBadges(viewport, theme).map((b) => b.y);
  }

  private sortedAxisBadges(viewport: ViewportState, theme: Theme): AxisBadge[] {
    return this.axisBadges(viewport, theme).sort((a, b) => a.y - b.y);
  }

  /** Every price the lines put on the axis, where their lines are. */
  private axisBadges(viewport: ViewportState, theme: Theme): AxisBadge[] {
    const config = tradingConfigFor(this.config, theme);
    const preview = this.orderPreview(viewport);
    return [
      ...this.positionRenderer.axisBadges(this.shownPositions(), viewport, config, this.dragHandler.getDragState()),
      ...this.orderRenderer.axisBadges(preview.orders, viewport, config, preview.drag),
      ...this.bracket.axisBadges(viewport, theme, this.config.pricePrecision),
      ...this.orderDraft.axisBadges(viewport, theme, this.config.pricePrecision),
    ];
  }

  /**
   * Where the axis badges sit (top to bottom), for the scale to keep clear
   * of. The theme colours them; where they sit is the same in any.
   */
  axisTagYs(viewport: ViewportState, theme: Theme = DARK_THEME): number[] {
    if (!this.config.enabled) return [];
    return spreadAxisBadges(this.axisBadges(viewport, theme), viewport).map((b) => b.at);
  }

  destroy(): void {
    this.quantityGesture = null;
    this.armed = null;
    this.contextMenu.destroy();
  }
}
