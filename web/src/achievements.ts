import { create } from 'zustand';
import { PROPS, type Blend, type Shape } from './realism/catalog';

// Only the props needed to attempt a goal go here. Guests can also discover
// a goal using a prop another player brought to the table.
function goal(name: string, hint: string, task: string, needs: string[], reward?: string) {
  return { name, hint, task, needs, reward };
}

export const feats = {
  // A little lunch
  floor: goal('Falling Star', 'The battlefield ends at the edge of the wood.', 'Throw or drop a card off the table.', [], 'cheeto'),
  cheese: goal('Cheatyface', 'Leave no puff behind.', 'Eat a Cheeto.', ['cheeto'], 'water'),
  dust: goal('Sticky Fingers', 'Orange fingers leave evidence.', 'Handle or eat a Cheeto, then drag a card before wiping your fingers.', ['cheeto'], 'napkin'),
  sip: goal('Opt', 'Start with a small draw.', 'Take a sip of ice water.', ['water'], 'cola'),
  pretzel: goal('Twisted Fates', 'Untie a salty knot.', 'Eat a pretzel.', ['pretzel'], 'pizza'),
  spill: goal('Flooded Strand', 'An Island is just a spill away.', 'Spill water from a glass.', ['water'], 'solo'),
  coaster: goal('Circle of Protection', 'Prevent a ring before it forms.', 'Set a drink upright on a napkin.', ['water', 'napkin'], 'pretzel'),
  ring: goal('Sol Ring', 'Give a cold drink eleven seconds of peace.', 'Let a cold drink stand on the table or a card for over ten seconds, then move it.', ['water'], 'lager'),
  mop: goal('Disenchant', 'The ring comes off with a little work.', 'Wipe away a condensation ring with a napkin.', ['water', 'napkin'], 'clubsoda'),
  refill: goal('Second Sunrise', 'Empty the well and draw again.', 'Refill an empty water glass with ice.', ['water'], 'lime'),
  chip: goal('Bite Down', 'One crisp is never enough.', 'Eat a potato chip.', ['chip']),
  cola: goal('Nicol Bolas, the Ravager', 'Even an Elder Dragon gets thirsty.', 'Take a sip of cola.', ['cola'], 'orange'),
  metalcraft: goal('Mox Opal', 'Metalcraft counts aluminum. Three different soft drink cans should do it.', 'Set out a can each of cola, lemon-lime soda and energy drink.', ['cola', 'lime', 'energy'], 'moxe'),
  maine: goal('State-Based Actions', 'Look for the orange can with the pointing wizard.', 'Take a sip of bitter soda.', ['moxe']),
  corn: goal('Crack Open', 'Listen for the crunch of a golden triangle.', 'Eat a tortilla chip.', ['tortilla'], 'queso'),
  dip: goal('Lava Spike', 'Point the golden triangle at the molten core.', 'Dip a tortilla chip in queso.', ['tortilla', 'queso'], 'chip'),
  crumble: goal('Crumbling Vestige', 'Some chips aren’t built for this.', 'Bring a potato chip to a queso fight.', ['chip', 'queso']),
  doubleCheese: goal('Double Major', 'Add cheese to cheese.', 'Dip a Cheeto in queso.', ['cheeto', 'queso']),
  fondue: goal('Molten Birth', 'A little lava escapes its paper volcano.', 'Tip a cup of queso until a dollop spills out.', ['queso']),
  wipeDip: goal('Cleanse', 'A paper solution to a molten mess.', 'Wipe up spilled queso with a napkin.', ['queso', 'napkin']),
  slice: goal('First Strike', 'Start at the point.', 'Take the first bite of a fresh pizza slice.', ['pizza'], 'knife'),
  pizza: goal('Devour 5', 'The last three bites are all bread.', 'Take bites from a pizza slice until only the crust remains.', ['pizza'], 'wine'),
  crust: goal('Leave No Trace', 'Three bites past the cheese.', 'Finish the pizza crust one bite at a time.', ['pizza']),
  // The bar
  solo: goal('Solitude', 'Start the party with a sip of red.', 'Take a sip from a red Solo cup.', ['solo']),
  lager: goal('Llanowar Elves', 'Tap the greenest brewery.', 'Take a sip of lager.', ['lager'], 'stein'),
  smash: goal('Shatter', 'Glass loses to gravity.', 'Knock a breakable drink off the table.', ['water'], 'rootbeer'),
  siphon: goal('Gush', 'Try the blue ring on the siphon.', 'Spray club soda.', ['clubsoda'], 'gin'),
  mix: goal('Simic Combine', 'A little fizz needs room at the top.', 'Catch club soda in a partially full open drink.', ['clubsoda', 'water'], 'rum'),
  ginTonic: goal('Gin-Gitaxias', 'Out of tonic? The club soda spritzer will do.', 'Mix gin with club soda.', ['gin', 'clubsoda', 'water']),
  pour: goal('Transmute', 'One glass gives, another receives.', 'Pour liquid from one vessel into another.', ['water'], 'pils'),
  rocks: goal('Cold Snap', 'Take a cube somewhere stronger.', 'Drop ice into a tumbler of rum.', ['water', 'rum'], 'everclear'),
  citrus: goal('Citrus Conclave', 'Three colors of bubbles. One glass.', 'Mix orange soda, lemon-lime soda and ginger ale.', ['orange', 'lime', 'rootbeer', 'water'], 'energy'),
  flight: goal('Collected Company', 'Two lagers and a handle.', 'Bring lager and pilsner together in a stein.', ['lager', 'pils', 'stein'], 'ipa'),
  cellar: goal('Vintage', 'A red, a green bottle and a botanical spirit.', 'Set out wine, IPA and gin together.', ['wine', 'ipa', 'gin'], 'can'),
  toast: goal('Raise the Alarm', 'Red ale meets red plastic.', 'Pour red ale into a Solo cup.', ['can', 'solo'], 'stout'),
  stout: goal('Dark Ritual', 'Three black mana in a single pint.', 'Drench a Swamp in stout.', ['stout']),
  cinnamon: goal('Fire // Ice', 'A split card in a single glass.', 'Pour Fireball over ice.', ['fireball', 'water']),
  cuba: goal('Cuba Libre', 'Free the dragon from its can.', 'Serve rum and cola on the rocks.', ['rum', 'cola', 'water']),
  refillWine: goal('Sanguine Bond', 'Give the empty stemware another round.', 'Pour red wine from the bottle into an empty wine glass.', ['wineBottle', 'wine']),
  bloodMoon: goal('Blood Moon', 'That dual land looks a little red.', 'Spill wine on a nonbasic land.', ['wine'], 'wineBottle'),
  ginger: goal('Syr Ginger, the Meal Ender', 'Run, run, as fast as you can.', 'Give Gingerbrute a shower of ginger ale.', ['rootbeer']),
  blackTan: goal('Black and Tan', 'One pint, two shades of beer.', 'Mix stout and lager in a pint glass.', ['stout', 'lager']),
  // Companions and games
  quarters: goal('Krark’s Thumb', 'Flip a coin, then pull back its ring for a bank shot.', 'Bounce a coin off the table into a Solo cup.', ['solo'], 'pong'),
  bounce: goal('Rebound', 'Give that little white sphere some air.', 'Use Bounce it on a ping pong ball.', ['pong'], 'cat'),
  sink: goal('Into the Roil', 'Try the wide red rim.', 'Land a ping pong ball inside a Solo cup.', ['pong', 'solo'], 'rack'),
  bank: goal('Double Strike', 'Felt first, red rim second.', 'Bounce a ping pong ball off the table into a Solo cup.', ['pong', 'solo'], 'billiard'),
  sidePocket: goal('Sinkhole', 'Turn an empty tumbler on its side for a pocket.', 'Shoot another billiard ball into the 8 ball to knock it into an empty tumbler.', ['billiard', 'rum'], 'nineBall'),
  breakShot: goal('Break Open', 'The white ball leads off. Pull back its ring.', 'Hit the 1 ball with the cue ball.', ['billiard']),
  pet: goal('Familiar’s Ruse', 'Sometimes all it takes is a purr.', 'Pet a cat.', ['cat'], 'fish'),
  fish: goal('Cat Food Token', 'A sweet catch from Sweden.', 'Let a cat finish a Swedish fish.', ['cat', 'fish'], 'worm'),
  play: goal('Swat', 'Your familiar wants a turn.', 'Let a cat bat a ping pong ball.', ['cat', 'pong']),
  washAway: goal('Wash Away', 'A fizzy interruption to a catnap.', 'Hit a cat with a direct spray of club soda.', ['cat', 'clubsoda']),
  paw: goal('Gravity Well', 'One little paw and target drink loses flying.', 'Let a cat knock a drink off the table.', ['cat', 'water']),
  lick: goal('Snow-Covered Plains', 'A loose cube makes a cool treat.', 'Let a cat lick an ice cube on the table.', ['cat', 'water']),
  wired: goal('Haste', 'Even a cat can outrun a raptor.', 'Let a cat get wired on spilled energy drink.', ['cat', 'energy']),
  recovery: goal('Nine Lives', 'An energy drink can undo a tipsy mistake.', 'Have a drunk cat recover by lapping energy drink.', ['cat', 'energy', 'solo']),
  flip: goal('Cataclysm', 'Upend the world in feline company.', 'Flip the table with a cat on it.', ['cat']),
  // Knife work
  disarm: goal('Disarm', 'Even a Swiss Army needs to lay down its arms.', 'Fold the blade of the Swiss Army knife.', ['knife']),
  snip: goal('Cut // Ribbons', 'A clean pass from edge to edge.', 'Cut a napkin in two with the Swiss Army knife.', ['knife', 'napkin'], 'marshmallow'),
  worm: goal('Wurmcoil Engine', 'One Wurm dies. Two take its place.', 'Cut a gummy worm in two.', ['knife', 'worm'], 'jelloshot'),
  swell: goal('Ginormous Growth', 'Gin gives target Wurm +3/+3.', 'Fully swell a gummy worm in a cup or spill. At least half of what it absorbs must be gin.', ['worm', 'gin']),
  skewer: goal('Equip 1', 'The pointy end has another use.', 'Skewer a marshmallow on the knife.', ['knife', 'marshmallow'], 'lighter'),
  double: goal('Two-Headed Giant', 'The blade has a second slot.', 'Skewer two marshmallows on the same knife.', ['knife', 'marshmallow']),
  crush: goal('Crush the Weak', 'The cup is disposable.', 'Crush a full jello shot cup.', ['jelloshot']),
  loose: goal('Unsummon', 'Gravity can free the jelly intact.', 'Tip a jello shot upside down until it slips out.', ['jelloshot']),
  halves: goal('Parallel Lives', 'Split the wobble.', 'Cut loose jello in half.', ['knife', 'jelloshot']),
  lightweight: goal('Eighth Edition', 'How many times can you halve a wobble?', 'Eat an eighth of a jello shot.', ['knife', 'jelloshot']),
  lotus: goal('Split Second', 'A zero-cost flower. Two equal regrets.', 'Draw the knife through the middle of a Black Lotus, edge to edge.', ['knife']),
  // Fire and smoke
  flick: goal('Spark Elemental', 'A spark on demand.', 'Use Flick it on a lighter.', ['lighter'], 'joint'),
  roast: goal('Sword of Fire and Fluff', 'First strike. Then wait for golden brown.', 'Toast a marshmallow on the knife.', ['knife', 'marshmallow', 'lighter'], 'sausage'),
  brat: goal('Skewer the Critics', 'Ease the point in slowly.', 'Skewer a sausage.', ['knife', 'sausage']),
  mixedGrill: goal('Unlikely Alliance', 'Sweet and savory share a blade.', 'Skewer a marshmallow and a sausage on the same knife.', ['knife', 'sausage', 'marshmallow']),
  sear: goal('Roast', 'Listen for the pop and watch for steam.', 'Cook a sausage over a flame.', ['sausage', 'lighter', 'knife']),
  glaze: goal('Blood Artist', 'A red marinade, then a little heat.', 'Pour wine over a raw sausage and cook it.', ['sausage', 'wine', 'lighter', 'knife']),
  beerBrat: goal('Barroom Brawl', 'A brat likes a cold one before a hot one.', 'Pour lager over a raw sausage and cook it.', ['sausage', 'lager', 'lighter', 'knife']),
  charred: goal('Rakdos Charm', 'A little past well done.', 'Set a sausage on fire.', ['sausage', 'lighter']),
  coins: goal('Slice and Dice', 'A quick swipe beats a slow poke.', 'Slice a raw or cooked sausage into coins.', ['sausage', 'knife']),
  foodFight: goal('Food Fight', 'Play quarters with dinner. Felt first.', 'Bounce a sausage coin off the table into a Solo cup.', ['sausage', 'knife', 'solo']),
  feast: goal('Food Chain', 'The cat can smell dinner.', 'Let a cat eat a sausage or a sausage coin.', ['cat', 'sausage']),
  shake: goal('Extinguish', 'A little wrist action saves dessert.', 'Shake out a burning marshmallow.', ['marshmallow', 'lighter']),
  ice: goal('Thawing Glaciers', 'Something in your water fears a little flame.', 'Finish melting an ice cube with a lit lighter.', ['water', 'lighter']),
  shot: goal('Rite of Flame', 'The clearest spirit burns blue.', 'Chug a burning shot of Everclear.', ['everclear', 'lighter']),
  pierce: goal('Puncture Bolt', 'Look for a third use for the knife.', 'Pierce a lighter with the knife.', ['lighter', 'knife']),
  jet: goal('Chandra’s Ignition', 'Catch a leak before it runs dry.', 'Ignite the jet of a pierced lighter.', ['lighter', 'knife']),
  husk: goal('Ashes to Ashes', 'An empty tank still has a combustible case.', 'Burn an empty lighter down to a husk.', ['lighter', 'knife']),
  bombardment: goal('Goblin Bombardment', 'The goblins prefer a dramatic landing.', 'Detonate a Molotov cocktail on the table.', ['gin', 'napkin']),
  engineer: goal('Goblin Engineer', 'The goblins have a different idea of bottle service.', 'Craft a Molotov cocktail.', ['gin', 'napkin']),
  blast: goal('Goblin Grenade', 'One spark heats another.', 'Make a lighter explode.', ['lighter']),
  flashback: goal('Blast from the Past', 'Seize the day. Put the flash in flashback.', 'Set Seize the Day on fire with a lighter explosion.', ['lighter']),
  chain: goal('Chain Reaction', 'One explosion deserves another.', 'Blow up multiple lighters in one blast.', ['lighter']),
  wildfire: goal('Wildfire', 'A strong spirit remembers the flame.', 'Ignite a spill of strong alcohol.', ['lighter', 'gin']),
  rescue: goal('Hydroblast', 'Put the siphon to heroic use.', 'Extinguish a burning prop with a spray of club soda.', ['clubsoda', 'lighter', 'napkin']),
  joint: goal('Smokestack', 'A paper trail in the air.', 'Take a hit from a joint.', ['joint'], 'ashtray'),
  rest: goal('Rest in Peace', 'There is a notch for that.', 'Set a joint gently into an ashtray.', ['joint', 'ashtray'], 'bowl'),
  ash: goal('Dust to Dust', 'Leave a lit offering in the tray.', 'Collect ash in an ashtray.', ['joint', 'ashtray'], 'grinder'),
  bowl: goal('Green Sun’s Zenith', 'Try the little glass pipe.', 'Take a hit from a bowl.', ['bowl'], 'bud'),
  grind: goal('Millstone', 'The loose green stuff fits somewhere.', 'Drop loose bud into a grinder and let it finish.', ['bud', 'grinder'], 'bong'),
  pack: goal('Regrowth', 'Use the mill’s output by hand.', 'Drop ground bud into a used bowl or bong.', ['bud', 'grinder', 'bowl']),
  fresh: goal('Purify', 'The water has seen better days.', 'Replace dirty bong water with fresh water.', ['bong']),
  // Table magic
  wet: goal('Waterlogged Grove', 'Sleeves can only do so much.', 'Soak a battlefield card in a spill.', ['water']),
  marum: goal('Marum, Spill of the Wild', 'This Elemental takes its +1/+1 counters on the rocks.', 'Spill rum on Marath, Will of the Wild.', ['rum']),
  clean: goal('Restoration Angel', 'A sleeve deserves a second chance.', 'Wipe a wet or dusty card clean with a napkin.', ['napkin', 'water'], 'tortilla'),
  parch: goal('Desert Twister', 'Dry a wet sleeve with heat.', 'Hold a lighter to a water-soaked card until it dries.', ['water', 'lighter']),
  burn: goal('Incinerate', 'The battlefield is flammable.', 'Set a battlefield card on fire with the lighter.', ['lighter']),
  natural: goal('Critical Hit', 'The highest face of the largest die.', 'Roll a natural 20 with a physical d20.', []),
  fumble: goal('Critical Miss', 'Even a hero trips.', 'Roll a 1 with a physical d20.', []),
  exile: goal('Path to Exile', 'The roll leaves the battlefield.', 'Throw a rolling die or coin off the table.', []),
  fireball: goal('Fireball', 'Bank a little red magic into matching plastic.', 'Bounce a burning ping pong ball off the table into a red Solo cup.', ['pong', 'solo', 'lighter'], 'fireball'),
} as const;
export type Feat = keyof typeof feats;
export const ids = Object.keys(feats) as Feat[];
export const rewards = new Map<string, Feat>();
for (const id of ids) {
  const { reward } = feats[id];
  if (reward) rewards.set(reward, id);
}
export const rackNames = { rack: 'Rack of six Solo cups', nineBall: 'Nine-ball rack + cue ball' };
export const itemName = (kind: string) => Object.hasOwn(rackNames, kind)
  ? rackNames[kind as keyof typeof rackNames]
  : PROPS[kind].label.replace(/^\S+ /u, '');
export function prize(id: Feat) {
  const { reward } = feats[id];
  return reward ? itemName(reward) : '';
}

const key = 'playmat.achievements.v1';
function read(): Feat[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(saved)) return ids.filter(id => saved.includes(id));
  } catch { /* Private browsing or a damaged save. */ }
  return [];
}
export const useEarned = create<Feat[]>(() => read());

// Preserve the former Solitude reward without marking the new challenge earned.
const pongKey = key + '.legacyPong';
function legacyPong(): boolean {
  try {
    const prior = localStorage.getItem(pongKey);
    if (prior !== null) return prior === '1';
    const unlocked = useEarned.getState().includes('solo');
    localStorage.setItem(pongKey, unlocked ? '1' : '0');
    return unlocked;
  } catch { return useEarned.getState().includes('solo'); }
}
let savedPong = legacyPong();
if (typeof window !== 'undefined') window.addEventListener('storage', e => {
  if (e.key === pongKey) savedPong = e.newValue === '1';
  if (e.key === key) useEarned.setState(read(), true);
});

// Keep the basic menu explicit so adding a prop doesn't change Back to Basics.
export const originals = new Set([
  'lager', 'stein', 'rum', 'gin', 'everclear', 'solo', 'cola', 'orange', 'lime',
  'energy', 'rootbeer', 'clubsoda', 'water', 'marshmallow', 'pretzel', 'cheeto',
  'sausage', 'pizza', 'fish', 'worm', 'jelloshot', 'joint', 'bong', 'bowl', 'lighter',
  'grinder', 'bud', 'ashtray', 'cat', 'knife', 'pong', 'napkin', 'rack',
]);

/** Spells apply to the whole table. Only Omniscience pauses progress. */
export function parseSpell(phrase: string): 'omniscience' | 'basics' | 'honors' | null {
  switch (phrase.trim().toLowerCase().replace(/\s+/g, ' ')) {
    case 'dear old maine': return 'honors';
    case 'omniscience': return 'omniscience';
    case 'basics':
    case 'back to basics': return 'basics';
    default: return null;
  }
}

export const useOmniscience = create<{ enabled: boolean; n: number }>(() => ({ enabled: false, n: 0 }));
const omniscient = () => useOmniscience.getState().enabled;

// Only live discoveries go into the browser save. Room snapshots may open
// the menu but never write personal history, even when a player reconnects.
export interface Party {
  /** Dear Old Maine grants the stein without adding any discoveries. */
  honors?: boolean;
  legacyPong?: boolean;
  shared: Feat[];
  hints: Feat[];
  pin: Feat | null;
  n: number;
  /** When the room was last reset, or 0. From then on only what's found in
   * the room counts there, whatever its players have saved. */
  era: number;
}
const emptyParty = (): Party => ({ honors: false, legacyPong: false, shared: [], hints: [], pin: null, n: 0, era: 0 });
export const useParty = create<Party>(emptyParty);
let spectating = false;
const peers = new Map<string, { saved: Set<Feat>; seen: number }>();
export function peerPresent(player: string) {
  const peer = peers.get(player);
  if (peer) peer.seen = Date.now();
}
const isFeat = (id: unknown): id is Feat => typeof id === 'string' && Object.hasOwn(feats, id);
const known = (list: unknown) => Array.isArray(list) ? ids.filter(id => list.includes(id)) : [];
export const union = (a: Feat[], b: Feat[]) => [...new Set([...a, ...b])];
export const tableGoals = () => spectating || useParty.getState().era ? useParty.getState().shared : union(useEarned.getState(), useParty.getState().shared);

// Nobody else may be around to remind us that the room was reset, or of what
// has been found since. Only the last such room is kept.
const roomKey = 'playmat.achievements.room';
let room = '';
function recall(): Party {
  try {
    const { room: of, party } = JSON.parse(localStorage.getItem(roomKey) ?? '{}');
    if (room && of === room && Number.isSafeInteger(party.era) && Number.isSafeInteger(party.n)) {
      const honors = party.honors === true;
      if (!party.era) return { ...emptyParty(), honors };
      return { honors, shared: known(party.shared), hints: known(party.hints), pin: isFeat(party.pin) ? party.pin : null, n: party.n, era: party.era };
    }
  } catch { /* Private browsing or a damaged save. */ }
  return emptyParty();
}
useParty.subscribe(party => {
  if (!room || (!party.era && !party.honors)) return;
  // Before a reset, borrowed goals should never persist with the spell.
  const snapshot = party.era ? party : { ...emptyParty(), honors: true };
  try { localStorage.setItem(roomKey, JSON.stringify({ room, party: snapshot })); } catch { /* This tab only. */ }
});

export function resetParty(observer = false, code = '') {
  spectating = observer;
  peers.clear();
  room = code;
  useParty.setState(recall());
  useNotices.setState([], true);
}

/** Everyone in the room starts from nothing. Nobody's own save is touched. */
export function startOver(era: number) {
  useNotices.setState([], true);
  useParty.setState({ ...emptyParty(), n: era, era });
}

/** Erase this browser's save for good. A reset room keeps its own progress;
 * elsewhere, what other players have saved still counts. */
export function eraseSaved() {
  savedPong = false;
  useEarned.setState([], true);
  useNotices.setState([], true);
  const { era, shared } = useParty.getState();
  if (!era) useParty.setState({ shared: shared.filter(id => [...peers.values()].some(p => p.saved.has(id))) });
  try {
    localStorage.setItem(key, '[]');
    localStorage.setItem(pongKey, '0');
    if (!era && !useParty.getState().honors) localStorage.removeItem(roomKey);
  } catch { /* Nothing was saved. */ }
}

export function joinParty(player: string, personal: Feat[], party: Party, name: string) {
  const before = tableGoals();
  const own = known(personal);
  peers.set(player, { saved: new Set(own), seen: Date.now() });
  const era = Number.isSafeInteger(party.era) && party.era <= 1e15 ? party.era : 0;
  if (era > useParty.getState().era) startOver(era);
  const current = useParty.getState();
  // Someone who hasn't heard about the reset yet would bring it all back.
  const stale = era < current.era;
  const shared = union(current.shared, union(current.era ? [] : own, stale ? [] : known(party.shared)));
  const hints = union(current.hints, stale ? [] : known(party.hints));
  const newer = !stale && Number.isSafeInteger(party.n) && party.n <= 1e15 && party.n > current.n && (party.pin === null || isFeat(party.pin));
  const honors = current.honors || (!stale && party.honors === true);
  const legacyPong = !current.era && (current.legacyPong || party.legacyPong === true);
  useParty.setState({ shared, hints, honors, legacyPong, ...(newer && { pin: party.pin, n: party.n }) });
  if (before.length < ids.length && tableGoals().length === ids.length) {
    announce(shared.find(id => !before.includes(id))!, name, true, false, true);
  }
}

// A veteran can demonstrate a goal for someone who hasn't saved it yet.
// Continuous physics contacts must stop producing notices once everyone has it.
export function canDiscover(id: Feat): boolean {
  if (omniscient()) return false;
  if (!useEarned.getState().includes(id) || !tableGoals().includes(id)) return true;
  for (const peer of peers.values()) {
    if (!peer.saved.has(id) && Date.now() - peer.seen < 25_000) return true;
  }
  return false;
}

export function discover(id: string, name: string, mine: boolean, seated: boolean) {
  if (!isFeat(id) || omniscient()) return;
  const before = tableGoals();
  for (const peer of peers.values()) peer.saved.add(id);
  if (seated) earn(id);
  const { shared, pin } = useParty.getState();
  useParty.setState({ shared: union(shared, [id]), ...(pin === id && { pin: null }) });
  announce(id, name, !before.includes(id) && before.length === ids.length - 1, mine);
}

export function hasLegacyPong(): boolean {
  const party = useParty.getState();
  return !party.era && ((!spectating && savedPong) || !!party.legacyPong);
}

export function available(kind: string, earned = tableGoals(), all = omniscient()): boolean {
  if (kind === 'honors') return earned.length === ids.length || useParty.getState().honors === true;
  if (all || (kind === 'pong' && hasLegacyPong())) return true;
  const need = rewards.get(kind);
  return !!need && earned.includes(need);
}

export function earn(id: Feat): boolean {
  if (omniscient() || useEarned.getState().includes(id)) return false;
  save([id]);
  return true;
}

function save(more: Feat[]) {
  const earned = [...new Set([...useEarned.getState(), ...read(), ...more])];
  useEarned.setState(earned, true);
  try { localStorage.setItem(key, JSON.stringify(earned)); } catch { /* Keep this session's progress. */ }
}

/** Back to Basics: every goal behind the basic menu counts as done, for me
 * and for the room, and the rest are still there to be earned. Returns how
 * many of them the room didn't have yet. */
export function skipAhead(): number {
  if (omniscient()) return 0;
  const before = tableGoals().length;
  const basics = ids.filter(id => originals.has(feats[id].reward ?? ''));
  save(basics);
  useParty.setState(({ shared, pin }) => ({ shared: union(shared, basics), ...(pin && basics.includes(pin) && { pin: null }) }));
  return tableGoals().length - before;
}

export interface Notice { id: Feat; name: string; complete: boolean; mine: boolean; joined?: boolean }
export const useNotices = create<Notice[]>(() => []);
export function announce(id: string, name: string, complete: boolean, mine: boolean, joined = false): void {
  if (!isFeat(id)) return;
  useNotices.setState(queue => [...queue.slice(-19), { id, name, complete, mine, ...(joined && { joined }) }], true);
}

// Knife strokes are sent in short chunks. Test the original start, the
// current point and whether the continuous stroke passed through the centre.
export function bisects(start: number[], end: number[], centered: boolean, w: number, h: number): boolean {
  return centered && [w, h].some((size, i) =>
    Math.min(start[i], end[i]) <= size * 0.13 && Math.max(start[i], end[i]) >= size * 0.87);
}

type Ingredients = { gin?: number; clubsoda?: number };

/** The incoming drop supplies one ingredient and the cup already holds the other. */
export function makesGinTonic(cup: Ingredients & { fill: number }, drop: Ingredients): boolean {
  return cup.fill > 0 && !!((cup.gin && drop.clubsoda) || (cup.clubsoda && drop.gin));
}

export function mixedGoals(shape: Shape, contents: Blend): Feat[] {
  const goals: Feat[] = [];
  if (contents.orange && contents.lime && contents.ginger) goals.push('citrus');
  if (shape === 'stein' && contents.lager && contents.pils) goals.push('flight');
  if (shape === 'pint' && contents.stout && contents.lager) goals.push('blackTan');
  return goals;
}

export function icedGoals(contents: Blend): Feat[] {
  const goals: Feat[] = [];
  if (contents.cinnamon) goals.push('cinnamon');
  if (contents.rum && contents.cola) goals.push('cuba');
  return goals;
}

/** The face exposed to the spill determines the card's name and land types. */
export function spillGoals(contents: Blend, name: string, type: string): Feat[] {
  const goals: Feat[] = [];
  if (contents.rum && name === 'Marath, Will of the Wild') goals.push('marum');
  if (contents.ginger && name === 'Gingerbrute') goals.push('ginger');
  if (/\bLand\b/i.test(type)) {
    if (contents.stout && /\bSwamp\b/i.test(type)) goals.push('stout');
    if (contents.wine && !/\bBasic\b/i.test(type)) goals.push('bloodMoon');
  }
  return goals;
}
