import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, type CSSProperties, type RefObject } from 'react';
import type { CardState } from '@playmat/shared';
import { useGame } from '../store';
import { CARD_H, CARD_W, TABLE, type ViewTransform } from '../view';
import { CARVE_PX, CUT_LAYERS, drawCuts, joined, setCarveCanvas, slit } from './carve';
import { showBuzz } from './buzz';
import type { Engine } from './engine';
import { drawRings } from './rings';
import { ageOf, cardBurns, drawScorches, scorchLeft } from './scorch';
import { engineHooks, onFloor, useRealism, dryingSince, type Ring, type Scorch } from './sync';
import { animateFling } from './throw';
import { flipWorld } from './flip';

/** Is realism mode on here: at this table, and not hidden by me? */
export function useRunning(): boolean {
  const on = useRealism((s) => s.mode !== 'off' && !s.unavailable);
  const hidden = useGame((s) => s.prefs.hideRealism);
  return on && !hidden;
}

/** The props, over the table. Loads its libraries the first time it's needed. */
export function RealismLayer({ viewport, view }: { viewport: RefObject<HTMLDivElement>; view: ViewTransform }) {
  const running = useRunning();
  // A new seat (or spectating) means new hands.
  const who = useGame((s) => `${s.session?.roomCode}:${s.session?.playerId}:${s.session?.seat}`);
  const canvas = useRef<HTMLCanvasElement>(null);
  const trail = useRef<HTMLCanvasElement>(null);
  const haze = useRef<HTMLDivElement>(null);
  const buzz = useRef<SVGFilterElement>(null);
  const engine = useRef<Engine | null>(null);
  const viewNow = useRef(view);
  viewNow.current = view;

  useEffect(() => {
    const host = viewport.current;
    if (!running || !host || !canvas.current) return;
    const el = canvas.current;
    let gone = false;
    let ro: ResizeObserver | null = null;
    void import('./engine')
      .then(({ Engine }) => (gone ? null : Engine.create(host, el)))
      .then((e) => {
        if (!e) return;
        if (gone) return e.dispose();
        engine.current = e;
        const launch = engineHooks.flip;
        engineHooks.flip = (mine) => {
          flipWorld(host);
          launch?.(mine);
        };
        const slide = engineHooks.fling;
        engineHooks.fling = (f, mine) => {
          animateFling(host, f);
          slide?.(f, mine);
        };
        const fit = () => {
          e.resize(host.clientWidth, host.clientHeight);
          e.setView(viewNow.current);
        };
        fit();
        ro = new ResizeObserver(fit);
        ro.observe(host);
      })
      .catch((err) => {
        console.error('[realism]', err);
        useRealism.setState({ unavailable: 'this browser can’t draw it' });
      });
    return () => {
      gone = true;
      ro?.disconnect();
      engine.current?.dispose();
      engine.current = null;
    };
  }, [running, who, viewport]);

  useEffect(() => {
    if (running && viewport.current) return showBuzz(viewport.current, buzz.current!, haze.current!, canvas.current!, trail.current!);
  }, [running, who, viewport]);

  // Before paint, so the props and the table under them move as one.
  useLayoutEffect(() => engine.current?.setView(view), [view]);

  if (!running) return null;
  return (
    <>
      {/* A canvas can't be given a second WebGL context once its first is gone. */}
      <canvas ref={trail} className="realism-trail" />
      <canvas key={who} ref={canvas} className="realism-canvas" />
      <div ref={haze} className="buzz-haze" />
      {/* What a soaking does to a card's shape (.soaked in styles.css). */}
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
        {/* CSS can't animate a filter's insides, so there's one for each step of the way. */}
        {Array.from({ length: 10 }, (_, i) => (
          <filter key={i} id={`soggy-${i + 1}`} x="-0.06" y="-0.06" width="1.12" height="1.12" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.011 0.015" numOctaves={2} seed={8} />
            <feDisplacementMap in="SourceGraphic" scale={i + 1} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        ))}
        {/* A few drinks: the table swims, blurs, and there are two of it (buzz.ts). */}
        <filter id="buzz" ref={buzz} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.0035 0.005" numOctaves={1} seed={3} result="swell" />
          <feDisplacementMap in="SourceGraphic" in2="swell" scale={0} xChannelSelector="R" yChannelSelector="G" />
          <feGaussianBlur stdDeviation={0} result="one" />
          <feOffset dx={0} dy={0} result="two" />
          <feComposite in="one" in2="two" operator="arithmetic" k1={0} k2={1} k3={0} k4={0} />
        </filter>
      </svg>
    </>
  );
}

/** Rings left by cold drinks. On the table, so under the cards. */
export function TableRings() {
  const running = useRunning();
  const all = useRealism((s) => s.rings);
  const rings = useMemo(() => all.filter(r => !r.on), [all]);
  const ref = useRef<HTMLCanvasElement>(null);
  const shown = running && rings.length > 0;
  useLayoutEffect(() => {
    if (shown && ref.current) drawRings(ref.current, rings);
  }, [shown, rings]);
  return shown ? <canvas ref={ref} className="carved-table ringed-table" width={CARVE_PX} height={CARVE_PX} style={{ width: TABLE, height: TABLE }} /> : null;
}

export function CardRings({ guid, side }: { guid: string; side: string }) {
  const marks = useRealism(s => s.rings.some(r => r.on === guid && r.side === side)
    ? JSON.stringify(s.rings.filter(r => r.on === guid && r.side === side)) : '');
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (marks && ref.current) drawRings(ref.current, JSON.parse(marks) as Ring[], true);
  }, [marks]);
  return marks ? <canvas ref={ref} className="card-cuts card-rings" width={CARD_W} height={CARD_H} /> : null;
}

/** Where things have burned. Under the knife marks, which go deeper. */
export function TableScorches() {
  const running = useRunning();
  const all = useRealism((s) => s.scorches);
  const scorches = useMemo(() => all.filter((s) => !s.on), [all]);
  const seats = useGame((s) => s.players.map((p) => p.seat).sort().join());
  const ref = useRef<HTMLCanvasElement>(null);
  const [aged, age] = useReducer((n: number) => n + 1, 0);
  const shown = running && scorches.some((s) => scorchLeft(ageOf(s)) > 0);
  useEffect(() => {
    if (!shown) return;
    const timer = setInterval(age, 20_000);
    return () => clearInterval(timer);
  }, [shown]);
  useLayoutEffect(() => {
    if (shown && ref.current) drawScorches(ref.current, scorches, seats ? seats.split(',').map(Number) : [], age);
  }, [shown, scorches, seats, aged]);
  return shown ? <canvas ref={ref} className="carved-table scorched-table" width={CARVE_PX} height={CARVE_PX} style={{ width: TABLE, height: TABLE }} /> : null;
}

/** Scratches in the wood and the mats. Sits inside the world, under the cards. */
export function CarvedTable() {
  const running = useRunning();
  const cuts = useRealism((s) => s.cuts);
  const seats = useGame((s) => s.players.map((p) => p.seat).sort().join());
  const knife = useRealism((s) => s.knifeOut);
  const shown = running && (knife || cuts.some((c) => !c.on));
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    setCarveCanvas(ref.current);
    return () => setCarveCanvas(null);
  }, [shown]);
  useLayoutEffect(() => {
    if (shown) drawCuts(cuts, seats ? seats.split(',').map(Number) : []);
  }, [shown, cuts, seats]);
  return shown ? <canvas ref={ref} className="carved-table" width={CARVE_PX} height={CARVE_PX} style={{ width: TABLE, height: TABLE }} /> : null;
}

/** What a knife has done to a card: the print parts, and the white core shows. */
export function CardCuts({ guid, side }: { guid: string; side: string }) {
  const running = useRunning();
  const all = useRealism((s) => s.cuts);
  const mine = all.filter((c) => c.on === guid);
  // Drawing a slit takes some working out; a card is rendered often.
  const key = mine.map((c) => c.id).join();
  const layers = useMemo(() => {
    const here = joined(mine.filter((c) => c.side === side));
    // From the other side it's the same cut in a mirror, only not as open.
    const through = joined(mine.filter((c) => c.side !== side)).map((pts) => pts.map((v, i) => (i % 2 ? v : CARD_W - v)));
    return CUT_LAYERS.map(([name, wide, rough]) => [
      name, here.map((pts) => slit(pts, wide, rough)).join(''), through.map((pts) => slit(pts, wide * 0.5, rough)).join(''),
    ]);
  }, [key, side]);
  if (!running || !mine.length) return null;
  return (
    <svg className="card-cuts" viewBox={`0 0 ${CARD_W} ${CARD_H}`}>
      {layers.map(([k, d, through]) => (
        <g key={k} className={k}>
          <path className="through" d={through} />
          <path d={d} />
          <path className="live" />
        </g>
      ))}
    </svg>
  );
}

/** Where something smoldered on a card. The holes are real ones: the style goes
 * on the card's frame, and what's under it shows. */
export function useCardBurns(guid: string, side: string): { style?: CSSProperties; burns: JSX.Element | null } {
  const running = useRunning();
  // As text, so that only the card that's burning is drawn again.
  const marks = useRealism((s) => (s.scorches.some((c) => c.on === guid) ? JSON.stringify(s.scorches.filter((c) => c.on === guid)) : ''));
  return useMemo(() => {
    if (!running || !marks) return { burns: null };
    const { brown, rims, mask } = cardBurns(JSON.parse(marks) as Scorch[], side);
    return {
      style: mask ? { maskImage: mask, maskSize: 'calc(100% + 48px) calc(100% + 48px)', maskPosition: '-24px -24px', maskRepeat: 'no-repeat', maskClip: 'no-clip' } : undefined,
      burns: (
        <svg className="card-cuts card-burns" viewBox={`0 0 ${CARD_W} ${CARD_H}`}>
          {brown.map(({ x, y, r, heat }, i) => <circle key={i} cx={x} cy={y} r={r} opacity={0.35 + 0.65 * heat} />)}
          <path className="soot" d={rims} />
          <path className="rim" d={rims} />
        </svg>
      ),
    };
  }, [running, marks, side]);
}

/** CSS classes for what has befallen a card: ' soaked', ' dusty', ' on-floor'. */
export function useCardMishaps(card: CardState): string {
  const full = useRealism((s) => s.mode === 'on' && !s.unavailable);
  const stains = useRealism((s) => s.stains[card.guid]);
  const fire = useRealism((s) => s.fires[card.guid]);
  const hidden = useGame((s) => s.prefs.hideRealism);
  if (!full || hidden) return '';
  return ` sleeved${stains?.wet ? (stains.parched ? ' soaked parched' : ' soaked') : dryingSince(card.guid) ? ' soaked drying' : ''}${stains?.dust ? ' dusty' : ''}${stains?.burnt ? ' burnt' : fire ? ' burning' : ''}${onFloor(card) ? ' on-floor' : ''}`;
}
