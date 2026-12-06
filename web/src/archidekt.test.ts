import { describe, expect, it, vi } from 'vitest';

// config.ts reads `location`, which a node test run doesn't have.
vi.mock('./config', () => ({ config: { archidektBase: 'http://proxy.test/archidekt' } }));

const { customPoolCards, parseArchidektDeck } = await import('./archidekt');
const { cardRotations } = await import('./cards');

const custom = (card: Record<string, unknown>, wrapper: Record<string, unknown> = {}) => ({
  id: 1,
  categories: ['Commander'],
  quantity: 1,
  deletedAt: null,
  card: { id: 288229, hasBack: false, ...card },
  ...wrapper,
});

const EMRAKUL = {
  frontName: 'Emrakul, the Eternal Embrace',
  frontManaCost: '{9}{C}{C}{C}',
  frontText: 'Flying, trample',
  frontPower: '12',
  frontToughness: '12',
  frontLoyalty: null,
  frontTypes: 'Creature',
  frontSubTypes: 'Eldrazi',
  frontSuperTypes: 'Legendary',
  frontImageUrl: 'https://example.test/front.png',
};

describe('Archidekt custom cards', () => {
  it('imports a custom commander from the deck JSON alone', () => {
    const deck = parseArchidektDeck(
      { name: 'D', cards: [{ quantity: 1, categories: ['Lands'], card: { uid: 'sf-1', oracleCard: { name: 'Wastes' } } }], customCards: [custom(EMRAKUL)] },
      '1'
    );
    expect(deck.entries).toHaveLength(1);
    expect(deck.customs).toHaveLength(1);
    const [card] = customPoolCards(deck.customs, 'me');
    expect(card.commander).toBe(true);
    expect(card.ownerId).toBe('me');
    expect(card.sf!.id).toMatch(/^archidekt-custom:288229:[0-9a-z]+$/);
    expect(card.sf).toEqual({
      id: card.sf!.id,
      name: 'Emrakul, the Eternal Embrace',
      layout: 'custom',
      faces: [
        {
          name: 'Emrakul, the Eternal Embrace',
          img: 'https://example.test/front.png',
          mana: '{9}{C}{C}{C}',
          type: 'Legendary Creature — Eldrazi',
          oracle: 'Flying, trample',
          power: '12',
          toughness: '12',
          loyalty: undefined,
        },
      ],
    });
    expect(cardRotations(card)).toHaveLength(1);
  });

  it('makes one pool card per copy and skips excluded categories and deleted cards', () => {
    const deck = parseArchidektDeck(
      {
        categories: [{ name: 'Maybeboard', includedInDeck: false }],
        customCards: [
          custom(EMRAKUL, { quantity: 3, categories: ['Support'] }),
          custom({ ...EMRAKUL, id: 2 }, { categories: ['Maybeboard'] }),
          custom({ ...EMRAKUL, id: 3 }, { deletedAt: '2026-01-01T00:00:00Z' }),
        ],
      },
      '1'
    );
    const cards = customPoolCards(deck.customs, 'me');
    expect(cards).toHaveLength(3);
    expect(new Set(cards.map((c) => c.guid)).size).toBe(3);
    expect(cards.every((c) => !c.commander)).toBe(true);
  });

  it('lets crucible decide what a two-faced custom card is', () => {
    const back = {
      hasBack: true,
      backName: 'Back Half',
      backText: 'Draw a card.',
      backTypes: 'Sorcery',
      backImageUrl: 'https://example.test/back.png',
    };
    const flips = (rots: { y: number }[]) => rots.some((r) => Math.abs(r.y) === 180);

    // A creature that transforms: two sides, the back has its own image.
    const dfc = parseArchidektDeck(
      { customCards: [custom({ ...EMRAKUL, frontText: 'Transform this.', ...back, backTypes: 'Creature' })] },
      '1'
    );
    const [dfcCard] = customPoolCards(dfc.customs, 'me');
    expect(dfcCard.sf!.name).toBe('Emrakul, the Eternal Embrace // Back Half');
    expect(dfcCard.sf!.faces.map((f) => f.img)).toEqual(['https://example.test/front.png', 'https://example.test/back.png']);
    expect(flips(cardRotations(dfcCard))).toBe(true);

    // Two sorceries with mana costs: a split card — turned, never flipped —
    // and with no back image the halves share the front's.
    const split = parseArchidektDeck(
      {
        customCards: [
          custom({
            id: 9,
            frontName: 'Wear',
            frontManaCost: '{1}{R}',
            frontText: 'Destroy target artifact.',
            frontTypes: 'Sorcery',
            frontImageUrl: 'https://example.test/split.png',
            ...back,
            backName: 'Tear',
            backManaCost: '{W}',
            backImageUrl: null,
          }),
        ],
      },
      '1'
    );
    const [splitCard] = customPoolCards(split.customs, 'me');
    expect(splitCard.sf!.faces.map((f) => f.img)).toEqual(['https://example.test/split.png', 'https://example.test/split.png']);
    expect(flips(cardRotations(splitCard))).toBe(false);
  });
});
