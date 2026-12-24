/** What you can put on the table in realism mode. Looks live in models.ts. */

export type Shape = 'bottle' | 'nip' | 'gin' | 'spritzer' | 'soda' | 'shot' | 'can' | 'pint' | 'stein' | 'tumbler' | 'wine' | 'solo' | 'sausage' | 'medallion' | 'marshmallow' | 'pretzel' | 'cheeto' | 'chip' | 'pizza' | 'napkin' | 'd6' | 'd10' | 'd20' | 'coin'
  | 'bong' | 'joint' | 'bowl' | 'lighter' | 'knife' | 'pong' | 'billiard' | 'grinder' | 'ashtray' | 'bud' | 'ground' | 'cat' | 'fish' | 'worm' | 'jelloshot' | 'jello' | 'papercup' | 'ice' | 'tortilla' | 'queso' | 'dollop';

export interface Liquid {
  /** How strongly a film of it absorbs red, green and blue. */
  absorb: [number, number, number];
  /** Color of a glassful. */
  body: string;
  /** Head color, or null for something that doesn't foam. */
  foam: string | null;
  /** Carbonated: bubbles in the glass, and where it's spilled. */
  fizz?: boolean;
}

// Same appearance, distinct ingredients for beer recipes.
const lager: Liquid = { absorb: [0.1, 0.42, 1.5], body: '#e8a21c', foam: '#fff6df', fizz: true };
export const LIQUIDS = {
  lager, pils: lager, keg: lager,
  ipa: { absorb: [0.12, 0.62, 1.9], body: '#d97a14', foam: '#fff0d2', fizz: true },
  red: { absorb: [0.35, 1.5, 2.4], body: '#8e2f10', foam: '#f3dcbc', fizz: true },
  stout: { absorb: [1.7, 2.3, 2.8], body: '#1c0d06', foam: '#d9b98c', fizz: true },
  wine: { absorb: [0.55, 2.6, 1.9], body: '#5c0a1e', foam: null },
  rum: { absorb: [0.5, 1.35, 2.6], body: '#6a2400', foam: null },
  cinnamon: { absorb: [0.18, 1.12, 2.65], body: '#cb5b0c', foam: null },
  everclear: { absorb: [0.06, 0.04, 0.03], body: '#d5e2e8', foam: null },
  gin: { absorb: [0.07, 0.04, 0.03], body: '#cfe0e8', foam: null },
  moxe: { absorb: [0.85, 1.62, 2.35], body: '#391608', foam: null, fizz: true },
  cola: { absorb: [1.1, 1.9, 2.6], body: '#2a0f06', foam: null, fizz: true },
  ginger: { absorb: [0.06, 0.2, 0.53], body: '#efca75', foam: '#fff5cf', fizz: true },
  orange: { absorb: [0.04, 0.62, 2.4], body: '#f07a12', foam: null, fizz: true },
  lime: { absorb: [0.1, 0.05, 0.3], body: '#d8ecc0', foam: null, fizz: true },
  energy: { absorb: [0.5, 0.08, 1.2], body: '#a6d62a', foam: null, fizz: true },
  water: { absorb: [0.14, 0.05, 0.03], body: '#b4d3e2', foam: null },
  clubsoda: { absorb: [0.1, 0.05, 0.03], body: '#c3d9e2', foam: null, fizz: true },
  /** Clean. It doesn't stay that way (see DIRTY). */
  bongwater: { absorb: [0.16, 0.07, 0.04], body: '#a6cbe0', foam: null },
} satisfies Record<string, Liquid>;

/** Bong water after enough hits. */
export const DIRTY: Liquid = { absorb: [0.7, 0.95, 1.6], body: '#4a3c1e', foam: null };
/** And on the way there. */
export const STALE = '#b0a860';

export interface PropKind {
  /** As it reads in a menu. */
  label: string;
  /** As it reads mid-sentence: "knocked a pint of stout off the table". */
  noun: string;
  shape: Shape;
  liquid?: keyof typeof LIQUIDS;
  /** Printed on the bottle or can. */
  brand?: [string, string];
  /** The label's background and lettering. */
  paint?: [string, string];
  glass?: string;
  /** No alcohol: gets its own menu. */
  soft?: boolean;
  /** Strong enough to burn: how blue the flame is, 0 to 1. */
  spirit?: number;
  /** How far gone a cat is after one go at a puddle of it, 0 to 1; the other
   * way, below 0. */
  proof?: number;
  group: 'drink' | 'food' | 'smoke' | 'dice' | 'tool' | 'gear' | 'pet' | 'scrap';
  /** Its menu's way of using it: smoke, or a lighter's flame. */
  puff?: string;
  /** Hits before it's done (or, for a bong, as dirty as it gets). */
  hits?: number;
  /** A bong: hits before what's packed in it is done. */
  pack?: number;
  /** Set alight, how many seconds it takes to burn away. */
  burns?: number;
}

export const PROPS: Record<string, PropKind> = {
  lager: { label: '🍺 Bottle of lager', noun: 'a bottle of lager', shape: 'bottle', liquid: 'lager', brand: ['Llanowar', 'HELLES'], glass: '#6b3410', group: 'drink', proof: 0.25 },
  ipa: { label: '🍺 Bottle of IPA', noun: 'a bottle of IPA', shape: 'bottle', liquid: 'ipa', brand: ['Bitterblossom', 'IPA'], paint: ['#110a1e', '#eddaff'], glass: '#1f5c2c', group: 'drink', proof: 0.3 },
  can: { label: '🥫 Can of red ale', noun: 'a can of red ale', shape: 'can', liquid: 'red', brand: ['Red Ale-mental Blast', 'RED ALE'], paint: ['#841722', '#fff2c8'], group: 'drink', proof: 0.25 },
  pils: { label: '🍺 Pint of pilsner', noun: 'a pint of pilsner', shape: 'pint', liquid: 'pils', group: 'drink', proof: 0.25 },
  stout: { label: '🍺 Pint of stout', noun: 'a pint of stout', shape: 'pint', liquid: 'stout', group: 'drink', proof: 0.25 },
  honors: { label: '🏆 Maine Phase Honors Stein', noun: 'a Maine Phase Honors Stein', shape: 'stein', liquid: 'stout', group: 'drink', proof: 0.25 },
  stein: { label: '🍻 Stein', noun: 'an entire stein', shape: 'stein', liquid: 'ipa', group: 'drink', proof: 0.3 },
  rum: { label: '🥃 Tumbler of rum', noun: 'a tumbler of rum', shape: 'tumbler', liquid: 'rum', group: 'drink', proof: 0.5, burns: 30, spirit: 0.6 },
  gin: { label: '🍸 Bottle of gin', noun: 'a bottle of gin', shape: 'gin', liquid: 'gin', brand: ['Juniper Order', 'GIN'], glass: '#a9d3dc', group: 'drink', proof: 0.5, spirit: 0.75 },
  fireball: { label: '🔥 Fireball Nips', noun: 'a Fireball nip', shape: 'nip', liquid: 'cinnamon', group: 'drink', proof: 0.45 },
  everclear: { label: '🔥 Shot of Everclear', noun: 'a shot of Everclear', shape: 'shot', liquid: 'everclear', group: 'drink', proof: 0.9, burns: 22, spirit: 1 },
  wineBottle: { label: '🍾 Bottle of red wine', noun: 'a bottle of red wine', shape: 'bottle', liquid: 'wine', brand: ['Sengir', 'RESERVE'], paint: ['#f3e6c8', '#711537'], glass: '#283321', group: 'drink', proof: 0.35 },
  wine: { label: '🍷 Glass of red wine', noun: 'a glass of red wine', shape: 'wine', liquid: 'wine', group: 'drink', proof: 0.35 },
  solo: { label: '🥤 Red Solo cup', noun: 'a red Solo cup', shape: 'solo', liquid: 'keg', group: 'drink', proof: 0.2 },
  cola: { label: '🥤 Can of cola', noun: 'a can of cola', shape: 'can', liquid: 'cola', brand: ['Coca-Bolas', 'COLA'], paint: ['#b3121d', '#ffffff'], group: 'drink', soft: true },
  moxe: { label: '🥤 Can of bitter soda', noun: 'a can of bitter soda', shape: 'can', liquid: 'moxe', brand: ['Mox-E', 'Best enjoyed during your Maine phase.'], paint: ['#f44712', '#101d62'], group: 'drink', soft: true },
  orange: { label: '🍊 Bottle of orange soda', noun: 'an orange soda', shape: 'soda', liquid: 'orange', brand: ['Niv-Fizzet', 'ORANGE'], paint: ['#ee7410', '#fff6d8'], group: 'drink', soft: true },
  lime: { label: '🍋 Can of lemon-lime soda', noun: 'a can of lemon-lime soda', shape: 'can', liquid: 'lime', brand: ['Lime Walk', 'LEMON-LIME'], paint: ['#1f8a3c', '#f4f06a'], group: 'drink', soft: true },
  energy: { label: '⚡ Can of energy drink', noun: 'an energy drink', shape: 'can', liquid: 'energy', brand: ['Amped Raptor', 'ENERGY'], paint: ['#131015', '#a8e02e'], group: 'drink', soft: true, proof: -0.8 },
  rootbeer: { label: '🍾 Bottle of ginger ale', noun: 'a bottle of ginger ale', shape: 'bottle', liquid: 'ginger', brand: ['Syr Ginger’s', 'ALE'], glass: '#178344', group: 'drink', soft: true },
  clubsoda: { label: '🫧 Club soda spritzer', noun: 'a club soda spritzer', shape: 'spritzer', liquid: 'clubsoda', glass: '#74dada', group: 'drink', soft: true },
  ice: { label: 'Ice cube', noun: 'an ice cube', shape: 'ice', group: 'scrap' },
  water: { label: '💧 Glass of ice water', noun: 'a glass of ice water', shape: 'pint', liquid: 'water', group: 'drink', soft: true },
  marshmallow: { label: '☁️ Marshmallow', noun: 'a marshmallow', shape: 'marshmallow', group: 'food', burns: 9 },
  sausage: { label: '🌭 Sausage', noun: 'a sausage', shape: 'sausage', group: 'food', burns: 10 },
  medallion: { label: '🌭 Sausage coin', noun: 'a sausage coin', shape: 'medallion', group: 'scrap', burns: 5 },
  pretzel: { label: '🥨 Pretzel', noun: 'a pretzel', shape: 'pretzel', group: 'food', burns: 14 },
  cheeto: { label: '🧡 Cheeto', noun: 'a Cheeto', shape: 'cheeto', group: 'food', burns: 11 },
  tortilla: { label: '🌽 Tortilla chip', noun: 'a tortilla chip', shape: 'tortilla', group: 'food', burns: 8 },
  queso: { label: '🧀 Queso dip', noun: 'a cup of queso', shape: 'queso', group: 'food', burns: 12 },
  dollop: { label: '🧀 Spilled queso', noun: 'a dollop of queso', shape: 'dollop', group: 'scrap' },
  chip: { label: '🥔 Potato chip', noun: 'a chip', shape: 'chip', group: 'food', burns: 7 },
  pizza: { label: '🍕 Slice of pizza', noun: 'a slice of pizza', shape: 'pizza', group: 'food', burns: 20 },
  fish: { label: '🐟 Swedish fish', noun: 'a Swedish fish', shape: 'fish', group: 'food', burns: 12 },
  worm: { label: '🪱 Gummy worm', noun: 'a gummy worm', shape: 'worm', group: 'food', burns: 12 },
  jelloshot: { label: '🍮 Jello shot', noun: 'a jello shot', shape: 'jelloshot', group: 'drink', proof: 0.3, burns: 9 },
  jello: { label: '🍮 Jello', noun: 'some jello', shape: 'jello', group: 'scrap', proof: 0.3 },
  papercup: { label: '🥤 Crushed cup', noun: 'a crushed paper cup', shape: 'papercup', group: 'scrap', burns: 6 },
  joint: { label: '🚬 Joint', noun: 'a joint', shape: 'joint', group: 'smoke', puff: 'Take a hit', hits: 10 },
  bong: { label: '🫧 Bong', noun: 'the bong', shape: 'bong', liquid: 'bongwater', group: 'smoke', puff: 'Take a hit', hits: 7, pack: 3 },
  bowl: { label: '🥣 Bowl', noun: 'a bowl', shape: 'bowl', group: 'smoke', puff: 'Take a hit', hits: 4 },
  lighter: { label: '🔥 Lighter', noun: 'a lighter', shape: 'lighter', group: 'smoke', puff: 'Flick it' },
  grinder: { label: '⚙️ Grinder', noun: 'a grinder', shape: 'grinder', group: 'smoke' },
  bud: { label: '🌿 Loose bud', noun: 'some bud', shape: 'bud', group: 'smoke', burns: 10 },
  ground: { label: '🌿 Ground bud', noun: 'some ground bud', shape: 'ground', group: 'scrap', burns: 6 },
  ashtray: { label: '🚬 Ashtray', noun: 'a glass ashtray', shape: 'ashtray', group: 'smoke' },
  d6: { label: '🎲 d6', noun: 'a d6', shape: 'd6', group: 'dice' },
  d10: { label: '🎲 d10', noun: 'a d10', shape: 'd10', group: 'dice' },
  coin: { label: '🪙 Coin', noun: 'a coin', shape: 'coin', group: 'dice' },
  d20: { label: '🎲 d20', noun: 'a d20', shape: 'd20', group: 'dice' },
  cat: { label: '🐈 Cat', noun: 'a cat', shape: 'cat', group: 'pet', puff: 'Pet it' },
  knife: { label: '🔪 Swiss Army knife', noun: 'a Swiss Army knife', shape: 'knife', group: 'gear' },
  billiard: { label: '🎱 Billiard ball', noun: 'a billiard ball', shape: 'billiard', group: 'gear' },
  pong: { label: '🏓 Ping pong ball', noun: 'a ping pong ball', shape: 'pong', group: 'gear', burns: 4 },
  molotov: { label: '🔥 Molotov cocktail', noun: 'a Molotov cocktail', shape: 'gin', group: 'scrap', glass: '#a9d3dc', burns: 10 },
  napkin: { label: '🧻 Napkin', noun: 'a napkin', shape: 'napkin', group: 'tool', burns: 6 },
};

/** Table limit. Past this the oldest prop gets cleared away. */
export const MAX_PROPS = 48;

/** Seconds for a card to char. */
export const CARD_BURNS = 14;

type Name = keyof typeof LIQUIDS;
export type Blend = Partial<Record<Name, number>>;

export function validBlend(value: unknown): value is Blend {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  let total = 0;
  for (const [name, fraction] of Object.entries(value)) {
    if (!Object.hasOwn(LIQUIDS, name) || !Number.isFinite(fraction) || fraction < 0) return false;
    total += fraction;
  }
  return Math.abs(total - 1) < 1e-6;
}

/** A standard pour and the room up to the rim, in mL. */
export const servings = {
  pint: { pour: 480, capacity: 515 },
  stein: { pour: 640, capacity: 685 },
  solo: { pour: 330, capacity: 515 },
  tumbler: { pour: 150, capacity: 300 },
  shot: { pour: 45, capacity: 53 },
  wine: { pour: 190, capacity: 350 },
};

export function servingFill(kind: string): number {
  const shape = PROPS[kind].shape;
  if (!Object.hasOwn(servings, shape)) return 1;
  const { pour, capacity } = servings[shape as keyof typeof servings];
  return pour / capacity;
}
