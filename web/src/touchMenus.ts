/**
 * Menus under a finger. On a phone every menu is a sheet at the bottom of the
 * screen (styles.css has the same query): ours, and crucible's card menu.
 */
export const SHEET = '(pointer: coarse), (max-width: 700px)';
export const isSheet = (): boolean => window.matchMedia(SHEET).matches;

const LONG_PRESS_MS = 500;
const MENUS = '.ctx-menu, .ctx-backdrop, .mtg-card-menu';

/**
 * What the platform leaves out, for touches anywhere on the page:
 *  - Holding still opens an element's right-click menu. Android does that by
 *    itself; iOS never does. (The battlefield has its own version, where a
 *    held finger can also start a marquee.)
 *  - The tap that opened a menu, or closed one, does nothing else. A sheet
 *    comes up right under the finger, which would pick whatever is there.
 */
export function installTouchMenus(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  type Press = { target: Element; id: number; x: number; y: number; opened: boolean };
  let press: Press | null = null;
  let touching = false;
  let inMenu = false;
  let swallow = false;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const down = (e: PointerEvent) => {
    if (!e.isTrusted) return;
    clearTimeout(timer);
    press = null;
    swallow = false;
    touching = e.pointerType === 'touch';
    const target = e.target as Element;
    inMenu = !!target.closest?.(MENUS);
    if (!touching) return;
    if (!inMenu && isSheet() && document.querySelector('.mtg-card-menu')) {
      // Tapped outside a card's menu: that only puts the menu away.
      stop(e);
      swallow = true;
      document.dispatchEvent(new PointerEvent('pointerdown'));
      return;
    }
    if (inMenu || !e.isPrimary || target.closest('.battlefield-viewport, input, textarea, select')) return;
    const p: Press = { target, id: e.pointerId, x: e.clientX, y: e.clientY, opened: false };
    press = p;
    timer = setTimeout(() => {
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y });
      p.target.dispatchEvent(ev);
      if (!ev.defaultPrevented) return; // no menu here
      p.opened = swallow = true;
      navigator.vibrate?.(15);
      // It was a press, not the start of a drag.
      p.target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: p.id, pointerType: 'touch' }));
    }, LONG_PRESS_MS);
  };
  const move = (e: PointerEvent) => {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) clearTimeout(timer);
  };
  const up = (e: PointerEvent) => {
    if (e.isTrusted) clearTimeout(timer);
  };
  const menu = (e: MouseEvent) => {
    if (!e.isTrusted) return;
    clearTimeout(timer);
    // Android, a moment after us.
    if (press?.opened) stop(e);
  };
  const click = (e: MouseEvent) => {
    if (!e.isTrusted || !touching) return;
    if (swallow || (!inMenu && (e.target as Element).closest?.(MENUS))) stop(e);
    swallow = false;
  };

  const on: [string, (e: never) => void][] = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['contextmenu', menu], ['click', click]];
  for (const [name, fn] of on) window.addEventListener(name, fn as EventListener, true);
  return () => {
    clearTimeout(timer);
    for (const [name, fn] of on) window.removeEventListener(name, fn as EventListener, true);
  };
}
