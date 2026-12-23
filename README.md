<p align="center">
  <img src="web/public/logo.svg" alt="Playmat — five-card fan logo" width="220" />
</p>

# Playmat

A shared virtual table for paper-style Magic: The Gathering. Load a deck, share a
5-letter room code, and push cards around a table that syncs to everyone in the
room. The table is dumb; the players are smart — no rules engine, no accounts,
scale-to-zero AWS backend.

**It's hosted at [playmat.domainellipticlanguage.com](https://playmat.domainellipticlanguage.com) — try it out!**

Powered by [mtg-crucible](https://github.com/domainellipticlanguage/mtg-crucible):
every card face on the table is crucible's `MtgCard` React component, custom
tokens are drawn in-browser by its render engine on every client, and
flip/transform/battle orientations come from its `computeRotations`.

![A Commander game in progress on Playmat](docs/screenshot.jpg)


## Quick start (local, no AWS)

```bash
npm install
npm run dev
```

- Web app: http://localhost:5173 (vite, host-exposed for LAN/phone testing)
- Local backend: http://localhost:8787 — one Node process that serves the room
  API **and speaks the AppSync Events WebSocket protocol verbatim**, so the
  browser client has a single code path for dev and prod. Faithful in-order
  delivery; no artificial faults.
- Everything is same-origin through the vite proxy, so
  `ssh -R 80:localhost:5173 localhost.run` (or any tunnel of :5173) carries the
  whole app for remote/phone testing.

Open two browser windows, create a room in one, join with the code in the other.

## Deploy to AWS

```bash
npm run deploy       # cdk deploy → vite build w/ real endpoints → s3 sync → CF invalidation
node scripts/smoke-aws.mjs   # protocol smoke test against the deployed stack
```

One CDK stack (`Playmat`, us-east-1): AppSync Events API (Lambda authorizer +
IAM), two channel namespaces, two DynamoDB tables (TTL-cleaned), a room Lambda
behind a Function URL, S3 + CloudFront for the SPA. Idle cost ≈ $0; DynamoDB
and AppSync are on-demand.

The JWT signing key is generated on first synth into `infra/.jwt-key`
(gitignored). Keep it; redeploys reuse it so live room tokens survive.

## How sync works (the short version)

- Two channels per room: `/state/{code}` (committed actions; persisted) and
  `/ephemeral/{code}` (cursors + in-flight drags; throttled client-side,
  default 8/s, adjustable in ⚙ prefs; never persisted).
- Transport is at-most-once, unordered. Every state event carries **absolute
  values** and a per-subject sequence number; clients discard stale seqs
  (ties broken deterministically by publisher id). A dropped event is corrected
  by the next event for that subject.
- The `state` namespace's onPublish handler batch-writes each event's subject
  item to the Board table (one item per card/player/subject, 72h TTL) *before*
  fan-out — so join/reconnect is "fetch snapshot, then apply live events",
  never event replay.
- Every physical card gets a guid at import (27 Forests → 27 guids). The
  resolved pool (guid → card data) is broadcast once and persisted; afterwards
  events refer to guids only.
- There is no hidden state. Every card in every zone — hand and library
  included — is a synced `CardState`; a zone is just "the cards whose zone and
  owner match, arranged by `order`" (`web/src/zones.ts`). Clients show hands and
  libraries face down by convention; privacy is the honor system (§7.3 of the
  requirements doc). A shuffle is its author's client publishing new orders.
- "New game" mints a fresh `gameId`; board items from old epochs are filtered
  out of snapshots and client state (no mass deletes needed). Deck re-imports
  mint an `importId` that atomically replaces the player's pool.

## What's implemented

Rooms (create/join/rejoin with reserved seats/spectators for 6th+), decklist
paste + Archidekt URL import (commander inference from `// Commander`, `*CMDR*`,
`[Commander]` category, or manual pick; a clean resolve auto-chooses the deck;
the fetch goes through a small Cloudflare Worker because Archidekt's edge
403s AWS IPs, with a paste-the-export fallback if that ever fails),
saved decks with commander-art thumbnails, Scryfall resolution via
`/cards/collection` (75 cards/request, client-side), opening-hand modal with
London mulligan (keep/mull, bottom the extras), all six zones per player,
drag/multi-select/click-to-tap (shift+click multiselect; Figma-style pan/pinch
table gestures), a hand that behaves like physical cards (drag to reorder,
neighbors part to make room, one card — no ghost doubles), transform & flip &
battle rotations via mtg-crucible (`computeRotations`; battles enter sideways),
face-down/morph, arbitrary card counters + effective P/T, tokens (Scryfall
search, quick picks, custom tokens rendered in-browser by crucible on every
client; copy-as-token gets a proper token frame, and tokens cease to exist when
they leave the battlefield), life ±1/±5, commander damage that ticks life,
poison/energy/experience, shared d6/d20/dN/coin with synced animation,
decorative turn marker + take-turn shortcut (untap-all + draw), scry/surveil/
peek with reorder, search library (auto-shuffle on close), mill (Archidekt-style
submenu, yours or a peer's library), play-with-top-revealed, reveal-from-hand,
teaching mode ("show my hand to the table"), right-click context menus on every
surface (cards, hand, piles, library, battlefield background), per-player
playmats (seat-color pattern, commander art crop, or custom URL), event log,
per-seat table rotation with optional face-all-cards-toward-me, hover card
preview, connectivity status in the player trays + remote cursors, board reset
with confirmation, phone-friendly layout (touch drags on every surface,
tap-to-expand collapsed trays), keyboard shortcuts (D draw, U untap, T tap,
N select all mine — plus hover-targeted: M mills the library under the cursor,
P plays the hovered hand card, shift for face down).

## Testing

```bash
npm test                      # shared parser/protocol units + local-server e2e
npm run test:mobile           # phone-viewport smoke w/ real touch input (needs `npm run dev` up)
node scripts/smoke-aws.mjs    # against the deployed stack
```

The mobile smoke drives headless Chromium at Pixel dimensions and dispatches
CDP touch events, so Chrome runs its real gesture arbitration — a drag that
only works with a mouse fails here.

The e2e test spawns the real local server and drives two WebSocket clients
through join → import → play → tap-by-opponent → snapshot → re-import →
new-game filtering → rejoin → spectator rejection.

## Repo layout

```
shared/        wire protocol, decklist parser, board/snapshot assembly, JWT
web/           React SPA (vite). MtgCard from mtg-crucible renders the cards.
local-server/  dev backend: room API + AppSync Events wire-protocol emulation
infra/         CDK stack, Lambdas (room API, authorizer), APPSYNC_JS handlers
scripts/       deploy.mjs, smoke-aws.mjs, gen-art.mjs (Replicate art)
art/           logo candidates + generated table art
docs/          the original requirements doc
```

## Notable deviations & accepted limitations

- **Channel paths** are `/state/{code}` and `/ephemeral/{code}` (namespace must
  be the first segment in AppSync Events; the doc's `/game/{code}/...` shape
  isn't possible).
- **No hidden information** — hands and library order are broadcast like any
  other zone and only *displayed* face down (deliberate; see §7.3 of the
  requirements doc). Anyone can act on anyone's zones without the owner's
  client being online.
- **DDB is last-writer-wins per subject.** Two players mutating the same card in
  the same instant can briefly disagree in a later snapshot; the next event for
  that card corrects it. Live clients converge via seq + deterministic
  tie-break.
- **Log entries** persist with the board (72h TTL), capped client-side at 500.
- Commander tax is a `tax` counter on the commander card in the command zone
  (double it for the cost bump).

## Realism mode

Game ▾ → Realism mode lets you put drinks, snacks, smokeables, cats and
throwable dice on the table. Turning it on turns it on for the whole room. Drinks
spill, cards get wet or catch fire, and the whole table can be flipped. It's a
joke, and it never touches the game state.

![Realism mode: a bong, a lighter, a joint, an energy drink, pizza and cheese puffs on the table, and a beer bottle lying across the cards](docs/realistic-mode.jpg)

It lives in `web/src/realism/`. Nothing is stored server-side, and the protocol
knows only an opaque `fx` event on the ephemeral channel. Three.js and Rapier
load the first time it's switched on. `node scripts/realism-smoke.mjs` checks it
with two browsers.

Leave an upright glass of ice water still for eleven seconds, then move it.
The ring stays on the felt or cards underneath, splitting at card edges.
A napkin works as a coaster or wipes the ring away afterward.

Under Soft drinks, hover over an upright Club soda spritzer. Pull back the
blue ring around its base, like a ping-pong shot. Pull farther for more range
and release to stop spraying. Drag the bottle
itself to move it. While carrying it, hold **F** to spray and scroll or use
**Q/E** to turn the spout. Right-click to refill. Aim into an open cup with
room in it. For **Gin-Gitaxias**, pour gin and spray club soda into the same
open vessel in either order. Other liquids are fine. Ordinary pours work too, and excess spills onto the table.

A quick sideways flick or sudden stop can slosh liquid over the rim of a
nearly full glass, even when you keep it upright.

Ice water comes with three floating cubes. Drag a cube to pluck it out, or
grab the rim and tip the glass to pour them out. They melt in about three
minutes, or in seconds near a flame. Refilling replaces the ice still inside.
Cats sometimes lap at loose cubes, melting them faster. Hit a cat with the
spritzer and it meows and bolts.
Loose cubes leave a puddle, and wet any card they're sitting on.

Fire marks the table and the playmats. Anything that burns down on them leaves
a scorch, a lighter held to one spot for a few seconds does too, and so does a lit
joint left lying outside an ashtray. Burning spirits singe a wider patch, and an
exploding lighter leaves a blast mark. Cards shield what's under them, though a
lit joint left on a card burns a hole in it. The marks on the table
fade after five minutes and are gone after twenty, or sand them off from the menu.

A soaked card won't burn, but hold a lighter to it and it dries out, warped for
good, and will catch if you keep going. A joint isn't hot enough to dry one.

Under Smokeables, set a joint down gently over an ashtray to rest it in
the grooves, lit end over the tray. Rub it back and forth in there to stub it
out, or right-click the joint or tray. Tip the tray to
scatter ash, then wipe it away with a napkin. The tray also has an Empty
ashtray command.

“Mop up, sand the table, fix the cards” also brings battlefield cards on the
floor back to the rim. Undo reverses those moves together. In either mode,
right-click empty table space to retrieve cards that are entirely off the table.

Pick Marshmallow from Snacks and Pocket knife from Miscellaneous. Drag the
knife tip through one or two marshmallows. Set the knife down and hold a
lighter near the marshmallows, or carry them over a fire. They puff up,
brown, then catch and ooze if left too long. Shake a burning marshmallow
or its knife quickly back and forth to put it out. Drag a marshmallow off
by hand or right-click the knife to slide both off.

Toasting a marshmallow unlocks Sausage in Snacks. Push the knife tip in
slowly to skewer a link, or swipe quickly across it with an empty blade
to cut four coins. Both gestures work raw or cooked. A marshmallow fits
on the blade alongside a sausage.

Pour red wine or beer over a raw link for a different glaze. Cook the
link or individual coins over a flame until you hear a pop and see a puff
of steam. Leave a link over the heat longer and the casing splits and
spits grease. Keep going and it catches fire.

Right-click a sausage coin to flip it or pull back its ring to play
quarters. Click the ring to switch between a lob and a bounce. For Food
Fight, bounce one off the table into a red Solo cup.

Eating a pretzel now unlocks pizza. Dip a tortilla chip in queso to unlock
potato chips. If one breaks in the dip, you can fish out the loose half
or tip the cup to spill it.

A bowl or a bong runs out after a few hits. Right-click to pack it again, or do it
properly (the menus don't mention this): drop loose bud on a grinder, and what
comes out on the bowl.

A glancing knife stroke can scratch a lighter. A deeper cut or another pass can send it
skittering across the table. The escaping jet can catch fire independently of
the case. Cutting a hot lighter can set it off early. An empty one can't go off,
but held in a flame the plastic catches, and slowly shrivels up.

With the dev servers running, `node scripts/realism-smoke.mjs --heat` checks
the heat interactions in two browsers. Run `node scripts/realism-smoke.mjs --physics`
to check cube dragging, tipping, placement, drift and stacking. Use
`node scripts/realism-smoke.mjs --roast` for skewering and roasting. Use
`node scripts/realism-smoke.mjs --tray` for the ashtray and card cleanup.
Use `node scripts/realism-smoke.mjs --scorch` for scorch marks and ice puddles.

`SHOT=/tmp/props.png node scripts/props-bench.mjs`
renders an eight-prop sample and reports draw calls, triangles and median
frame time including a synchronous pixel readback. Compare runs on the same
machine. This measures the models alone, without game physics or UI.
