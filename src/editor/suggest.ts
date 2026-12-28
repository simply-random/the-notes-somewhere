import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { Suggestion, type SuggestionProps } from '@tiptap/suggestion';
import { createStore } from '../store/hooks';
import { livePages, pathOf } from '../store/library';
import { SLASH_ITEMS, type SlashItem } from './slash';

/**
 * Two pop-up pickers inside text boxes, both drawn by <SuggestMenu> from this store:
 * - "/" at the start of a line or after a space: a menu of blocks and commands.
 * - "[[": link to another page by typing part of its title.
 */

export interface SuggestEntry {
  id: string;
  label: string;
  icon?: string;
  hint?: string;
}

export interface SuggestState {
  kind: 'slash' | 'page';
  entries: SuggestEntry[];
  index: number;
  rect: DOMRect | null;
  pick: (index: number) => void;
}

export const suggestStore = createStore<SuggestState | null>(null);

function move(delta: number): void {
  const s = suggestStore.get();
  if (!s || !s.entries.length) return;
  suggestStore.set({ ...s, index: (s.index + delta + s.entries.length) % s.entries.length });
}

/** Render callbacks shared by both pickers: the store drives the React menu. */
function renderer<I>(kind: SuggestState['kind'], toEntry: (item: I) => SuggestEntry) {
  return () => {
    let current: SuggestionProps<I, I> | null = null;
    const show = (props: SuggestionProps<I, I>) => {
      current = props;
      const prev = suggestStore.get();
      const entries = props.items.map(toEntry);
      suggestStore.set({
        kind,
        entries,
        index: prev && prev.kind === kind ? Math.min(prev.index, Math.max(0, entries.length - 1)) : 0,
        rect: props.clientRect?.() ?? null,
        pick: (i) => {
          const item = current?.items[i];
          if (item) current?.command(item);
        },
      });
    };
    return {
      onStart: show,
      onUpdate: show,
      onExit: () => {
        current = null;
        suggestStore.set(null);
      },
      onKeyDown: ({ event }: { event: KeyboardEvent }) => {
        const s = suggestStore.get();
        if (!s || !s.entries.length) return false;
        if (event.key === 'ArrowDown') move(1);
        else if (event.key === 'ArrowUp') move(-1);
        else if (event.key === 'Enter' || event.key === 'Tab') s.pick(s.index);
        else return false;
        return true;
      },
    };
  };
}

function matches(item: SlashItem, q: string): boolean {
  if (!q) return true;
  const hay = `${item.label} ${item.keywords ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

export const SlashCommands = Extension.create({
  name: 'slashCommands',
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: new PluginKey('slashCommands'),
        char: '/',
        items: ({ query }) => SLASH_ITEMS.filter((i) => matches(i, query)).slice(0, 12),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: renderer<SlashItem>('slash', (i) => ({ id: i.label, label: i.label, icon: i.icon, hint: i.hint })),
        // Not inside code, where "/" is often just text.
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          return $from.parent.type.name !== 'codeBlock';
        },
      }),
    ];
  },
});

interface PageItem {
  id: string;
  name: string;
}

export const pageLinkHref = (id: string) => `#page/${id}`;

/** Inserts a link to the page in place of the typed "[[query". */
function insertPageLink(editor: Editor, range: Range, page: PageItem): void {
  editor
    .chain()
    .focus()
    .deleteRange(range)
    .insertContent([
      { type: 'text', text: page.name || 'Untitled Page', marks: [{ type: 'link', attrs: { href: pageLinkHref(page.id) } }] },
      { type: 'text', text: ' ' },
    ])
    .run();
}

export const PageLinkSuggest = Extension.create({
  name: 'pageLinkSuggest',
  addProseMirrorPlugins() {
    return [
      Suggestion<PageItem, PageItem>({
        editor: this.editor,
        pluginKey: new PluginKey('pageLinkSuggest'),
        char: '[[',
        allowSpaces: true,
        allowedPrefixes: null,
        items: ({ query }) => {
          const q = query.trim().toLowerCase();
          const pages = livePages();
          const found = q
            ? pages.filter((p) => (p.name || 'Untitled Page').toLowerCase().includes(q))
            : [...pages].sort((a, b) => b.updated - a.updated);
          return found.slice(0, 8).map((p) => ({ id: p.id, name: p.name }));
        },
        command: ({ editor, range, props }) => insertPageLink(editor, range, props),
        render: renderer<PageItem>('page', (p) => ({ id: p.id, label: p.name || 'Untitled Page', icon: '📄', hint: pathOf(p.id) })),
        allow: ({ state, range }) => state.doc.resolve(range.from).parent.type.name !== 'codeBlock',
      }),
    ];
  },
});
