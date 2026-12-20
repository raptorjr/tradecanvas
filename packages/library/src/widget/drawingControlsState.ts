import { sanitizeDrawingStyle, type DrawingStyle, type DrawingToolType } from '@tradecanvas/commons';
import { DRAWING_TOOL_GROUPS } from './widgetConfig.js';

/** User interaction preferences, never drawing geometry or a trading action. */
export interface DrawingControlsState {
  tool: DrawingToolType | null;
  magnet: 'off' | 'weak' | 'strong';
  magnetStrength: 'weak' | 'strong';
  stay: boolean;
  /** Most recently selected tool in each toolbar group, even after completion. */
  recentTools: DrawingToolType[];
  /** Explicit palette choices for new drawings. */
  style?: Partial<DrawingStyle>;
}

export function drawingPaletteStyle(raw: unknown): Partial<DrawingStyle> {
  const { text: _text, ...style } = sanitizeDrawingStyle(raw);
  return style;
}

export function readDrawingControls(storage: Storage | null, key: string): DrawingControlsState | null {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const tool = DRAWING_TOOL_GROUPS.some(group => group.tools.some(t => t.value === raw.tool)) ? raw.tool as DrawingToolType : null;
    const magnet = raw.magnet === 'strong' || raw.magnet === 'weak' ? raw.magnet : 'off';
    const magnetStrength = magnet === 'strong' || magnet === 'off' && raw.magnetStrength === 'strong' ? 'strong' : 'weak';
    const recentTools = DRAWING_TOOL_GROUPS.map(group => group.tools.find(t => Array.isArray(raw.recentTools) && raw.recentTools.includes(t.value))?.value ?? group.tools[0].value);
    return { tool, magnet, magnetStrength, stay: raw.stay === true, recentTools, style: drawingPaletteStyle(raw.style) };
  } catch { return null; }
}
export function saveDrawingControls(storage: Storage | null, key: string, state: DrawingControlsState): void {
  try { storage?.setItem(key, JSON.stringify(state)); } catch { /* Storage may be disabled. */ }
}
