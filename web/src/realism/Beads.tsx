import { useMemo, type CSSProperties } from 'react';
import { CARD_H, CARD_W } from '../view';
import { dryingSince, useRealism } from './sync';

/** Across, down (% of the card) and how big (px). Big ones let go first. */
const BEADS = [
  [22, 14, 25], [75, 40, 33], [32, 67, 23], [66, 82, 28], [34, 21, 9], [84, 48, 11],
  [15, 51, 12], [52, 57, 8], [58, 90, 9], [83, 11, 10], [13, 89, 14], [49, 33, 13],
] as const;
const LONGEST_MS = 1300;

/** Off the nearest edge, more or less: seen from above, there's no down. */
function runOff(x: number, y: number, size: number, i: number): CSSProperties {
  const [dx, dy] = [((x - 50) / 100) * CARD_W, ((y - 50) / 100) * CARD_H];
  const across = CARD_W / 2 - Math.abs(dx) < CARD_H / 2 - Math.abs(dy);
  const far = (across ? CARD_W / 2 - Math.abs(dx) : CARD_H / 2 - Math.abs(dy)) + size;
  const a = (across ? (dx < 0 ? Math.PI : 0) : ((dy < 0 ? -1 : 1) * Math.PI) / 2) + Math.sin(i * 2.4) * 0.35;
  const ms = 380 + far * 3 + ((i * 37) % 11) * 12;
  return { '--x': `${Math.round(Math.cos(a) * far * 1.1)}px`, '--y': `${Math.round(Math.sin(a) * far * 1.1)}px`, animationDuration: `${Math.round(ms)}ms` } as CSSProperties;
}

/** What's standing on each wet card. Every screen works this out for itself:
 * it's only looks, and they all see the same card get picked up. Kept out here
 * because a card is mounted afresh when it's picked up. */
const standing = new Map<string, { wet: number; tint: number; side: string | null; rolledAt: number }>();

/** Drops standing on a wet card, the color of whatever wet it, until it's
 * picked up or turned over. Then they run off, and leave it merely soggy. */
export function Beads({ guid, side, lifted }: {
  guid: string;
  side: string | null;
  lifted: boolean;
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
  const roll = useMemo(() => rolledAt && { since: Date.now() - rolledAt }, [rolledAt]);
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
              ...runOff(x, y, size, i),
              animationDelay: `${(33 - size) * 9 - roll.since}ms`,
            }),
          } as CSSProperties}
        />
      ))}
    </div>
  );
}
