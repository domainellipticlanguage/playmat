import { useMemo, type CSSProperties } from 'react';
import { CARD_H } from '../view';
import { dryingSince, useRealism } from './sync';

/** Across, down (% of the card) and how big (px). Big ones let go first. */
const BEADS = [
  [22, 14, 25], [75, 40, 33], [32, 67, 23], [66, 82, 28], [34, 21, 9], [84, 48, 11],
  [15, 51, 12], [52, 57, 8], [58, 90, 9], [83, 11, 10], [13, 89, 14], [49, 33, 13],
] as const;
const ROLL_MS = 900;
const LONGEST_MS = ROLL_MS + 450;

/** What's standing on each wet card. Every screen works this out for itself:
 * it's only looks, and they all see the same card get picked up. Kept out here
 * because a card is mounted afresh when it's picked up. */
const standing = new Map<string, { wet: number; tint: number; side: string | null; rolledAt: number }>();

/** Drops standing on a wet card, the color of whatever wet it, until it's
 * picked up or turned over. Then they run off, and leave it merely soggy. */
export function Beads({ guid, side, lifted, down }: {
  guid: string;
  side: string | null;
  lifted: boolean;
  /** Which way is down for you, as an angle on the card in degrees. */
  down: number;
}) {
  const stain = useRealism((s) => s.stains[guid]);
  let on = standing.get(guid);
  if (stain?.wet && on?.wet !== stain.wet) {
    on = { wet: stain.wet, tint: stain.tint ?? 0xffffff, side, rolledAt: 0 };
    standing.set(guid, on);
  }
  if (on && !on.rolledAt && (lifted || side !== on.side)) on.rolledAt = Date.now();
  const rolledAt = on?.rolledAt ?? 0;
  // Fixed when they start (or when remounted), so re-rendering doesn't disturb them.
  const roll = useMemo(() => rolledAt && { since: Date.now() - rolledAt, down }, [rolledAt]);
  if (!on || (!stain?.wet && !dryingSince(guid)) || (roll && roll.since > LONGEST_MS)) return null;

  const rgb = [on.tint >> 16, (on.tint >> 8) & 255, on.tint & 255];
  // Water is nearly clear; stout isn't.
  const strength = 0.12 + 0.75 * (1 - Math.min(...rgb) / 255);
  return (
    <div className={`beads${roll ? ' rolling' : ''}`} style={{ '--drop': `rgba(${rgb.join()}, ${strength.toFixed(2)})` } as CSSProperties}>
      {BEADS.map(([x, y, size], i) => (
        <i
          key={i}
          style={{
            left: `${x}%`, top: `${y}%`, width: size, height: size * (i % 2 ? 0.9 : 1.06), margin: -size / 2,
            ...(roll && {
              '--down': `${roll.down + Math.sin(i * 2.4) * 9}deg`,
              '--run': `${CARD_H * 1.5}px`,
              animationDelay: `${(33 - size) * 14 - roll.since}ms`,
            }),
          } as CSSProperties}
        />
      ))}
    </div>
  );
}
