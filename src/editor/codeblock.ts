import CodeBlock from '@tiptap/extension-code-block';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

export const CODE_LANGUAGES: [string, string][] = [
  ['', 'Plain text'],
  ['javascript', 'JavaScript'],
  ['typescript', 'TypeScript'],
  ['python', 'Python'],
  ['sql', 'SQL'],
  ['bash', 'Bash'],
  ['powershell', 'PowerShell'],
  ['json', 'JSON'],
  ['html', 'HTML'],
  ['css', 'CSS'],
  ['yaml', 'YAML'],
  ['go', 'Go'],
  ['rust', 'Rust'],
  ['c', 'C / C++'],
  ['java', 'Java'],
  ['markdown', 'Markdown'],
];

const KEYWORDS: Record<string, Set<string>> = {
  common: new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return',
    'try', 'catch', 'finally', 'throw', 'throws', 'function', 'async', 'await', 'class', 'extends',
    'implements', 'interface', 'type', 'enum', 'struct', 'fn', 'def', 'let', 'const', 'var', 'val',
    'import', 'export', 'from', 'as', 'new', 'in', 'of', 'is', 'not', 'and', 'or', 'true', 'false',
    'null', 'undefined', 'None', 'True', 'False', 'self', 'this', 'super', 'public', 'private',
    'protected', 'static', 'readonly', 'pub', 'mut', 'impl', 'match', 'use', 'mod', 'package',
    'func', 'go', 'defer', 'range', 'select', 'yield', 'with', 'lambda', 'pass', 'raise', 'elif',
    'param', 'begin', 'process', 'end', 'foreach', 'where', 'fi', 'then', 'done', 'esac', 'local',
  ]),
  sql: new Set([
    'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'outer', 'on', 'group', 'by',
    'order', 'having', 'limit', 'offset', 'insert', 'into', 'values', 'update', 'set', 'delete',
    'create', 'table', 'alter', 'drop', 'truncate', 'index', 'primary', 'key', 'foreign', 'not',
    'null', 'and', 'or', 'in', 'as', 'distinct', 'union', 'all', 'exists', 'case', 'when', 'then',
    'else', 'end', 'asc', 'desc', 'if', 'engine', 'default', 'auto_increment', 'collate',
  ]),
};

const TYPES = new Set([
  'string', 'number', 'boolean', 'void', 'any', 'unknown', 'never', 'object', 'Promise', 'Array',
  'Map', 'Set', 'Record', 'Partial', 'int', 'float', 'double', 'char', 'bool', 'str', 'list',
  'dict', 'tuple', 'usize', 'isize', 'u8', 'u16', 'u32', 'u64', 'i32', 'i64', 'f64', 'String',
  'Vec', 'Option', 'Result', 'INT', 'BIGINT', 'VARCHAR', 'TEXT', 'LONGBLOB', 'CHAR',
]);

interface Token {
  from: number;
  to: number;
  cls: string;
}

/** Lightweight, single-pass syntax tokenizer for code blocks. */
function tokenize(text: string, lang: string): Token[] {
  const l = lang.toLowerCase();
  if (!l || l === 'text' || l === 'plain') return [];
  const out: Token[] = [];
  const hashComment = l === 'python' || l === 'bash' || l === 'powershell' || l === 'yaml';
  const sqlComment = l === 'sql';
  const isHtml = l === 'html';
  const isJson = l === 'json';
  const isCss = l === 'css';
  const kw = sqlComment ? KEYWORDS.sql : KEYWORDS.common;

  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    // Comments
    if ((ch === '/' && text[i + 1] === '/') || (hashComment && ch === '#') || (sqlComment && ch === '-' && text[i + 1] === '-')) {
      const end = text.indexOf('\n', i);
      const to = end === -1 ? n : end;
      out.push({ from: i, to, cls: 'tok-comment' });
      i = to;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const to = end === -1 ? n : end + 2;
      out.push({ from: i, to, cls: 'tok-comment' });
      i = to;
      continue;
    }
    if (isHtml && text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const to = end === -1 ? n : end + 3;
      out.push({ from: i, to, cls: 'tok-comment' });
      i = to;
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < n) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === ch) {
          j++;
          break;
        }
        if (text[j] === '\n' && ch !== '`') break;
        j++;
      }
      if (isJson && ch === '"') {
        let k = j;
        while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
        out.push({ from: i, to: j, cls: text[k] === ':' ? 'tok-attr' : 'tok-string' });
      } else {
        out.push({ from: i, to: j, cls: 'tok-string' });
      }
      i = j;
      continue;
    }
    // HTML tags
    if (isHtml && ch === '<') {
      const m = /^<\/?[A-Za-z][\w:-]*/.exec(text.slice(i));
      if (m) {
        out.push({ from: i, to: i + m[0].length, cls: 'tok-tag' });
        i += m[0].length;
        continue;
      }
    }
    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[\w$]/.test(text[i - 1]))) {
      const m = /^(?:0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
      if (m) {
        out.push({ from: i, to: i + m[0].length, cls: 'tok-number' });
        i += m[0].length;
        continue;
      }
    }
    // Identifiers, keywords, types, CSS properties, function calls
    if (/[A-Za-z_$]/.test(ch) || (l === 'powershell' && ch === '$')) {
      const m = /^[$A-Za-z_][\w$-]*/.exec(text.slice(i));
      if (m) {
        const word = m[0];
        const to = i + word.length;
        if (l === 'powershell' && word.startsWith('$')) {
          out.push({ from: i, to, cls: 'tok-attr' });
        } else if (isCss && text[to] === ':') {
          out.push({ from: i, to, cls: 'tok-attr' });
        } else if (kw.has(sqlComment ? word.toLowerCase() : word)) {
          out.push({ from: i, to, cls: 'tok-keyword' });
        } else if (TYPES.has(word)) {
          out.push({ from: i, to, cls: 'tok-type' });
        } else if (text[to] === '(') {
          out.push({ from: i, to, cls: 'tok-fn' });
        }
        i = to;
        continue;
      }
    }
    i++;
  }
  return out;
}

const highlightKey = new PluginKey<DecorationSet>('codeHighlight');

function buildDecorations(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return;
    const lang = String(node.attrs.language ?? '');
    for (const t of tokenize(node.textContent, lang)) {
      decos.push(Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: t.cls }));
    }
  });
  return DecorationSet.create(doc, decos);
}

export const EnhancedCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      const dom = document.createElement('div');
      dom.className = 'code-block-wrap';

      const head = document.createElement('div');
      head.className = 'code-block-head';
      head.contentEditable = 'false';

      const select = document.createElement('select');
      select.className = 'code-lang';
      select.setAttribute('aria-label', 'Code language');
      for (const [val, label] of CODE_LANGUAGES) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        select.appendChild(opt);
      }
      const syncSelect = (lang: string) => {
        if (lang && !CODE_LANGUAGES.some(([v]) => v === lang)) {
          const opt = document.createElement('option');
          opt.value = lang;
          opt.textContent = lang;
          select.appendChild(opt);
        }
        select.value = lang;
        select.disabled = !editor.isEditable;
      };
      syncSelect(String(node.attrs.language ?? ''));
      select.addEventListener('mousedown', (e) => e.stopPropagation());
      select.addEventListener('change', () => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        const n = editor.state.doc.nodeAt(pos);
        if (n?.type.name === 'codeBlock') {
          editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'language', select.value || null));
        }
      });

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'code-copy';
      copy.textContent = 'Copy';
      let timer: ReturnType<typeof setTimeout> | undefined;
      copy.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      copy.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const text = currentNode.textContent;
        const ok = () => {
          copy.textContent = 'Copied ✓';
          clearTimeout(timer);
          timer = setTimeout(() => (copy.textContent = 'Copy'), 1500);
        };
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(ok).catch(() => window.prompt('Copy code:', text));
        else window.prompt('Copy code:', text);
      });

      head.append(select, copy);
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      pre.appendChild(code);
      dom.append(head, pre);

      return {
        dom,
        contentDOM: code,
        update(updated) {
          if (updated.type.name !== 'codeBlock') return false;
          currentNode = updated;
          syncSelect(String(updated.attrs.language ?? ''));
          return true;
        },
        destroy() {
          clearTimeout(timer);
        },
      };
    };
  },
  addProseMirrorPlugins() {
    const parent = this.parent?.() ?? [];
    return [
      ...parent,
      new Plugin<DecorationSet>({
        key: highlightKey,
        state: {
          init: (_, { doc }) => buildDecorations(doc),
          apply(tr, prev) {
            return tr.docChanged ? buildDecorations(tr.doc) : prev;
          },
        },
        props: {
          decorations(state) {
            return highlightKey.getState(state);
          },
        },
      }),
    ];
  },
});
