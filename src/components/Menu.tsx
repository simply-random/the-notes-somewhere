import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

export interface MenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A keyboard shortcut shown on the right. */
  hint?: string;
  /** A line above this item. */
  sep?: boolean;
  /** A submenu, opened by pointing at the item (or the right arrow key). */
  children?: MenuItem[];
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  /** A row of buttons above the items (text formatting in a text box's menu). */
  bar?: ReactNode;
}

/** Closes a popup on a click outside it or on Escape. */
function useDismiss(ref: RefObject<HTMLDivElement | null>, onClose: () => void, ignoreColorPicker = false) {
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      // The arrow keys go into the menu (it opens without taking the focus from a text box).
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !ref.current?.contains(document.activeElement)) {
        const items = ref.current?.querySelectorAll<HTMLButtonElement>('.menu-items > button:not(:disabled)');
        if (!items?.length) return;
        e.preventDefault();
        e.stopPropagation();
        items[e.key === 'ArrowDown' ? 0 : items.length - 1].focus();
      }
    };
    const onBlur = () => {
      if (ignoreColorPicker && ref.current?.contains(document.activeElement) && document.activeElement?.matches('input[type="color"]')) return;
      onClose();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    // The window losing focus or changing size closes it too.
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onClose);
    // Scrolling the page by hand closes it (not scrolls caused by focus, which happen as it opens).
    const wheel = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    window.addEventListener('wheel', wheel, { passive: true });
    window.addEventListener('touchmove', wheel, { passive: true });
    return () => {
      window.removeEventListener('wheel', wheel);
      window.removeEventListener('touchmove', wheel);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onClose);
    };
  }, [ref, onClose, ignoreColorPicker]);
}

/** Keeps a popup inside the window: moved left or up when it would run off an edge. */
function useFit(ref: RefObject<HTMLDivElement | null>, x: number, y: number, flipFrom?: number) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let left = x;
    if (left + width > window.innerWidth - 6) left = flipFrom !== undefined ? flipFrom - width : window.innerWidth - width - 6;
    const top = Math.min(y, window.innerHeight - height - 6);
    el.style.left = `${Math.max(6, left)}px`;
    el.style.top = `${Math.max(6, top)}px`;
  }, [ref, x, y, flipFrom]);
}

/** Up / Down move between the items, Home / End go to the first and last. */
function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > .menu-items > button:not(:disabled)')];
  if (!items.length) return;
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  let next = -1;
  if (e.key === 'ArrowDown') next = (i + 1) % items.length;
  else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = items.length - 1;
  if (next < 0) return;
  e.preventDefault();
  e.stopPropagation();
  items[next].focus();
}

function MenuList({
  items,
  x,
  y,
  flipFrom,
  bar,
  onClose,
  onBack,
  focusFirst,
}: {
  items: MenuItem[];
  x: number;
  y: number;
  flipFrom?: number;
  bar?: ReactNode;
  onClose: () => void;
  /** Submenus: Left / Escape go back to the parent menu. */
  onBack?: () => void;
  /** Opened from the keyboard: starts on its first item. */
  focusFirst?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFit(ref, x, y, flipFrom);
  const [open, setOpen] = useState<{ index: number; x: number; y: number; flip: number; focus: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // A submenu opened from the keyboard starts on its first item.
  useEffect(() => {
    if (focusFirst) ref.current?.querySelector<HTMLButtonElement>('.menu-items > button:not(:disabled)')?.focus();
  }, [focusFirst]);

  const openSub = (index: number, el: HTMLElement, focus: boolean) => {
    const r = el.getBoundingClientRect();
    setOpen({ index, x: r.right + 2, y: r.top - 5, flip: r.left - 2, focus });
  };

  // The submenu is a sibling, not a child: the menu's pop-in transform would move a fixed child.
  return (
    <>
    <div
      className={`menu ${onBack ? 'submenu' : ''}`}
      ref={ref}
      style={{ left: x, top: y }}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (onBack && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
          e.preventDefault();
          e.stopPropagation();
          onBack();
          return;
        }
        moveFocus(e);
      }}
    >
      {bar && (
        <div className="menu-bar" onClick={onClose}>
          {bar}
        </div>
      )}
      <div className="menu-items">
        {items.map((it, i) => (
          <button
            key={it.label}
            role="menuitem"
            className={`${it.danger ? 'danger' : ''} ${it.sep ? 'sep' : ''} ${it.children ? 'has-sub' : ''} ${open?.index === i ? 'open' : ''}`}
            disabled={it.disabled}
            // A click keeps the focus where it was (a text box keeps its selection for Cut and Copy).
            onMouseDown={(e) => e.preventDefault()}
            aria-haspopup={it.children ? 'menu' : undefined}
            aria-expanded={it.children ? open?.index === i : undefined}
            onPointerEnter={(e) => {
              clearTimeout(timer.current);
              const el = e.currentTarget;
              if (it.children) timer.current = setTimeout(() => openSub(i, el, false), 120);
              else if (open) timer.current = setTimeout(() => setOpen(null), 200);
            }}
            onKeyDown={(e) => {
              if (it.children && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                e.stopPropagation();
                openSub(i, e.currentTarget, true);
              }
            }}
            onClick={(e) => {
              if (it.children) {
                openSub(i, e.currentTarget, false);
                return;
              }
              onClose();
              it.onClick?.();
            }}
          >
            <span className="menu-label">{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
            {it.children && <span className="menu-arrow">›</span>}
          </button>
        ))}
      </div>
    </div>
      {open && items[open.index]?.children && (
        <MenuList
          key={open.index}
          items={items[open.index].children!}
          x={open.x}
          y={open.y}
          flipFrom={open.flip}
          onClose={onClose}
          focusFirst={open.focus}
          onBack={() => {
            const btn = ref.current?.querySelectorAll<HTMLButtonElement>('.menu-items > button')[open.index];
            setOpen(null);
            btn?.focus();
          }}
        />
      )}
    </>
  );
}

/** A menu of actions at a screen point (right-click, or a ⋯ button), with optional submenus. */
export function Menu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  return (
    <div ref={ref} className="menu-host">
      <MenuList items={menu.items} x={menu.x} y={menu.y} bar={menu.bar} onClose={onClose} />
    </div>
  );
}

/** Text that turns into an input while renaming (double-click, or `editing` from a menu). */
export function EditableLabel({
  value,
  placeholder,
  editing,
  onEditingChange,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  onCommit: (value: string) => void;
}) {
  if (!editing) {
    return (
      <span className={`label ${value ? '' : 'muted'}`} onDoubleClick={() => onEditingChange(true)}>
        {value || placeholder}
      </span>
    );
  }
  return <LabelInput value={value} onEditingChange={onEditingChange} onCommit={onCommit} />;
}

/** Mounted only while renaming, so the draft starts from the current name. */
function LabelInput({
  value,
  onEditingChange,
  onCommit,
}: {
  value: string;
  onEditingChange: (editing: boolean) => void;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const doneRef = useRef(false);
  const done = (save: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (save && draft.trim() !== value) onCommit(draft.trim());
    onEditingChange(false);
  };
  return (
    <input
      className="label-input"
      autoFocus
      value={draft}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => done(true)}
      onKeyDown={(e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(true);
        if (e.key === 'Escape') done(false);
      }}
    />
  );
}

/** Colour choices at a screen point: the palette, plus the system picker for any other colour. */
export function ColorMenu({
  x,
  y,
  colors,
  current,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  colors: string[];
  current?: string;
  onPick: (color: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose, true);
  const hex = current && /^#[0-9a-f]{6}$/i.test(current) ? current : '#4a63c9';
  return (
    <div
      className="menu color-menu"
      ref={ref}
      style={{ left: Math.max(6, Math.min(x, window.innerWidth - 220)), top: Math.max(6, Math.min(y, window.innerHeight - 170)) }}
      role="dialog"
      aria-label="Colour"
    >
      <div className="color-grid">
        {colors.map((c) => (
          <button
            key={c}
            className={`sw ${current?.toLowerCase() === c.toLowerCase() ? 'on' : ''}`}
            style={{ background: c }}
            title={c}
            aria-label={c}
            onClick={() => {
              onPick(c);
              onClose();
            }}
          />
        ))}
      </div>
      <label className="color-other">
        <input type="color" value={hex} onChange={(e) => onPick(e.target.value)} />
        Other colour…
      </label>
    </div>
  );
}
