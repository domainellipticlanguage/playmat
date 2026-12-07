import { describe, expect, it, vi } from 'vitest';
import type { PoolCard, PoolFace } from '@playmat/shared';

vi.mock('./config', () => ({ config: {} }));

const { cardFaceCropVars, cropAspect, parseArtCrop, withArtCrop } = await import('./art');
const { backFaceProps, cardArtCrop, cardArtUrl, playmatImageUrl } = await import('./cards');

const IMG = 'https://storage.example.test/uploads/card.png';
let n = 0;
const custom = (face: Partial<PoolFace>, back?: Partial<PoolFace>): PoolCard => ({
  guid: `g${++n}`,
  ownerId: 'me',
  commander: true,
  sf: {
    id: `archidekt-custom:${n}`,
    name: 'Custom',
    layout: 'custom',
    faces: [{ name: 'Custom', img: IMG, ...face }, ...(back ? [{ name: 'Back', img: IMG, ...back }] : [])],
  },
});
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.01);

describe('art crop of a whole-card picture', () => {
  it('is the standard art window for an ordinary creature', () => {
    const c = cardArtCrop(custom({ mana: '{2}{G}', type: 'Creature — Bear', oracle: 'Trample', power: '2', toughness: '2' }));
    near(c.x, 0.0766);
    near(c.y, 0.113);
    near(c.w, 0.8478);
    near(c.h, 0.4428);
  });

  it('is the clear window, not the whole card, for a full-bleed colorless card', () => {
    const c = cardArtCrop(
      custom({ mana: '{9}{C}{C}{C}', type: 'Legendary Creature — Eldrazi', oracle: 'Flying, trample', power: '12', toughness: '12' })
    );
    near(c.y, 0.113);
    near(c.h, 0.4428);
  });

  it('stops a planeswalker at its type bar', () => {
    const c = cardArtCrop(
      custom({ mana: '{2}{U}{U}', type: 'Legendary Planeswalker — Jace', oracle: '+1: Draw a card.\n−2: Scry 2.', loyalty: '4' })
    );
    near(c.y, 0.099);
    expect(c.y + c.h).toBeLessThanOrEqual(0.5626);
    expect(c.h).toBeGreaterThan(0.4);
  });

  it('finds a saga\'s art on the right half', () => {
    const c = cardArtCrop(
      custom({ mana: '{1}{W}', type: 'Enchantment — Saga', oracle: 'I — Draw a card.\nII — Gain 2 life.\nIII — Scry 1.' })
    );
    expect(c.x).toBeGreaterThan(0.45);
    expect(c.x + c.w).toBeLessThan(0.95);
    expect(c.h).toBeGreaterThan(c.w);
  });

  it('handles a transforming front face (different canvas, same window)', () => {
    const c = cardArtCrop(
      custom(
        { mana: '{1}{R}', type: 'Creature — Human Werewolf', oracle: 'Transform this.', power: '2', toughness: '2' },
        { type: 'Creature — Werewolf', oracle: 'Transform this.', power: '4', toughness: '4' }
      )
    );
    near(c.w, 0.8473);
    near(c.h, 0.4428);
  });
});

describe('art URLs', () => {
  it('swaps a Scryfall image for its art crop, untagged', () => {
    const card = custom({ img: 'https://cards.scryfall.io/normal/front/a/b/abc.jpg' });
    expect(cardArtUrl(card)).toBe('https://cards.scryfall.io/art_crop/front/a/b/abc.jpg');
  });

  it('tags any other image with its crop, and the tag round-trips', () => {
    const url = cardArtUrl(custom({ type: 'Creature — Bear', power: '2', toughness: '2' }))!;
    const { url: bare, crop } = parseArtCrop(url);
    expect(bare).toBe(IMG);
    near(crop!.h, 0.4428);
    expect(parseArtCrop(withArtCrop(url, crop!))).toEqual({ url: bare, crop });
    expect(parseArtCrop('/playmats/teal.jpg')).toEqual({ url: '/playmats/teal.jpg', crop: null });
    near(cropAspect(crop!), 1.367);
  });

  it('uses the tagged art for a commander playmat', () => {
    const cmdr = custom({ type: 'Creature — Bear', power: '2', toughness: '2' });
    const ps = { playerId: 'me', playmat: 'commander' } as never;
    expect(parseArtCrop(playmatImageUrl(ps, 0, { [cmdr.guid]: cmdr })).crop).not.toBeNull();
  });
});

describe('a cropped sleeve on a card back', () => {
  const back = (url: string) => ({ frontFaceImageUrl: url, name: 'Face-down card', scryfallJson: '', scryfallText: '', crucibleText: '' });

  it('leaves ordinary backs alone', () => {
    expect(backFaceProps(back('https://backs.example/back.jpg'), 'x', { width: 1 })).toEqual({ className: 'x', style: { width: 1 } });
  });

  it('strips the tag and windows the face onto the art', () => {
    const crop = { x: 0.0766, y: 0.113, w: 0.8478, h: 0.4428 };
    const props = backFaceProps(back(withArtCrop(IMG, crop)), 'x', { width: 1 });
    expect(props.card!.frontFaceImageUrl).toBe(IMG);
    expect(props.className).toBe('x art-cropped');
    // A card-shaped window as tall as the art, centered on it.
    expect(cardFaceCropVars(crop)).toEqual({
      '--crop-scale': '2.2584',
      '--crop-left': '27.91%',
      '--crop-top': '11.3%',
      '--crop-right': '27.81%',
      '--crop-bottom': '44.42%',
    });
    expect(props.style).toMatchObject({ width: 1, '--crop-scale': '2.2584' });
  });
});
