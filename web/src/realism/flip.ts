/**
 * (╯°□°)╯︵ ┻━┻ — the DOM's half: the table goes over, and a fresh one lands
 * with the game exactly as it was. Nothing here touches the game's state.
 */
export const GONE_MS = 1900;
export const FLIP_MS = 2700;

export function flipWorld(host: HTMLElement): void {
  const world = host.querySelector<HTMLElement>(':scope > .world');
  if (!world || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const { clientWidth: w, clientHeight: h } = host;
  const at = (y: number, z: number, deg: number) =>
    `translate(${w / 2}px, ${h / 2}px) perspective(${h * 1.6}px) translate3d(0px, ${y}px, ${z}px) rotateX(${deg}deg) translate(${-w / 2}px, ${-h / 2}px) ${world.style.transform}`;
  world.animate(
    [
      { offset: 0, transform: at(0, 0, 0), filter: 'brightness(1)', easing: 'cubic-bezier(0.5, 0, 0.8, 0.6)' },
      { offset: 0.13, transform: at(-h * 0.05, h * 0.1, 62), filter: 'brightness(1)', easing: 'linear' },
      // Its underside.
      { offset: 0.2, transform: at(-h * 0.4, h * 0.15, 118), filter: 'brightness(0.2)', easing: 'linear' },
      { offset: 0.4, transform: at(-h * 2.6, -h * 0.3, 235), filter: 'brightness(0.2)', easing: 'step-end' },
      { offset: 0.56, transform: at(0, h * 1.2, 0), filter: 'brightness(1)', easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)' },
      { offset: 0.7, transform: at(0, 0, 0), filter: 'brightness(1)', easing: 'ease-out' },
      { offset: 0.76, transform: at(0, h * 0.03, 0), filter: 'brightness(1)', easing: 'ease-in' },
      { offset: 0.82, transform: at(0, 0, 0), filter: 'brightness(1)' },
      { offset: 1, transform: at(0, 0, 0), filter: 'brightness(1)' },
    ],
    { duration: FLIP_MS }
  );
  for (const el of [...world.querySelectorAll<HTMLElement>('.tcard, .tdie')].slice(0, 150)) {
    const rest = el.style.transform;
    const s = (k: number) => (Math.random() - 0.5) * k;
    const out = `translate(${s(2600)}px, ${s(2600)}px) ${rest} rotate(${s(900)}deg)`;
    const still = `translate(0px, 0px) ${rest} rotate(0deg)`;
    el.animate(
      [
        { offset: 0, transform: still, easing: 'ease-in' },
        { offset: 0.4, transform: out, easing: 'step-end' },
        { offset: 0.7, transform: `translate(${s(700)}px, ${s(700)}px) ${rest} rotate(${s(160)}deg)`, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
        { offset: 1, transform: still },
      ],
      { duration: FLIP_MS }
    );
  }
}
