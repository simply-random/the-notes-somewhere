import { Extension } from '@tiptap/core';

/** Note tags: a marker in front of a paragraph, collected in the Tagged notes view. */
export const NOTE_TAGS = [
  { id: 'important', label: 'Important', icon: '★', key: '2' },
  { id: 'question', label: 'Question', icon: '?', key: '3' },
  { id: 'idea', label: 'Idea', icon: '💡', key: '4' },
  { id: 'remember', label: 'Remember for later', icon: '🔖', key: '5' },
  { id: 'critical', label: 'Critical', icon: '!', key: '6' },
] as const;

/** The to-do items of task lists share the Tagged notes view under this id. */
export const TODO_TAG = { id: 'todo', label: 'To Do', icon: '☐', key: '1' } as const;

export const tagInfo = (id: string) => (id === TODO_TAG.id ? TODO_TAG : NOTE_TAGS.find((t) => t.id === id));

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    noteTags: {
      /** Tags the paragraphs in the selection, or clears the tag when they all have it already. */
      toggleNoteTag: (tag: string) => ReturnType;
      clearNoteTags: () => ReturnType;
    };
  }
}

const TAGGABLE = ['paragraph', 'heading'];

function setTags(tag: string | null, toggle: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ({ state, tr, dispatch }: any) => {
    const { from, to } = state.selection;
    const targets: number[] = [];
    let allHave = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    state.doc.nodesBetween(from, to, (node: any, pos: number) => {
      if (!TAGGABLE.includes(node.type.name)) return true;
      targets.push(pos);
      if (node.attrs.tag !== tag) allHave = false;
      return false;
    });
    if (!targets.length) return false;
    const value = toggle && allHave ? null : tag;
    if (dispatch) {
      for (const pos of targets) tr.setNodeAttribute(pos, 'tag', value);
      dispatch(tr);
    }
    return true;
  };
}

export const NoteTags = Extension.create({
  name: 'noteTags',
  addGlobalAttributes() {
    return [
      {
        types: TAGGABLE,
        attributes: {
          tag: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-tag'),
            renderHTML: (attrs) => (attrs.tag ? { 'data-tag': attrs.tag } : {}),
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      toggleNoteTag: (tag: string) => setTags(tag, true),
      clearNoteTags: () => setTags(null, false),
    };
  },
  addKeyboardShortcuts() {
    const keys: Record<string, () => boolean> = {
      'Mod-1': () => this.editor.commands.toggleTaskList(),
      'Mod-0': () => this.editor.commands.clearNoteTags(),
    };
    for (const t of NOTE_TAGS) keys[`Mod-${t.key}`] = () => this.editor.commands.toggleNoteTag(t.id);
    return keys;
  },
});

export const formatDate = (d = new Date()) =>
  d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
export const formatTime = (d = new Date()) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Alt+Shift+D date, Alt+Shift+T time, Alt+Shift+F both. */
const InsertDateTime = Extension.create({
  name: 'insertDateTime',
  addKeyboardShortcuts() {
    const ins = (text: () => string) => () => this.editor.commands.insertContent(text());
    return {
      'Alt-Shift-d': ins(() => formatDate()),
      'Alt-Shift-t': ins(() => formatTime()),
      'Alt-Shift-f': ins(() => `${formatDate()} ${formatTime()}`),
    };
  },
});

export { InsertDateTime };
