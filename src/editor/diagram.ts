import { Node, mergeAttributes, type Editor } from '@tiptap/core';
import { openEditorDialog } from '../store/hooks';
import { isDarkTheme } from '../store/theme';

/**
 * Diagrams written as text (Mermaid): flowcharts, sequence diagrams, timelines and more. The text is
 * stored in the page; the picture is drawn when shown. Mermaid is loaded the first time one is shown.
 */

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    diagram: {
      insertDiagram: (code: string) => ReturnType;
      updateDiagram: (code: string, pos: number) => ReturnType;
    };
  }
}

type Mermaid = typeof import('mermaid').default;
let loading: Promise<Mermaid> | null = null;
let theme = '';
let seq = 0;

const dark = () => isDarkTheme() && !document.documentElement.classList.contains('printing');

function mermaid(): Promise<Mermaid> {
  loading ??= import('mermaid')
    .then((m) => m.default)
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading.then((m) => {
    const want = dark() ? 'dark' : 'default';
    if (theme !== want) {
      m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: want, fontFamily: 'inherit', suppressErrorRendering: true });
      theme = want;
    }
    return m;
  });
}

/** The diagram as SVG markup, or throws with Mermaid's message about what is wrong in the text. */
export async function renderDiagram(code: string): Promise<string> {
  const m = await mermaid();
  const { svg } = await m.render(`mmd-${Date.now().toString(36)}-${seq++}`, code);
  return svg;
}

export const DIAGRAM_SAMPLE = `flowchart LR
  Idea --> Plan --> Build --> Ship
  Build -->|problems| Plan`;

export const Diagram = Node.create({
  name: 'diagram',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      code: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-code') ?? '',
        renderHTML: (attrs) => ({ 'data-code': attrs.code }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-diagram]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-diagram': '' })];
  },
  addCommands() {
    return {
      insertDiagram:
        (code) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { code } }),
      updateDiagram:
        (code, pos) =>
        ({ tr }) => {
          const n = tr.doc.nodeAt(pos);
          if (!n || n.type.name !== this.name) return false;
          tr.setNodeAttribute(pos, 'code', code);
          return true;
        },
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div');
      dom.className = 'diagram';
      dom.contentEditable = 'false';
      let code = '';
      let run = 0;
      const draw = (next: string) => {
        if (next === code && dom.childElementCount) return;
        code = next;
        const mine = ++run;
        dom.classList.add('loading');
        renderDiagram(code || 'flowchart LR\n  A')
          .then((svg) => {
            if (mine !== run) return;
            dom.innerHTML = svg;
            dom.classList.remove('error');
          })
          .catch((e: Error) => {
            if (mine !== run) return;
            dom.textContent = '';
            const msg = document.createElement('div');
            msg.className = 'diagram-error';
            msg.textContent = `This diagram has a mistake: ${String(e?.message ?? e).split('\n')[0]}`;
            dom.appendChild(msg);
            dom.classList.add('error');
          })
          .finally(() => mine === run && dom.classList.remove('loading'));
      };
      draw(String(node.attrs.code ?? ''));
      dom.title = 'Diagram: click to edit';
      dom.addEventListener('click', () => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if ((editor as Editor).isEditable && pos !== undefined) openEditorDialog({ type: 'diagram', editor: editor as Editor, code, pos });
      });
      return {
        dom,
        update: (n) => {
          if (n.type.name !== 'diagram') return false;
          draw(String(n.attrs.code ?? ''));
          return true;
        },
        stopEvent: () => false,
        ignoreMutation: () => true,
      };
    };
  },
});
