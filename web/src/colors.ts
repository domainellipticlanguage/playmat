/**
 * Player identity colors. Deliberately NOT the five mana colors — purple,
 * yellow, orange, teal, pink, slate — so nobody reads a player's color as
 * W/U/B/R/G. The name doubles as the stock playmat pattern filename under
 * web/public/playmats/ (keep in sync with scripts/gen-art.mjs).
 */

export interface PlayerColor {
  name: string;
  hex: string;
}

export const PLAYER_PALETTE: PlayerColor[] = [
  { name: 'purple', hex: '#9a6fd8' },
  { name: 'yellow', hex: '#d7bd45' },
  { name: 'orange', hex: '#e0813c' },
  { name: 'teal', hex: '#3ab5a5' },
  { name: 'pink', hex: '#d670a4' },
  { name: 'slate', hex: '#93a3b8' },
];

/** A seat's default color when the player hasn't picked one. */
export function seatDefaultColor(seat: number): PlayerColor {
  return PLAYER_PALETTE[Math.abs(seat) % PLAYER_PALETTE.length];
}

/** Resolve a palette name (from PlayerState.color) with the seat fallback. */
export function paletteColor(name: string | undefined, seat: number): PlayerColor {
  return PLAYER_PALETTE.find((c) => c.name === name) ?? seatDefaultColor(seat);
}

/** Dark ink on light dice, light ink on dark ones. */
export function inkFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? '#17130a' : '#ffffff';
}
