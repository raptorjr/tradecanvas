// Host-controlled presentation for editable wall clocks. HTML native date/time
// controls use browser/OS formatting regardless of app settings. Keep the
// canonical ISO wall date and 24h clock for timezone conversion and calendars.
export interface WallTimeInputPreferences {
  dateFormat: 'auto' | 'dmy-dot' | 'dmy-slash' | 'mdy-slash' | 'ymd-dash';
  timeFormat: '12h' | '24h';
}
type Kind = 'date' | 'time';
type Format = WallTimeInputPreferences['dateFormat'] | WallTimeInputPreferences['timeFormat'];
const pad = (n: number) => String(n).padStart(2, '0');
function validDate(y: number, m: number, d: number): boolean {
  if (y < 100 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}
export function formatWallTimeInput(value: string, format: Format): string {
  if (!value || format === 'auto' || format === 'ymd-dash' || format === '24h') return value;
  if (format === '12h') {
    const [h, m] = value.split(':').map(Number);
    if (!Number.isInteger(h) || !Number.isInteger(m)) return value;
    return pad(h % 12 || 12) + ':' + pad(m) + (h < 12 ? ' AM' : ' PM');
  }
  const [y, m, d] = value.split('-');
  return format === 'dmy-dot' ? [d, m, y].join('.') : format === 'dmy-slash' ? [d, m, y].join('/') : [m, d, y].join('/');
}
export function parseWallTimeInput(value: string, kind: Kind, format?: Format): string | null {
  const s = value.trim();
  if (kind === 'time') {
    if (!s) return '';
    const m = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(s);
    if (!m) return null;
    let h = Number(m[1]); const minute = Number(m[2]), period = m[3]?.toUpperCase();
    if (minute > 59 || (format === '12h' && !period) || (format === '24h' && period)) return null;
    if (period) {
      if (h < 1 || h > 12) return null;
      h = h % 12 + (period === 'PM' ? 12 : 0);
    } else if (h > 23) return null;
    return pad(h) + ':' + pad(minute);
  }
  let y: number, m: number, d: number;
  if (!format || format === 'auto' || format === 'ymd-dash') {
    const p = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (!p) return null;
    [y, m, d] = p.slice(1).map(Number);
  } else {
    const p = (format === 'dmy-dot' ? /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/ : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/).exec(s);
    if (!p) return null;
    const [a, b, year] = p.slice(1).map(Number); y = year;
    [m, d] = format === 'mdy-slash' ? [a, b] : [b, a];
  }
  return validDate(y, m, d) ? String(y).padStart(4, '0') + '-' + pad(m) + '-' + pad(d) : null;
}
export function createWallTimeInput(kind: Kind, value: string, prefs?: WallTimeInputPreferences): HTMLInputElement {
  const input = document.createElement('input');
  const format = kind === 'date' ? prefs?.dateFormat : prefs?.timeFormat;
  input.dataset.wallKind = kind;
  if (format && format !== 'auto') {
    input.type = 'text'; input.dataset.wallFormat = format;
    input.autocomplete = 'off'; input.spellcheck = false;
    input.placeholder = ({ 'dmy-dot': 'DD.MM.YYYY', 'dmy-slash': 'DD/MM/YYYY', 'mdy-slash': 'MM/DD/YYYY', 'ymd-dash': 'YYYY-MM-DD', '12h': 'hh:mm AM/PM', '24h': 'HH:mm' } as const)[format];
  } else input.type = kind;
  writeWallTimeInput(input, value);
  input.addEventListener('change', () => {
    const canonical = readWallTimeInput(input);
    if (canonical === null) input.setAttribute('aria-invalid', 'true');
    else { input.removeAttribute('aria-invalid'); writeWallTimeInput(input, canonical); }
  });
  return input;
}
export function readWallTimeInput(input: HTMLInputElement): string | null {
  return parseWallTimeInput(input.value, input.dataset.wallKind as Kind, input.dataset.wallFormat as Format | undefined);
}
export function writeWallTimeInput(input: HTMLInputElement, value: string): void {
  const format = input.dataset.wallFormat as Format | undefined;
  input.value = format ? formatWallTimeInput(value, format) : value;
}
