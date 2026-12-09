import type { DrawingToolType } from '@tradecanvas/commons';
import { DRAWING_TOOL_GROUPS } from './widgetConfig.js';

/** User interaction preferences, never drawing geometry or a trading action. */
export interface DrawingControlsState {
  tool: DrawingToolType | null;
  magnet: 'off' | 'weak' | 'strong';
  magnetStrength: 'weak' | 'strong';
  stay: boolean;
}
export function readDrawingControls(storage: Storage | null, key: string): DrawingControlsState | null {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const tool = DRAWING_TOOL_GROUPS.some(group => group.tools.some(t => t.value === raw.tool)) ? raw.tool as DrawingToolType : null;
    const magnet = raw.magnet === 'strong' || raw.magnet === 'weak' ? raw.magnet : 'off';
    const magnetStrength = magnet === 'strong' || magnet === 'off' && raw.magnetStrength === 'strong' ? 'strong' : 'weak';
    return { tool, magnet, magnetStrength, stay: raw.stay === true };
  } catch { return null; }
}
export function saveDrawingControls(storage: Storage | null, key: string, state: DrawingControlsState): void {
  try { storage?.setItem(key, JSON.stringify(state)); } catch { /* Storage may be disabled. */ }
}
