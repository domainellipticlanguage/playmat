/**
 * Random default display names in a generated-username style
 * ("HexproofSliver") — Magic concepts and keywords, never a specific card.
 */

const EPITHETS = [
  // Board state and game actions
  'Tapped', 'Untapped', 'Phased-Out', 'Summoning-Sick', 'Exiled', 'Milled',
  'Mulliganed', 'Topdecked', 'Tutored', 'Scried', 'Shuffled', 'Fetched',
  'Sacrificed', 'Countered', 'Bounced', 'Discarded', 'Reanimated', 'Cycled',
  'Kicked', 'Flashbacked', 'Blinked', 'Transformed',
  'Suspended', 'Equipped', 'Enchanted', 'Goaded', 'Poisoned', 'Splashed',
  'Sideboarded', 'Proxied', 'Banned', 'Foil',
  // Keywords
  'Flying', 'Hasty', 'Vigilant', 'Hexproof', 'Shrouded', 'Warded',
  'Indestructible', 'Unblockable', 'First-Striking', 'Double-Striking',
  'Trampling', 'Deathtouching', 'Lifelinked', 'Menacing', 'Reaching',
  'Cascading', 'Proliferating', 'Convoking', 'Delving', 'Mutating',
  'Morphed', 'Persisting', 'Undying', 'Regenerating', 'Infected',
  // Colors
  'Five-Color', 'Colorless', 'Mono-Green', 'Mono-Blue', 'Mono-Red',
  'Mono-Black', 'Mono-White', 'Sparkless',
];

const ROLES = [
  'Goblin', 'Elf', 'Merfolk', 'Zombie', 'Vampire', 'Dragon', 'Angel', 'Demon',
  'Sliver', 'Faerie', 'Wizard', 'Knight',
  'Spirit', 'Elemental', 'Hydra', 'Sphinx', 'Wurm', 'Giant',
  'Dwarf', 'Kraken', 'Leviathan', 'Horror', 'Eldrazi', 'Myr', 'Thopter',
  'Golem', 'Squirrel', 'Dinosaur', 'Treefolk',
  'Saproling', 'Ooze', 'Phoenix', 'Minotaur', 'Centaur', 'Werewolf',
  'Skeleton', 'Shapeshifter',
];

const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];

/** e.g. "HexproofSliver", "FiveColorElemental". */
export function randomName(): string {
  return `${pick(EPITHETS)} ${pick(ROLES)}`
    .split(/[\s-]+/)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
}
