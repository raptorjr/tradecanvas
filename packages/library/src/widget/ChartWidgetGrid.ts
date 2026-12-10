import type { ChartStyleOverrides, ChartStyleOverridesPatch, DataAdapter, DrawingOptions, DrawingState, DrawingStyle, DrawingToolType, Theme, ThemeName, VisibleRangeChangePayload } from '@tradecanvas/commons';
import { readChartStyleOverrides, tickerOf } from '@tradecanvas/commons';
import { ChartWidget } from './ChartWidget.js';
import type { ChartWidgetOptions, ChartSettingsState, WidgetLayoutsOptions, ChartMenuItemsContext, WidgetMenuItem } from './types.js';
import { readWidgetFeatures, type WidgetFeatures } from './widgetFeatures.js';
import { GRID_LAYOUT_SHAPES, GRID_LAYOUTS, gridAreas, gridChartCount, isGridLayout, placeGridCell, type GridLayout, type GridShape } from '../grid/gridShapes.js';
import { GridLayoutPicker } from './GridLayoutPicker.js';
import { injectWidgetStyles, removeWidgetStyles } from './WidgetStyles.js';
import { createTranslator, fill, resolveMessages, writingDirection, type MessageKey, type Translator } from './i18n.js';
import { createIcon } from './icons.js';
import { escapeHtml as esc } from './escapeHtml.js';
import { WidgetLayoutsUI } from './WidgetLayoutsUI.js';
import { LayoutSession } from '../state/LayoutSession.js';
import { localStorageLayouts, type SavedLayout } from '../state/layoutStorage.js';
import { parseLayoutJson, readWidgetLayout, type WidgetLayoutContent } from './widgetLayout.js';
import { readChartSettings, settingsStoreKey } from './chartSettingsStore.js';
import { utcToWallTime } from './wallTime.js';
import { isKeyTarget, isTyping, registerKeyRoot } from './keyTarget.js';
import { applyWidgetUI, resolveWidgetUI, type ResolvedWidgetUI, type WidgetUIPreset, type WidgetUITheme } from './widgetUI.js';
import { watchNarrow } from './narrowMode.js';
import { type DrawingControlsState, readDrawingControls, saveDrawingControls } from './drawingControlsState.js';
import { browserStorage } from './pageEnv.js';
import type { SelectionToolbarPlacement, SelectionToolbarWorkspace } from './WidgetSelectionToolbar.js';

// Dragging the price axis changes auto-scale as part of the individual viewport.
const PANE_SETTINGS = new Set<keyof ChartSettingsState>(['autoScale', 'logScale']);

/** What the charts of a grid follow from each other. */
export interface WidgetGridSync {
  /** A new symbol on one chart goes to all. */
  symbol: boolean;
  /** A new interval on one chart goes to all. */
  interval: boolean;
  /** The crosshair's time shows on every chart. */
  crosshair: boolean;
  /** Scrolling and zooming one chart moves the others to the same times. */
  time: boolean;
  /** Drawings are copied to the charts showing the same symbol. */
  drawings: boolean;
  /** A replay on one chart replays the others to the same time. */
  replay: boolean;
}

export const DEFAULT_GRID_SYNC: Readonly<WidgetGridSync> = { symbol: false, interval: false, crosshair: true, time: false, drawings: false, replay: false };

const SYNC_KEYS: readonly (keyof WidgetGridSync)[] = ['symbol', 'interval', 'crosshair', 'time', 'drawings', 'replay'];

/** Columns and rows of each arrangement, and where each chart sits in those with a large one. */
export const GRID_SHAPES: Readonly<Record<GridLayout, GridShape>> = GRID_LAYOUT_SHAPES;

export interface ChartWidgetGridOptions {
  /** How the charts are arranged. Default `'1x2'` (two side by side). */
  layout?: GridLayout;
  /** The arrangements the bar's picker offers, listed by chart count. Default all of them. */
  layoutChoices?: readonly GridLayout[];
  /**
   * Options for every chart. Leave `adapter` out of these when there is more
   * than one chart: an adapter keeps one stream, so each chart needs its own
   * (see `adapter`). A `feed` here serves every chart.
   */
  widget?: ChartWidgetOptions;
  /** Makes each chart's data adapter, `new BinanceAdapter()` say; called once per chart, but not for one with a `feed` (its own or `widget`'s). */
  adapter?: (index: number) => DataAdapter;
  /** Each chart's own options, by position (its symbol and interval, say), over `widget`. */
  cells?: readonly ChartWidgetOptions[];
  /** What the charts follow from each other; see {@link DEFAULT_GRID_SYNC}. */
  sync?: Partial<WidgetGridSync>;
  /** Named layouts of the whole grid (arrangement, sync and every chart). Default `true`. */
  layouts?: boolean | WidgetLayoutsOptions;
  /** The bar above the charts: arrangement, sync, layouts. Default `true`. */
  bar?: boolean;
  /** Move the active chart's native toolbar into one shared row above the grid. Default `false`. */
  sharedToolbar?: boolean;
  /** Put the arrangement picker in place of the replay button in the shared toolbar. Requires `sharedToolbar`; hides each chart's replay button. Default `false`. */
  layoutPickerInToolbar?: boolean;
  /** Replace the symbol info button with a symbol-only sync toggle in the shared toolbar. Default `false`. */
  symbolSyncInToolbar?: boolean;
  /** Share drawing controls across the grid and show one drawing sidebar. Default `false`. */
  sharedDrawingTools?: boolean;
  /** Optional browser-local key for remembering shared drawing controls across sessions. */
  sharedDrawingToolsStorageKey?: string;
  /** Opt in to shared chart settings and keep confirmed changes under this browser-local key. */
  sharedSettingsStorageKey?: string;
  /** The chart in use changed (pressed, or the grid shrank). */
  onActiveChange?: (index: number, widget: ChartWidget) => void;
  /** A chart was made: at the start, and when the grid grows. Feed it data, add indicators… */
  onChartAdd?: (widget: ChartWidget, index: number) => void;
  /** Static-data hosts can supply the selected chart's series synchronously, before layout restoration continues. */
  onChartSymbolChange?: (widget: ChartWidget, symbol: string) => void;
  /** Host chart-menu actions scoped to the exact originating chart. */
  onChartMenuItems?: (widget: ChartWidget, context: ChartMenuItemsContext) => readonly WidgetMenuItem[];
  /** A previously parked cell has finished restoring. */
  onChartUnpark?: (widget: ChartWidget, index: number) => void;
}

/** What a grid's named layout holds. */
export interface WidgetGridLayoutContent {
  v: 1;
  kind: 'grid';
  layout: GridLayout;
  sync: WidgetGridSync;
  active: number;
  cells: WidgetLayoutContent[];
}

interface Cell {
  el: HTMLDivElement;
  widget: ChartWidget;
  widgetRoot: HTMLElement | null;
  toolbar: HTMLElement | null;
  /** The native replay button, restored whenever this chart is not active. */
  replayButton: HTMLElement | null;
}

/** A detached copy of plain data (drawings): charts must not share objects they change in place. */
function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A grid's layout read back from storage, or `null` when it is not one. */
export function readGridLayout(value: unknown): WidgetGridLayoutContent | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.v !== 1 || v.kind !== 'grid' || !isGridLayout(v.layout) || !Array.isArray(v.cells)) return null;
  const cells = v.cells.map(readWidgetLayout);
  if (cells.some((c) => c === null)) return null;
  const rawSync = (typeof v.sync === 'object' && v.sync !== null ? v.sync : {}) as Record<string, unknown>;
  const sync = { ...DEFAULT_GRID_SYNC };
  for (const key of SYNC_KEYS) if (typeof rawSync[key] === 'boolean') sync[key] = rawSync[key] as boolean;
  const active = typeof v.active === 'number' && Number.isInteger(v.active) ? v.active : 0;
  return { v: 1, kind: 'grid', layout: v.layout, sync, active, cells: cells as WidgetLayoutContent[] };
}

/**
 * Several chart widgets side by side, each with its own symbol, interval,
 * indicators and drawings. A bar above them picks the arrangement, links them
 * (symbol, interval, crosshair, time, drawings) and saves the whole grid as a
 * named layout. The chart pressed last is the active one.
 */
export class ChartWidgetGrid {
  private root: HTMLDivElement;
  private cellsEl: HTMLDivElement;
  private sharedToolbarEl: HTMLDivElement | null = null;
  private sharedDrawingToolsEl: HTMLDivElement | null = null;
  private sharedDrawingControls: DrawingControlsState | null = null;
  private selectionWorkspace: SelectionToolbarWorkspace | null = null;
  private sharedStatusBarEl: HTMLDivElement | null = null;
  private cells: Cell[] = [];
  private layout: GridLayout;
  private sync: WidgetGridSync;
  private crosshairPriceSync = false;
  private active = 0;
  /** The chart under the pointer: scrolling there moves the others. */
  private hovered: Cell | null = null;
  /** Above 0 while the grid itself changes charts (a relay, a restore), so they don't pass it back. */
  private relayDepth = 0;
  /** The look given to setUI, for charts added later. */
  private uiTheme: WidgetUIPreset | WidgetUITheme | null = null;
  /** The style overrides given to applyOverrides, for charts added later. */
  private styleOverrides: ChartStyleOverrides = {};
  /** The switches given to setFeatures, for charts added later. */
  private featureSwitches: WidgetFeatures = {};
  /** Charts the grid shrank away from, by position: growing again brings them back as they were. */
  private parked = new Map<number, WidgetLayoutContent>();
  private drawingFrame = 0;
  private drawingSource: Cell | null = null;
  /** The bar's arrangement button and its menu. */
  private layoutPicker: GridLayoutPicker | null = null;
  private syncButtons = new Map<keyof WidgetGridSync, HTMLButtonElement>();
  private layoutsButton: HTMLButtonElement | null = null;
  /** A tab per chart: a narrow grid (a phone) shows one chart at a time. */
  private tabsEl: HTMLDivElement | null = null;
  private stopNarrow: () => void = () => {};
  private session: LayoutSession | null = null;
  private layoutsUI: WidgetLayoutsUI | null = null;
  private readonly t: Translator;
  private destroyed = false;
  private sharedSettings: Partial<ChartSettingsState> = {};
  private sharedLooks = new Map<string, ChartStyleOverridesPatch>();
  private sharedDrawingDefaults = new Map<DrawingToolType, { options: DrawingOptions; style: Partial<DrawingStyle> }>();
  private unregisterKeys: () => void = () => {};
  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== 's' && e.key !== 'S')) return;
    // Ctrl/Cmd+S saves the grid once it was used (else the page keeps its own Ctrl+S).
    if (!this.layoutsUI || isTyping() || !isKeyTarget(this.root, true)) return;
    e.preventDefault();
    void this.layoutsUI.save();
  };

  constructor(container: HTMLElement, private readonly options: ChartWidgetGridOptions = {}) {
    this.layout = isGridLayout(options.layout) ? options.layout : '1x2';
    this.sync = { ...DEFAULT_GRID_SYNC, ...options.sync };
    if (options.sharedSettingsStorageKey) {
      try {
        this.sharedSettings = readChartSettings(JSON.parse(browserStorage()?.getItem(options.sharedSettingsStorageKey) ?? 'null'), PANE_SETTINGS);
      } catch { /* Unreadable storage leaves the layout settings in place. */ }
    }
    if (options.sharedDrawingTools && options.sharedDrawingToolsStorageKey) {
      this.sharedDrawingControls = readDrawingControls(browserStorage(), options.sharedDrawingToolsStorageKey);
    }
    if (options.symbolSyncInToolbar && !options.sharedToolbar) throw new Error('symbolSyncInToolbar requires sharedToolbar.');
    if (options.layoutPickerInToolbar && !options.sharedToolbar) {
      throw new Error('layoutPickerInToolbar requires sharedToolbar.');
    }
    this.t = createTranslator(resolveMessages(options.widget?.locale, options.widget?.messages));
    injectWidgetStyles();

    this.root = document.createElement('div');
    this.root.className = 'tcw-root tcw-grid';
    // The bar and its menus are written the way the charts are.
    this.root.dir = writingDirection(options.widget?.dir, options.widget?.locale);
    this.root.dataset.tcwTheme = options.widget?.theme === 'light' ? 'light' : 'dark';
    applyWidgetUI(this.root, resolveWidgetUI(options.widget?.ui), { variables: options.widget?.ui !== undefined });
    if (options.bar !== false) this.root.appendChild(this.buildBar());
    if (options.layoutPickerInToolbar && !this.layoutPicker) this.layoutPicker = this.createLayoutPicker();
    if (options.sharedToolbar) {
      this.sharedToolbarEl = document.createElement('div');
      this.sharedToolbarEl.className = 'tcw-grid-active-toolbar';
      if (this.options.layoutPickerInToolbar && this.layoutPicker) {
        this.sharedToolbarEl.appendChild(this.layoutPicker.button);
      }
      this.root.appendChild(this.sharedToolbarEl);
    }
    if (options.sharedDrawingTools && this.sharedToolbarEl) {
      // Placement depends on screen size, not on the saved chart or symbol.
      const key = options.sharedDrawingToolsStorageKey ? options.sharedDrawingToolsStorageKey + ':selection-toolbar' : null;
      let placement: SelectionToolbarPlacement = null;
      try {
        const raw = key ? JSON.parse(browserStorage()?.getItem(key) ?? 'null') : null;
        if (raw?.mode === 'dock') placement = { mode: 'dock', fraction: Number.isFinite(raw.fraction) ? Math.max(0, Math.min(1, raw.fraction)) : 0.5 };
        else if (raw?.mode === 'float' && Number.isFinite(raw.left) && Number.isFinite(raw.top)) placement = { mode: 'float', left: raw.left, top: raw.top };
      } catch { /* Invalid or unavailable local placement. */ }
      const state: SelectionToolbarWorkspace = {
        root: this.root, placement,
        dock: () => this.sharedToolbarEl?.querySelector<HTMLElement>('.tcw-toolbar-spacer') ?? null,
        save: () => { try { if (key) browserStorage()?.setItem(key, JSON.stringify(state.placement)); } catch { /* Still shared in memory. */ } },
      };
      this.selectionWorkspace = state;
    }
    const workspace = document.createElement('div');
    workspace.className = 'tcw-grid-workspace';
    if (options.sharedDrawingTools) {
      this.sharedDrawingToolsEl = document.createElement('div');
      this.sharedDrawingToolsEl.className = 'tcw-grid-shared-drawing-tools';
      workspace.appendChild(this.sharedDrawingToolsEl);
    }
    this.cellsEl = document.createElement('div');
    this.cellsEl.className = 'tcw-grid-cells';
    workspace.appendChild(this.cellsEl);
    this.root.appendChild(workspace);
    if (options.sharedDrawingTools) {
      this.sharedStatusBarEl = document.createElement('div');
      this.sharedStatusBarEl.className = 'tcw-grid-shared-statusbar';
      this.root.appendChild(this.sharedStatusBarEl);
    }
    container.appendChild(this.root);
    // Narrow, one chart at a time, picked by its tab.
    this.stopNarrow = watchNarrow(this.root);

    this.applyShape();
    for (let i = 0; i < this.shapeCount(); i++) this.cells.push(this.createCell(i));
    this.markActive();
    // The bar takes the charts' theme (a Theme object can be dark or light).
    const theme = this.cells[0]?.el.querySelector<HTMLElement>('.tcw-root')?.dataset.tcwTheme;
    if (theme) this.root.dataset.tcwTheme = theme;

    if (options.layouts !== false) this.setupLayouts(options.layouts === true || options.layouts === undefined ? {} : options.layouts);
    // After the charts: the first of them takes the shortcuts until one is pressed.
    this.unregisterKeys = registerKeyRoot(this.root);
    document.addEventListener('keydown', this.onKeyDown);
  }

  private get relaying(): boolean {
    return this.relayDepth > 0;
  }

  /** Run `change` as the grid's own (the charts it changes don't pass it on). */
  private quietly<T>(change: () => T): T {
    this.relayDepth++;
    try {
      return change();
    } finally {
      this.relayDepth--;
    }
  }

  // --- Public API ---

  getWidget(index: number): ChartWidget | null {
    return this.cells[index]?.widget ?? null;
  }

  getWidgets(): ChartWidget[] {
    return this.cells.map((c) => c.widget);
  }

  getActiveIndex(): number {
    return this.active;
  }

  getActiveWidget(): ChartWidget {
    return this.cells[this.active].widget;
  }

  setActive(index: number): void {
    if (index < 0 || index >= this.cells.length || index === this.active) return;
    this.active = index;
    this.markActive();
    this.options.onActiveChange?.(index, this.cells[index].widget);
    this.session?.changed();
  }

  getLayout(): GridLayout {
    return this.layout;
  }

  /**
   * Arrange the charts. Charts that no longer fit are put away (kept in the
   * saved layout too) and come back as they were when the grid grows again;
   * brand-new ones open on the active chart's symbol and interval when those
   * are synced.
   */
  setLayout(layout: GridLayout): void {
    if (layout === this.layout || !isGridLayout(layout)) return;
    const count = gridChartCount(GRID_LAYOUT_SHAPES[layout]);
    // RR Metrics' single-chart view is an expansion of the active chart, not
    // a reset to cell zero. Park the other charts in their current relative
    // order so growing the grid brings every chart back with its own state.
    if (count === 1 && this.cells.length > 1) {
      const activeCell = this.cells[this.active];
      const otherLayouts = this.cells
        .filter((_, index) => index !== this.active)
        .map((cell) => cell.widget.captureLayout());
      const previouslyParked = [...this.parked.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, saved]) => saved);
      for (const cell of this.cells) {
        if (cell !== activeCell) this.destroyCell(cell);
      }
      this.cells = [activeCell];
      this.parked.clear();
      [...otherLayouts, ...previouslyParked].forEach((saved, index) => this.parked.set(index + 1, saved));
      this.active = 0;
      this.options.onActiveChange?.(0, activeCell.widget);
    }
    this.layout = layout;
    while (this.cells.length > count) {
      const index = this.cells.length - 1;
      const cell = this.cells.pop()!;
      this.parked.set(index, cell.widget.captureLayout());
      this.destroyCell(cell);
    }
    this.applyShape();
    for (let i = this.cells.length; i < count; i++) {
      const cell = this.createCell(i);
      this.cells.push(cell);
      this.unpark(i, cell);
      if (this.sync.drawings && !this.relaying) {
        const source = this.cells.find(c => c !== cell && c.widget.getSymbol() === cell.widget.getSymbol());
        if (source) this.quietly(() => cell.widget.getChart().setDrawings(copyOf(source.widget.getChart().getDrawings())));
      }
    }
    if (this.active >= count) {
      this.active = 0;
      this.options.onActiveChange?.(0, this.cells[0].widget);
    }
    this.markActive();
    this.renderBar();
    this.session?.changed();
  }

  getSync(): WidgetGridSync {
    return { ...this.sync };
  }

  /** Every chart's look, and the bar's (see `ChartWidget.setUI`). */
  setUI(theme: WidgetUIPreset | WidgetUITheme): void {
    const ui = resolveWidgetUI(theme);
    applyWidgetUI(this.root, ui);
    for (const cell of this.cells) cell.widget.setUI(ui);
    this.uiTheme = ui;
  }

  /** The grid's look, every token set. */
  getUI(): ResolvedWidgetUI {
    return resolveWidgetUI(this.uiTheme ?? this.options.widget?.ui);
  }

  /** Crosshair mode for host controls; prices are mirrored only for identical symbols. */
  setCrosshairSyncMode(mode: 'off' | 'time' | 'both'): void {
    const next = mode === 'both';
    if (next === this.crosshairPriceSync && this.sync.crosshair === (mode !== 'off')) return;
    if (next !== this.crosshairPriceSync) {
      this.crosshairPriceSync = next;
      for (const c of this.cells) c.widget.getChart().setCrosshairTime(null);
    }
    this.setSync({ crosshair: mode !== 'off' });
  }

  setSync(patch: Partial<WidgetGridSync>): void {
    const before = this.sync;
    this.sync = { ...this.sync, ...patch };
    if (before.crosshair && !this.sync.crosshair) for (const c of this.cells) c.widget.getChart().setCrosshairTime(null);
    for (const c of this.cells) c.widget.getChart().setCrosshairPriceTracking(this.sync.crosshair && this.crosshairPriceSync);
    // Switched on: line the others up with the active chart now.
    const source = this.cells[this.active];
    if (source && !this.relaying) {
      const symbol = source.widget.getSymbol();
      const timeframe = source.widget.getTimeframe();
      if (!before.symbol && this.sync.symbol) this.relay(source, (w) => void w.setSymbol(symbol));
      if (!before.interval && this.sync.interval) this.relay(source, (w) => void w.setTimeframe(timeframe));
      if (!before.drawings && this.sync.drawings) this.mergeDrawings();
    }
    this.renderBar();
    this.session?.changed();
  }

  /**
   * Style overrides on every chart, as your app's (`Chart.applyOverrides`):
   * a value sets a key, `null` takes it away. Charts added later get them too.
   */
  applyOverrides(patch: ChartStyleOverridesPatch): void {
    for (const c of this.cells) c.widget.getChart().applyOverrides(patch);
    const next: Record<string, unknown> = { ...this.styleOverrides };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined) delete next[key];
      else next[key] = value;
    }
    this.styleOverrides = next as ChartStyleOverrides;
  }

  /**
   * The widget switches of every chart (`ChartWidget.setFeatures`): names
   * not given stay as they are. Charts added later get them too.
   */
  setFeatures(patch: WidgetFeatures): void {
    const read = readWidgetFeatures(patch);
    for (const c of this.cells) c.widget.setFeatures(read);
    this.featureSwitches = { ...this.featureSwitches, ...read };
    if (this.options.symbolSyncInToolbar) this.syncSharedToolbar();
  }

  /** Every chart's theme. */
  setTheme(theme: ThemeName | Theme): void {
    for (const c of this.cells) c.widget.setTheme(theme);
    this.followTheme();
  }

  /** Named layouts of the grid. `null` with `layouts: false`. */
  getLayoutSession(): LayoutSession | null {
    return this.session;
  }

  /** The grid as a layout: arrangement, sync and every chart, those put away included. */
  captureLayout(): WidgetGridLayoutContent {
    const parked = [...this.parked.entries()].sort(([a], [b]) => a - b).map(([, content]) => content);
    return {
      v: 1,
      kind: 'grid',
      layout: this.layout,
      sync: { ...this.sync },
      active: this.active,
      cells: [...this.cells.map((c) => c.widget.captureLayout()), ...parked],
    };
  }

  /**
   * Show a layout from `captureLayout()`. Rejects when a chart could not take
   * its part (the others still finish). For a saved layout, open it through
   * `getLayoutSession()`, so an auto-save can't catch it half shown.
   */
  async restoreLayout(content: WidgetGridLayoutContent): Promise<void> {
    this.relayDepth++;
    let results: PromiseSettledResult<void>[];
    try {
      this.parked.clear();
      this.setLayout(content.layout);
      this.sync = { ...content.sync };
      for (const c of this.cells) { c.widget.getChart().setCrosshairTime(null); c.widget.getChart().setCrosshairPriceTracking(this.sync.crosshair && this.crosshairPriceSync); }
      this.renderBar();
      const count = this.cells.length;
      content.cells.slice(count).forEach((cell, i) => this.parked.set(count + i, cell));
      results = await Promise.allSettled(this.cells.map((c, i) => (content.cells[i] ? c.widget.restoreLayout(content.cells[i]) : Promise.resolve())));
    } finally {
      this.relayDepth--;
    }
    if (this.destroyed) return;
    this.applySharedDrawingControls();
    if (this.options.sharedSettingsStorageKey) this.quietly(() => {
      for (const { widget } of this.cells) this.applySharedSettings(widget);
    });
    this.setActive(Math.min(Math.max(0, content.active), this.cells.length - 1));
    this.renderTabs();
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  getLayoutContent(): string {
    return JSON.stringify(this.captureLayout());
  }

  /** Show a layout from `getLayoutContent()`; `false` when it is not one. */
  async applyLayoutContent(content: string): Promise<boolean> {
    const layout = readGridLayout(parseLayoutJson(content));
    if (!layout) return false;
    await this.restoreLayout(layout);
    return true;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    document.removeEventListener('keydown', this.onKeyDown);
    this.unregisterKeys();
    this.stopNarrow();
    if (this.drawingFrame) cancelAnimationFrame(this.drawingFrame);
    this.session?.destroy();
    this.layoutsUI?.destroy();
    this.layoutPicker?.destroy();
    for (const c of this.cells) this.destroyCell(c);
    this.cells = [];
    this.root.remove();
    removeWidgetStyles();
  }

  // --- Cells ---

  private shapeCount(): number {
    return gridChartCount(GRID_LAYOUT_SHAPES[this.layout]);
  }

  /** The arrangement's columns and rows, and each chart in its place (a large one over several). */
  private applyShape(): void {
    const shape = GRID_LAYOUT_SHAPES[this.layout];
    this.cellsEl.style.gridTemplateColumns = `repeat(${shape.cols}, minmax(0, 1fr))`;
    this.cellsEl.style.gridTemplateRows = `repeat(${shape.rows}, minmax(0, 1fr))`;
    const areas = gridAreas(shape);
    this.cells.forEach((c, i) => placeGridCell(c.el, areas[i]));
  }

  private createCell(index: number): Cell {
    const el = document.createElement('div');
    el.className = 'tcw-grid-cell';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', fill(this.t('grid.chart'), { n: index + 1 }));
    placeGridCell(el, gridAreas(GRID_LAYOUT_SHAPES[this.layout])[index]);
    this.cellsEl.appendChild(el);

    const shared = this.options.widget ?? {};
    const own = this.options.cells?.[index] ?? {};
    // A new chart joins the synced symbol and interval.
    const lead = this.cells[this.active]?.widget;
    const cell = {} as Cell;
    const widget = new ChartWidget(el, {
      ...shared,
      ...own,
      // A chart's own source wins over the shared one, of the other kind too.
      ...(own.adapter ? { feed: undefined } : {}),
      ...(own.feed ? { adapter: undefined } : {}),
      ...(lead && this.sync.symbol ? { symbol: lead.getSymbol() } : {}),
      ...(lead && this.sync.interval ? { timeframe: lead.getTimeframe() } : {}),
      // The maker serves a chart with no source of its own, nor a feed shared by all.
      ...(this.options.adapter && !own.adapter && !own.feed && !shared.feed ? { adapter: this.options.adapter(index) } : {}),
      // A look set on the grid since (setUI) for a chart it adds too.
      ...(this.uiTheme ? { ui: this.uiTheme } : {}),
      // The grid keeps the layouts, of all its charts at once.
      layouts: false,
      // Settings kept in this browser, a key for each chart: under one, the charts would overwrite each other.
      ...(own.persistSettings === undefined && shared.persistSettings
        ? { persistSettings: { key: `${settingsStoreKey(shared.persistSettings)}:${index}` } }
        : {}),
      // A rail of panels on every chart would narrow them all: off unless the grid's widget options turn it on.
      features: { dock: false, ...shared.features, ...own.features },
      ...(this.options.onChartMenuItems ? { chartMenuItems: (context: ChartMenuItemsContext) => cell.widget ? this.options.onChartMenuItems!(cell.widget, context) : [] } : {}),
      onSymbolChange: (symbol) => {
        own.onSymbolChange?.(symbol);
        shared.onSymbolChange?.(symbol);
        if (cell.widget) this.options.onChartSymbolChange?.(cell.widget, symbol);
        for (const c of this.cells) c.widget.getChart().setCrosshairTime(null);
        if (this.sync.symbol) this.relay(cell, (w) => void w.setSymbol(symbol));
        this.renderTabs();
        this.session?.changed();
      },
      onTimeframeChange: (tf) => {
        own.onTimeframeChange?.(tf);
        shared.onTimeframeChange?.(tf);
        if (this.sync.interval) this.relay(cell, (w) => void w.setTimeframe(tf));
        this.renderTabs();
        this.session?.changed();
      },
    });
    cell.el = el;
    cell.widget = widget;
    cell.widgetRoot = el.querySelector<HTMLElement>('.tcw-root');
    cell.toolbar = cell.widgetRoot?.querySelector<HTMLElement>('.tcw-toolbar') ?? null;
    if (cell.toolbar) cell.toolbar.dataset.tcwGridCell = String(index);
    cell.replayButton = cell.toolbar?.querySelector<HTMLElement>('[data-role="replay"]') ?? null;
    // Style overrides given to the grid since, for a chart it adds too.
    if (Object.keys(this.styleOverrides).length > 0) widget.getChart().applyOverrides(this.styleOverrides);
    // And the switches.
    if (Object.keys(this.featureSwitches).length > 0) widget.setFeatures(this.featureSwitches);
    if (this.options.sharedSettingsStorageKey) this.applySharedSettings(widget);
    this.wireCell(cell);
    if (this.options.sharedDrawingTools) {
      this.sharedDrawingControls ??= widget.getDrawingControls();
      widget.setDrawingControls(this.sharedDrawingControls);
      for (const [type, { options, style }] of this.sharedDrawingDefaults) widget.applyDrawingDefault(type, options, style);
      widget.onDrawingDefaultChange((type, options, style) => {
        this.sharedDrawingDefaults.set(type, { options, style });
        this.relay(cell, other => other.applyDrawingDefault(type, options, style));
      });
      widget.onDrawingControlsChange(controls => {
        if (this.destroyed || this.relaying) return;
        this.sharedDrawingControls = controls;
        this.relay(cell, other => other.setDrawingControls(controls));
        if (this.options.sharedDrawingToolsStorageKey) saveDrawingControls(browserStorage(), this.options.sharedDrawingToolsStorageKey, controls);
      });
    }
    el.addEventListener('pointerdown', () => this.setActive(this.cells.indexOf(cell)), true);
    el.addEventListener('pointerenter', () => { this.hovered = cell; });
    el.addEventListener('pointerleave', () => { if (this.hovered === cell) this.hovered = null; });
    this.options.onChartAdd?.(widget, index);
    return cell;
  }

  /** The chart's links to the others (its listeners go with it when the widget is destroyed). */
  private wireCell(cell: Cell): void {
    const chart = cell.widget.getChart();
    const others = () => this.cells.filter((c) => c !== cell);
    chart.setCrosshairPriceTracking(this.sync.crosshair && this.crosshairPriceSync);
    chart.on('crosshairMove', (e) => {
      const payload = e.payload as { time?: number; bar?: { time: number }; price?: number };
      const time = payload.time ?? payload.bar?.time;
      if (!this.sync.crosshair || time === undefined) return;
      for (const other of others()) {
        if (this.crosshairPriceSync && cell.widget.getSymbol() === other.widget.getSymbol() && Number.isFinite(payload.price)) {
          other.widget.getChart().setCrosshairTime(time, payload.price);
        } else other.widget.getChart().setCrosshairTime(time);
      }
    });
    chart.on('crosshairLeave', () => {
      if (!this.sync.crosshair) return;
      for (const other of others()) other.widget.getChart().setCrosshairTime(null);
    });
    chart.on('visibleRangeChange', (e) => {
      // Only the chart being scrolled leads, so new bars on the others don't pull it back.
      if (!this.sync.time || this.relaying || (this.hovered ?? this.cells[this.active]) !== cell) return;
      const { from, to } = e.payload as VisibleRangeChangePayload;
      const data = chart.getData();
      const fromTime = data[from]?.time;
      const toTime = data[to]?.time;
      if (fromTime === undefined || toTime === undefined) return;
      this.relay(cell, (w) => w.getChart().setVisibleRange(fromTime, toTime));
    });
    for (const event of ['drawingCreate', 'drawingUpdate', 'drawingRemove'] as const) {
      chart.on(event, () => {
        if (this.sync.drawings && !this.relaying) this.copyDrawingsSoon(cell);
      });
    }
    // A replay leads the others: they start at its time, follow its steps and end with it.
    chart.on('replayStep', (e) => {
      // A step that only carried this chart's replay over to new bars (its own
      // interval changed) moves no one: each chart carries its own over.
      if (!this.sync.replay || this.relaying || e.payload.cause === 'series') return;
      const { until } = e.payload;
      this.relay(cell, (w) => {
        const other = w.getChart();
        if (other.isReplayActive()) {
          other.replaySeekToTime(until);
          return;
        }
        const start = lastBarBefore(other.getData(), until);
        if (start >= 0) other.replayStart({ startIndex: start, paused: true });
      });
    });
    chart.on('replayState', (e) => {
      if (!this.sync.replay || this.relaying || e.payload.state !== 'stopped') return;
      this.relay(cell, (w) => {
        if (w.getChart().isReplayActive()) w.getChart().replayStop();
      });
    });
    chart.on('stateChange', () => this.session?.changed());
    cell.widget.onIndicatorLegendCollapseChange(() => this.session?.changed());
    // A chart's settings are in the grid's layout too.
    cell.widget.onSettingsPatch(changed => {
      this.session?.changed();
      const key = this.options.sharedSettingsStorageKey;
      if (!key || this.destroyed || this.relaying) return;
      const patch = readChartSettings(changed, PANE_SETTINGS);
      if (Object.keys(patch).length === 0) return;
      this.sharedSettings = { ...this.sharedSettings, ...patch };
      this.relay(cell, other => other.setSettings(patch));
      try {
        browserStorage()?.setItem(key, JSON.stringify(this.sharedSettings));
      } catch { /* The other charts still receive the setting. */ }
    });
    if (this.options.sharedSettingsStorageKey) cell.widget.onSettingsLookChange((theme, patch) => {
      if (this.destroyed || this.relaying) return;
      const look = { ...this.sharedLook(theme), ...patch };
      this.sharedLooks.set(theme, look);
      this.relay(cell, other => {
        if (other.getChart().getTheme()?.name === theme) other.getChart().applyOverrides(patch, { layer: 'user' });
      });
      try {
        browserStorage()?.setItem(this.sharedLookKey(theme), JSON.stringify(look));
      } catch { /* The other charts still receive the setting. */ }
    });
    chart.on('themeChange', () => {
      if (this.options.sharedSettingsStorageKey) this.applySharedLook(cell.widget);
      if (!this.relaying) this.followTheme(cell);
    });
  }

  private destroyCell(cell: Cell): void {
    if (this.hovered === cell) this.hovered = null;
    if (this.drawingSource === cell) this.drawingSource = null;
    // What it says on its way out (its replay ending) is not for the others.
    this.quietly(() => cell.widget.destroy());
    cell.el.remove();
  }

  /** Pass a change from `source` on to the other charts, without it coming back. */
  private relay(source: Cell, apply: (widget: ChartWidget) => void): void {
    if (this.relaying) return;
    this.quietly(() => {
      for (const c of this.cells) if (c !== source) apply(c.widget);
    });
  }

  /** A chart that was put away comes back at `index`, as it was (on the synced symbol and interval). */
  private unpark(index: number, cell: Cell): void {
    const content = this.parked.get(index);
    if (!content) return;
    this.parked.delete(index);
    const lead = this.cells[this.active]?.widget;
    const restored: WidgetLayoutContent = {
      ...content,
      ...(lead && this.sync.symbol ? { symbol: lead.getSymbol() } : {}),
      ...(lead && this.sync.interval ? { timeframe: lead.getTimeframe() } : {}),
    };
    this.relayDepth++;
    let restoredOk = false;
    cell.widget.restoreLayout(restored)
      .then(() => { restoredOk = true; })
      .catch(() => cell.widget.toast(this.t('layouts.openFailed'), 'error'))
      .finally(() => {
        this.relayDepth--;
        if (!this.destroyed) this.applySharedDrawingControls();
        if (!this.destroyed && this.options.sharedSettingsStorageKey) this.quietly(() => this.applySharedSettings(cell.widget));
        if (!this.destroyed && this.sync.drawings && this.cells.includes(cell)) {
          const source = this.cells.find(c => c !== cell && c.widget.getSymbol() === cell.widget.getSymbol());
          if (source) this.copyDrawings(source);
        }
        if (restoredOk && !this.destroyed && this.cells.includes(cell)) this.options.onChartUnpark?.(cell.widget, this.cells.indexOf(cell));
      });
  }

  /** Restore/grow must not replace the user's current shared preferences. */
  private applySharedDrawingControls(): void {
    const controls = this.sharedDrawingControls;
    if (this.options.sharedDrawingTools && controls) this.quietly(() => {
      for (const cell of this.cells) cell.widget.setDrawingControls(controls);
    });
  }

  private sharedLookKey(theme: string): string {
    return `${this.options.sharedSettingsStorageKey}:look:${theme}`;
  }

  private sharedLook(theme: string): ChartStyleOverridesPatch {
    let look = this.sharedLooks.get(theme);
    if (!look) {
      try {
        look = readChartStyleOverrides(JSON.parse(browserStorage()?.getItem(this.sharedLookKey(theme)) ?? 'null')).overrides;
      } catch { look = {}; }
      this.sharedLooks.set(theme, look);
    }
    return look;
  }

  private applySharedLook(widget: ChartWidget): void {
    const chart = widget.getChart();
    const theme = chart.getTheme()?.name;
    const look = theme ? this.sharedLook(theme) : {};
    if (Object.keys(look).length > 0) chart.applyOverrides(look, { layer: 'user' });
  }

  private applySharedSettings(widget: ChartWidget): void {
    if (Object.keys(this.sharedSettings).length > 0) widget.setSettings(this.sharedSettings);
    this.applySharedLook(widget);
  }

  /** Drawings move in bursts (a drag): copy them once a frame. */
  private copyDrawingsSoon(source: Cell): void {
    this.drawingSource = source;
    if (this.drawingFrame) return;
    this.drawingFrame = requestAnimationFrame(() => {
      this.drawingFrame = 0;
      const from = this.drawingSource;
      this.drawingSource = null;
      // A restore under way sets every chart's drawings itself.
      if (from && !this.destroyed && !this.relaying) this.copyDrawings(from);
    });
  }

  /** `source`'s drawings onto the charts showing its symbol (copies: charts change drawings in place). */
  private copyDrawings(source: Cell): void {
    const symbol = source.widget.getSymbol();
    const drawings = source.widget.getChart().getDrawings();
    this.quietly(() => {
      for (const c of this.cells) {
        if (c !== source && c.widget.getSymbol() === symbol) c.widget.getChart().setDrawings(copyOf(drawings));
      }
    });
  }

  /** Drawings sync switched on: each symbol's charts get all their drawings put together (none lost). */
  private mergeDrawings(): void {
    const bySymbol = new Map<string, Cell[]>();
    for (const c of this.cells) bySymbol.set(c.widget.getSymbol(), [...(bySymbol.get(c.widget.getSymbol()) ?? []), c]);
    this.quietly(() => {
      for (const cells of bySymbol.values()) {
        if (cells.length < 2) continue;
        const merged = new Map<string, DrawingState>();
        for (const c of cells) for (const d of c.widget.getChart().getDrawings()) if (!merged.has(d.id)) merged.set(d.id, d);
        const all = [...merged.values()];
        for (const c of cells) c.widget.getChart().setDrawings(copyOf(all));
      }
    });
  }

  /** Dark or light, as `source` (or the active chart) now is, for the bar and every chart. */
  private followTheme(source: Cell = this.cells[this.active]): void {
    const theme = source?.el.querySelector<HTMLElement>('.tcw-root')?.dataset.tcwTheme;
    if (!theme) return;
    this.root.dataset.tcwTheme = theme;
    this.quietly(() => {
      for (const c of this.cells) {
        if (c !== source && c.el.querySelector<HTMLElement>('.tcw-root')?.dataset.tcwTheme !== theme) c.widget.setTheme(theme as ThemeName);
      }
    });
  }

  private markActive(): void {
    this.cells.forEach((c, i) => {
      c.el.classList.toggle('tcw-grid-cell-active', i === this.active && this.cells.length > 1);
      // The one a narrow grid shows.
      c.el.classList.toggle('tcw-grid-cell-current', i === this.active);
    });
    this.syncSharedToolbar();
    this.renderTabs();
  }

  /** Keep only the active chart's native toolbar in the shared row. */
  private syncSharedToolbar(): void {
    if (this.sharedToolbarEl) {
      // Restore the previous active toolbar before moving the single shared
      // picker into the new active toolbar; otherwise the old Replay slot
      // disappears before its native button can be restored.
      const orderedCells = this.cells.map((cell, index) => ({ cell, index }))
        .sort((a, b) => Number(a.index === this.active) - Number(b.index === this.active));
      orderedCells.forEach(({ cell, index }) => {
        // A widget can rebuild its chrome when features change. Resolve the
        // live elements on every sync instead of trusting references captured
        // only once when the cell was first created.
        const widgetRoot = cell.el.querySelector<HTMLElement>('.tcw-root') ?? cell.widgetRoot;
        const toolbar = widgetRoot?.querySelector<HTMLElement>('.tcw-toolbar')
          ?? this.sharedToolbarEl?.querySelector<HTMLElement>(`.tcw-toolbar[data-tcw-grid-cell="${index}"]`)
          ?? cell.toolbar;
        if (!toolbar) return;
        cell.widgetRoot = widgetRoot;
        cell.toolbar = toolbar;
        if (this.options.symbolSyncInToolbar) this.installSymbolSync(toolbar);

        const liveReplayButton = toolbar.querySelector<HTMLElement>('[data-role="replay"]');
        if (liveReplayButton) cell.replayButton = liveReplayButton;
        const replayButton = cell.replayButton;

        if (index === this.active) {
          toolbar.hidden = false;
          if (this.options.layoutPickerInToolbar && this.layoutPicker) {
            if (liveReplayButton) {
              // The picker takes Replay's exact slot in the active chart's
              // toolbar (beside Objects), rather than adding a separate bar.
              liveReplayButton.replaceWith(this.layoutPicker.button);
              cell.replayButton = liveReplayButton;
            } else if (this.layoutPicker.button.parentElement !== toolbar) {
              // If the toolbar was rebuilt without its cached Replay node,
              // keep the picker in the same toolbar group, immediately before
              // Objects (or at the end when that control is disabled).
              const objectsButton = toolbar.querySelector<HTMLElement>('[data-role="objects"]');
              toolbar.insertBefore(this.layoutPicker.button, objectsButton);
            }
          }
          if (toolbar.parentElement !== this.sharedToolbarEl) this.sharedToolbarEl!.appendChild(toolbar);
        } else {
          // Restore this chart's own Replay button before parking its toolbar.
          if (this.options.layoutPickerInToolbar && this.layoutPicker?.button.parentElement === toolbar && replayButton) {
            this.layoutPicker.button.replaceWith(replayButton);
          }
          if (toolbar.parentElement === this.sharedToolbarEl && widgetRoot) widgetRoot.prepend(toolbar);
          toolbar.hidden = true;
        }
      });
    }
    if (this.sharedDrawingToolsEl) {
      this.cells.forEach((cell, index) => {
        cell.widget.moveDrawingToolsTo(index === this.active ? this.sharedDrawingToolsEl : null, index === this.active);
      });
    }
    if (this.selectionWorkspace) {
      // Hide old owners first, then expose just the active pane's actions.
      for (const [index, cell] of this.cells.entries()) if (index !== this.active) cell.widget.setSelectionToolbarWorkspace(this.selectionWorkspace, false);
      this.cells[this.active]?.widget.setSelectionToolbarWorkspace(this.selectionWorkspace, true);
    }
    if (this.sharedStatusBarEl) {
      this.cells.forEach((cell, index) => {
        cell.widget.moveStatusBarTo(index === this.active ? this.sharedStatusBarEl : null, index === this.active);
      });
    }
  }

  /** A tab per chart, its symbol and interval: the active one pressed. */
  private renderTabs(): void {
    const tabs = this.tabsEl;
    if (!tabs) return;
    const want = this.cells.map((c) => `${tickerOf(c.widget.getSymbol())} · ${c.widget.getTimeframe()}`);
    while (tabs.children.length > want.length) tabs.lastElementChild?.remove();
    while (tabs.children.length < want.length) {
      const index = tabs.children.length;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tcw-btn tcw-grid-tab';
      tab.addEventListener('click', () => this.setActive(index));
      tabs.appendChild(tab);
    }
    want.forEach((label, i) => {
      const tab = tabs.children[i] as HTMLButtonElement;
      if (tab.textContent !== label) tab.textContent = label;
      const on = i === this.active;
      tab.classList.toggle('tcw-active', on);
      tab.setAttribute('aria-pressed', String(on));
    });
  }

  // --- Bar ---

  private buildBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'tcw-grid-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', this.t('grid.bar'));

    this.tabsEl = document.createElement('div');
    this.tabsEl.className = 'tcw-grid-group tcw-grid-tabs';
    // Narrow, only a grid with tabs shows one chart at a time (one without could reach no other).
    this.root.classList.add('tcw-grid-has-tabs');
    this.tabsEl.setAttribute('role', 'group');
    this.tabsEl.setAttribute('aria-label', this.t('grid.charts'));

    const shapes = document.createElement('div');
    shapes.className = 'tcw-grid-group';
    shapes.setAttribute('role', 'group');
    shapes.setAttribute('aria-label', this.t('grid.layout'));
    if (!this.options.layoutPickerInToolbar) {
      this.layoutPicker = this.createLayoutPicker();
      if (this.layoutPicker) shapes.appendChild(this.layoutPicker.button);
    }
    // The arrangement before the charts' tabs: narrow, nine tabs would push it off the bar's end.
    bar.appendChild(shapes);
    bar.appendChild(this.tabsEl);

    const sync = document.createElement('div');
    sync.className = 'tcw-grid-group';
    sync.setAttribute('role', 'group');
    sync.setAttribute('aria-label', this.t('grid.sync'));
    const syncLabel = document.createElement('span');
    syncLabel.className = 'tcw-grid-label';
    syncLabel.innerHTML = `${createIcon('link', 13)}<span>${esc(this.t('grid.sync'))}</span>`;
    sync.appendChild(syncLabel);
    for (const key of SYNC_KEYS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tcw-btn tcw-grid-sync';
      btn.textContent = this.t(`grid.sync.${key}` as MessageKey);
      btn.title = this.t(`grid.sync.${key}.hint` as MessageKey);
      btn.addEventListener('click', () => this.setSync({ [key]: !this.sync[key] }));
      this.syncButtons.set(key, btn);
      sync.appendChild(btn);
    }

    const spacer = document.createElement('span');
    spacer.className = 'tcw-toolbar-spacer';
    bar.append(this.sep(), sync, spacer);

    if (this.options.layouts !== false) {
      this.layoutsButton = document.createElement('button');
      this.layoutsButton.type = 'button';
      this.layoutsButton.className = 'tcw-dropdown-trigger tcw-layouts-btn';
      this.layoutsButton.setAttribute('aria-haspopup', 'menu');
      this.layoutsButton.addEventListener('click', () => {
        if (this.layoutsButton) void this.layoutsUI?.openMenu(this.layoutsButton);
      });
      bar.appendChild(this.layoutsButton);
    }
    this.renderBar();
    return bar;
  }

  /** Make the arrangement picker once, whether it lives on the grid bar or in the shared toolbar. */
  private createLayoutPicker(): GridLayoutPicker | null {
    const choices = this.options.layoutChoices?.filter(isGridLayout) ?? GRID_LAYOUTS;
    if (choices.length === 0) return null;
    return new GridLayoutPicker({
      host: this.root,
      t: this.t,
      choices,
      current: () => this.layout,
      onPick: (layout) => this.setLayout(layout),
    });
  }

  private sep(): HTMLSpanElement {
    const s = document.createElement('span');
    s.className = 'tcw-toolbar-sep';
    return s;
  }

  private installSymbolSync(toolbar: HTMLElement): void {
    const selector = toolbar.querySelector<HTMLElement>('[data-role="symbol"]');
    if (!selector) return;
    const info = toolbar.querySelector<HTMLElement>('[data-role="symbolInfo"]');
    let button = toolbar.querySelector<HTMLButtonElement>('[data-role="symbolSync"]');
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'tcw-btn-icon';
      button.dataset.role = 'symbolSync';
      button.innerHTML = createIcon('link', 16);
      button.title = this.t('grid.sync.symbol.hint');
      button.setAttribute('aria-label', this.t('grid.sync.symbol.hint'));
      button.addEventListener('click', () => this.setSync({ symbol: !this.sync.symbol }));
      selector.after(button);
    }
    info?.remove();
    this.renderSymbolSync(button);
  }

  private renderSymbolSync(button: HTMLButtonElement): void {
    button.classList.toggle('tcw-active', this.sync.symbol);
    button.setAttribute('aria-pressed', String(this.sync.symbol));
  }

  private renderBar(): void {
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-role="symbolSync"]')) this.renderSymbolSync(button);
    this.layoutPicker?.render();
    for (const [key, btn] of this.syncButtons) {
      btn.classList.toggle('tcw-active', this.sync[key]);
      btn.setAttribute('aria-pressed', String(this.sync[key]));
    }
    this.renderLayoutsButton();
  }

  private renderLayoutsButton(): void {
    const btn = this.layoutsButton;
    if (!btn) return;
    const name = this.session?.current()?.name ?? this.t('layouts.unnamed');
    const dirty = this.session?.isDirty() ?? false;
    const label = `${this.t('toolbar.layouts')}: ${name}${dirty ? ` (${this.t('layouts.unsavedChanges')})` : ''}`;
    btn.innerHTML = `${createIcon('save', 14)}<span class="tcw-layouts-label">${esc(name)}</span>`
      + (dirty ? '<span class="tcw-layouts-dirty" aria-hidden="true"></span>' : '')
      + createIcon('chevronDown', 12);
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  // --- Layouts ---

  private setupLayouts(cfg: WidgetLayoutsOptions): void {
    const session = new LayoutSession(cfg.storage ?? localStorageLayouts('tcw:grid-layouts:'), {
      capture: () => {
        const lead = this.cells[this.active].widget;
        return { content: this.getLayoutContent(), symbol: lead.getSymbol(), timeframe: lead.getTimeframe() };
      },
      apply: async (layout: SavedLayout) => {
        if (!(await this.applyLayoutContent(layout.content))) throw new Error('Not a grid layout');
      },
    }, {
      autoSave: cfg.autoSave,
      debounceMs: cfg.debounceMs,
      kind: 'grid',
      onChange: () => this.renderLayoutsButton(),
      onError: () => this.toast(this.t('layouts.saveFailed'), 'error'),
    });
    this.session = session;
    this.layoutsUI = new WidgetLayoutsUI(session, {
      root: this.root,
      t: this.t,
      toast: (message, kind) => this.toast(message, kind),
      formatTime: (ms) => {
        const { date, time } = utcToWallTime(ms, null);
        return `${date} ${time}`;
      },
    });
    this.renderLayoutsButton();
    if (cfg.openLast) {
      void session.list().then(([last]) => (last && !this.destroyed ? this.layoutsUI?.open(last.id) : undefined), () => undefined);
    }
  }

  private toast(message: string, kind: 'info' | 'error' = 'info'): void {
    this.cells[this.active]?.widget.toast(message, kind);
  }
}

/** The last bar of `data` that opened before `time`; -1 for none. */
function lastBarBefore(data: readonly { time: number }[], time: number): number {
  let at = -1;
  for (let i = 0; i < data.length && data[i].time < time; i++) at = i;
  return at;
}
