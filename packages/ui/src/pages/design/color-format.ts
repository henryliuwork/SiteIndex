const HEX_COLOR_PATTERN = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;
const RGB_COMMA_PATTERN = /^rgba?\(\s*([^\s,/)]+)\s*,\s*([^\s,/)]+)\s*,\s*([^\s,/)]+)(?:\s*,\s*([^\s,/)]+))?\s*\)$/i;
const RGB_SPACE_PATTERN = /^rgba?\(\s*([^\s,/)]+)\s+([^\s,/)]+)\s+([^\s,/)]+)(?:\s*\/\s*([^\s,/)]+))?\s*\)$/i;
const DECIMAL_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function parseChannel(token: string): number | null {
  if (!DECIMAL_NUMBER_PATTERN.test(token)) return null;
  const parsed = Number(token);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 255) return null;
  const rounded = Math.round(parsed);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseAlpha(token: string | undefined): number | null {
  if (token === undefined) return 1;
  if (token.endsWith("%")) {
    const rawPercent = token.slice(0, -1);
    if (!DECIMAL_NUMBER_PATTERN.test(rawPercent)) return null;
    const percent = Number(rawPercent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
    return percent / 100;
  }
  if (!DECIMAL_NUMBER_PATTERN.test(token)) return null;
  const alpha = Number(token);
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) return null;
  return alpha;
}

function formatRgbChannels(channels: [number, number, number]): { hex: string; rgb: string } {
  const hex = `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  return { hex, rgb: `rgb(${channels.join(", ")})` };
}

export function parseDesignColor(value: string | null | undefined): { hex: string; rgb: string } | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const hexMatch = HEX_COLOR_PATTERN.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1]!;
    const expanded = raw.length === 3 || raw.length === 4
      ? [...raw].map((digit) => digit + digit).join("")
      : raw;
    if (expanded.length === 8) {
      const alpha = Number.parseInt(expanded.slice(6, 8), 16);
      if (alpha === 0) return null;
    }
    const channels: [number, number, number] = [
      Number.parseInt(expanded.slice(0, 2), 16),
      Number.parseInt(expanded.slice(2, 4), 16),
      Number.parseInt(expanded.slice(4, 6), 16),
    ];
    return formatRgbChannels(channels);
  }

  const rgbMatch = RGB_COMMA_PATTERN.exec(trimmed) ?? RGB_SPACE_PATTERN.exec(trimmed);
  if (!rgbMatch) return null;

  const r = parseChannel(rgbMatch[1]!);
  const g = parseChannel(rgbMatch[2]!);
  const b = parseChannel(rgbMatch[3]!);
  const alpha = parseAlpha(rgbMatch[4]);
  if (r === null || g === null || b === null || alpha === null || alpha === 0) return null;

  return formatRgbChannels([r, g, b]);
}
