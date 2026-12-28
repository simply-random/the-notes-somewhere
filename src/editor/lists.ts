import { Extension } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';

/**
 * Marker styles for bullet and numbered lists. The style is an attribute of the list node, so it syncs
 * and copies with the list; a list without one uses the default for its depth (• ◦ ▪ and 1. a. i.).
 */
export interface ListStyle {
  id: string;
  label: string;
  /** What the marker looks like, for the menus. */
  sample: string;
}

export const BULLET_STYLES: ListStyle[] = [
  { id: 'disc', label: 'Dot', sample: '•' },
  { id: 'circle', label: 'Circle', sample: '◦' },
  { id: 'square', label: 'Square', sample: '▪' },
  { id: 'dash', label: 'Dash', sample: '–' },
  { id: 'arrow', label: 'Arrow', sample: '➢' },
  { id: 'diamond', label: 'Diamond', sample: '◆' },
  { id: 'star', label: 'Star', sample: '★' },
  { id: 'check', label: 'Tick', sample: '✓' },
];

export const NUMBER_STYLES: ListStyle[] = [
  { id: 'decimal', label: 'Numbers', sample: '1.' },
  { id: 'paren', label: 'Numbers with )', sample: '1)' },
  { id: 'zero', label: 'Two digits', sample: '01.' },
  { id: 'lower-alpha', label: 'Small letters', sample: 'a.' },
  { id: 'upper-alpha', label: 'Capital letters', sample: 'A.' },
  { id: 'lower-roman', label: 'Small Roman numerals', sample: 'i.' },
  { id: 'upper-roman', label: 'Capital Roman numerals', sample: 'I.' },
];

type ListType = 'bulletList' | 'orderedList';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    listStyle: {
      /** Makes the line a list of this type if it isn't one, then sets the style of the innermost list. */
      setListStyle: (type: ListType, style: string | null) => ReturnType;
    };
  }
}

export const ListStyles = Extension.create({
  name: 'listStyles',

  addGlobalAttributes() {
    return [
      {
        types: ['bulletList', 'orderedList'],
        attributes: {
          listStyle: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-list-style'),
            renderHTML: (attrs) => (attrs.listStyle ? { 'data-list-style': attrs.listStyle } : {}),
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setListStyle:
        (type, style) =>
        ({ editor, chain, tr, dispatch }) => {
          if (!editor.isActive(type)) {
            // Not in this kind of list yet: make one, then style it in a second step.
            const c = chain();
            return (type === 'bulletList' ? c.toggleBulletList() : c.toggleOrderedList())
              .command(({ tr: t, dispatch: d }) => styleInnermost(t, type, style, d))
              .run();
          }
          return styleInnermost(tr, type, style, dispatch);
        },
    };
  },
});

// Only the innermost list around the cursor: the outer levels of a nested list keep their own style.
function styleInnermost(
  tr: Transaction,
  type: ListType,
  style: string | null,
  dispatch: ((tr: Transaction) => void) | undefined,
): boolean {
  const $from = tr.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== type) continue;
    if (dispatch) tr.setNodeMarkup($from.before(d), undefined, { ...node.attrs, listStyle: style });
    return true;
  }
  return false;
}
