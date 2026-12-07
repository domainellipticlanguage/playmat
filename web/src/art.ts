/**
 * Art crops for images that have no art-crop URL of their own.
 *
 * Scryfall serves a card's art as a separate image; an Archidekt custom card
 * is one picture of the whole card, on a host that allows no cross-origin
 * pixel reads — so it can't be cut into a new image. Instead the crop rides
 * on the URL as a fragment (never sent to the server, and the string still
 * flows through everything that passes mat/sleeve URLs around), and whoever
 * draws the image applies it in CSS.
 */
import type { CSSProperties } from 'react';

/** A region of an image, as fractions of its width/height. */
export interface ArtCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

const TAG = '#artcrop=';
/** Every card image is card-shaped. */
const CARD_ASPECT = 5 / 7;

export function withArtCrop(url: string, crop: ArtCrop): string {
  const n = (v: number) => +v.toFixed(4);
  return `${url.split('#')[0]}${TAG}${n(crop.x)},${n(crop.y)},${n(crop.w)},${n(crop.h)}`;
}

export function parseArtCrop(url: string | undefined): { url: string; crop: ArtCrop | null } {
  const at = url?.indexOf(TAG) ?? -1;
  if (!url || at < 0) return { url: url ?? '', crop: null };
  const [x, y, w, h] = url.slice(at + TAG.length).split(',').map(Number);
  const ok = [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 && w < 1 && h < 1;
  return { url: url.slice(0, at), crop: ok ? { x, y, w, h } : null };
}

/** The crop's own shape (width / height) on a card-shaped image. */
export const cropAspect = (c: ArtCrop): number => (c.w / c.h) * CARD_ASPECT;

/**
 * Background styles that make an element show exactly the crop — for an
 * element that already has the crop's shape (cropAspect).
 */
export function cropBackground(url: string, c: ArtCrop): CSSProperties {
  return {
    backgroundImage: `url(${url})`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${100 / c.w}% ${100 / c.h}%`,
    backgroundPosition: `${(c.x / (1 - c.w)) * 100}% ${(c.y / (1 - c.h)) * 100}%`,
  };
}

/**
 * CSS variables for a card face (an <img> of the whole card, see
 * `.art-cropped` in styles.css) so the crop covers the face: the card-shaped
 * window of the image centered on the crop, as tall or wide as the crop
 * allows, blown up to fill the card.
 */
export function cardFaceCropVars(c: ArtCrop): CSSProperties {
  const size = Math.min(c.w, c.h);
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1 - size);
  const left = clamp(c.x + c.w / 2 - size / 2);
  const top = clamp(c.y + c.h / 2 - size / 2);
  const pct = (v: number) => `${+(v * 100).toFixed(3)}%`;
  return {
    '--crop-scale': String(+(1 / size).toFixed(4)),
    '--crop-left': pct(left),
    '--crop-top': pct(top),
    '--crop-right': pct(1 - left - size),
    '--crop-bottom': pct(1 - top - size),
  } as CSSProperties;
}
