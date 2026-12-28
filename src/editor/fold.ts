import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

/**
 * Collapsible headings: the ▸ before a heading hides everything under it, up to the next heading of the
 * same or a higher level. Folding is saved with the page (the heading's `collapsed`), so it syncs; in a
 * read-only box it is only for this view.
 */

const key = new PluginKey<Set<number>>('fold');

function decorations(doc: PMNode, local: Set<number>): DecorationSet {
  const decos: Decoration[] = [];
  let hideBelow = Infinity;
  doc.forEach((node, pos, index) => {
    const isHeading = node.type.name === 'heading';
    const level = isHeading ? Number(node.attrs.level) : Infinity;
    if (isHeading && level <= hideBelow) hideBelow = Infinity;
    if (hideBelow !== Infinity) {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'folded-away' }));
      return;
    }
    if (!isHeading) return;
    const folded = !!node.attrs.collapsed !== local.has(index);
    if (folded) {
      hideBelow = level;
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-folded' }));
    }
    decos.push(
      Decoration.widget(
        pos + 1,
        (view, getPos) => {
          const b = document.createElement('button');
          b.className = `fold-btn ${folded ? 'folded' : ''}`;
          b.type = 'button';
          b.contentEditable = 'false';
          b.title = folded ? 'Show what is under this heading' : 'Hide what is under this heading';
          b.setAttribute('aria-expanded', String(!folded));
          b.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const p = typeof getPos === 'function' ? getPos() : undefined;
            if (p === undefined) return;
            const hPos = p - 1;
            const cur = view.state.doc.nodeAt(hPos);
            if (!cur || cur.type.name !== 'heading') return;
            if (view.editable) view.dispatch(view.state.tr.setNodeAttribute(hPos, 'collapsed', !cur.attrs.collapsed));
            else view.dispatch(view.state.tr.setMeta(key, index));
          });
          return b;
        },
        { side: -1, key: `fold-${index}-${folded}`, ignoreSelection: true },
      ),
    );
  });
  return DecorationSet.create(doc, decos);
}

export const FoldHeadings = Extension.create({
  name: 'foldHeadings',
  addGlobalAttributes() {
    return [
      {
        types: ['heading'],
        attributes: {
          collapsed: {
            default: false,
            keepOnSplit: false,
            parseHTML: (el) => el.getAttribute('data-collapsed') === 'true',
            renderHTML: (attrs) => (attrs.collapsed ? { 'data-collapsed': 'true' } : {}),
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<Set<number>>({
        key,
        state: {
          init: () => new Set(),
          apply(tr, set) {
            const i = tr.getMeta(key) as number | undefined;
            if (i === undefined) return set;
            const next = new Set(set);
            if (next.has(i)) next.delete(i);
            else next.add(i);
            return next;
          },
        },
        props: {
          decorations: (state) => decorations(state.doc, key.getState(state) ?? new Set()),
        },
      }),
    ];
  },
});
