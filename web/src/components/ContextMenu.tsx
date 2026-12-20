import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { installTouchMenus, isSheet } from '../touchMenus';
import { useUI, type CtxMenuItem } from '../uiStore';

/** One host at the app root; open via useUI.openCtxMenu. */
export function ContextMenuHost() {
  const menu = useUI((s) => s.ctxMenu);
  const close = () => useUI.getState().openCtxMenu(null);
  // On a sheet, the submenu that has taken the menu's place.
  const [inside, setInside] = useState<{ menu: typeof menu; item: CtxMenuItem } | null>(null);

  useEffect(installTouchMenus, []);

  // Menus with headings are too big to guess at: measure, and keep it on screen.
  const box = useRef<HTMLDivElement>(null);
  const flat = !!menu?.items.some((i) => i.head);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !menu || !flat) return;
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 8))}px`;
  }, [menu, flat]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.ctx-menu, .ctx-backdrop')) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  if (!menu) return null;

  const pick = (item: CtxMenuItem) => () => {
    if (!item.keepOpen) close();
    item.action?.();
  };

  if (isSheet()) {
    const sub = inside?.menu === menu ? inside.item : null;
    return (
      <>
        <div className="ctx-backdrop" onClick={close} />
        {/* Keyed, so that each page starts at its top. */}
        <div key={sub?.label ?? ''} className={`ctx-menu${sub ? '' : ' sheet-in'}${flat && !sub ? ' flat' : ''}`}>
          {sub && (
            <div className="item back" onClick={() => setInside(null)}>
              <span className="sub-arrow">◂</span>
              {sub.label}
            </div>
          )}
          {(sub?.children ?? menu.items).map((item, i) =>
            item.sep ? (
              <div key={i} className="sep" />
            ) : item.head ? (
              <div key={i} className="head">{item.label}</div>
            ) : (
              <div
                key={i}
                className={`item${item.children ? ' has-sub' : ''}${item.cell ? ' cell' : ''}`}
                onClick={item.children ? () => setInside({ menu, item }) : pick(item)}
              >
                {item.label}
                {item.children && <span className="sub-arrow">▸</span>}
              </div>
            )
          )}
        </div>
      </>
    );
  }

  const x = Math.min(menu.x, window.innerWidth - 200);
  const y = Math.max(4, Math.min(menu.y, window.innerHeight - menu.items.length * 30 - 20));
  // Flyouts open down and to the right by default; low on the screen (pile
  // menus live at the bottom edge) or at its right they'd clip.
  const subStyle: React.CSSProperties = {
    ...(y > window.innerHeight * 0.55 && { top: 'auto', bottom: -5 }),
    ...(x > window.innerWidth - 480 && { left: 'auto', right: 'calc(100% - 6px)' }),
  };
  return (
    <div ref={box} className={`ctx-menu fade-pop${flat ? ' flat' : ''}`} style={{ left: x, top: y }}>
      {menu.items.map((item, i) => (
        <Fragment key={i}>
          {item.sep ? (
            <div className="sep" />
          ) : item.head ? (
            <div className="head">{item.label}</div>
          ) : item.children ? (
            // Flyout submenu, opened by CSS :hover on the parent row.
            <div className="item has-sub">
              {item.label}
              <span className="sub-arrow">▸</span>
              <div className="ctx-menu sub" style={subStyle}>
                {item.children.map((c, j) => (
                  <div key={j} className="item" onClick={pick(c)}>
                    {c.label}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className={`item${item.cell ? ' cell' : ''}`} onClick={pick(item)}>
              {item.label}
            </div>
          )}
        </Fragment>
      ))}
    </div>
  );
}
