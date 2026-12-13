import { Editor, Extension, Mark, Node, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { createLowlight, common } from 'lowlight';
import { EditorState, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const PRESETS = {
  yellow: ['#fde68a', '#854d0e'],
  green: ['#bbf7d0', '#166534'],
  blue: ['#bfdbfe', '#1d4ed8'],
  red: ['#fecaca', '#b91c1c'],
  orange: ['#fed7aa', '#9a3412'],
  purple: ['#e9d5ff', '#7e22ce'],
  pink: ['#fbcfe8', '#9d174d'],
  gray: ['#e5e7eb', '#4b5563'],
};

function colorValue(value, kind) {
  if (typeof value !== 'string') return null;
  if (Object.hasOwn(PRESETS, value)) return PRESETS[value][kind === 'highlight' ? 0 : 1];
  return /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

const parseColor = (el, kind) => {
  const value = el.getAttribute('data-color');
  return colorValue(value, kind) ? value : null;
};

const storedAttribute = name => ({
  default: null,
  parseHTML: el => el.getAttribute(name),
  renderHTML: () => ({}),
});

export const ManagedHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: { default: null, parseHTML: el => parseColor(el, 'highlight'), renderHTML: () => ({}) },
      id: storedAttribute('data-highlight-id'),
      highlightId: storedAttribute('data-legacy-highlight-id'),
      createdAt: storedAttribute('data-highlight-created-at'),
    };
  },
  renderHTML({ mark }) {
    const color = colorValue(mark.attrs.color, 'highlight');
    return ['mark', {
      ...(color && { 'data-color': mark.attrs.color, style: 'background-color:' + color + ';color:#171717' }),
      ...(mark.attrs.id && { 'data-highlight-id': mark.attrs.id }),
      ...(mark.attrs.highlightId && { 'data-legacy-highlight-id': mark.attrs.highlightId }),
      ...(mark.attrs.createdAt && { 'data-highlight-created-at': mark.attrs.createdAt }),
    }, 0];
  },
}).configure({ multicolor: true });

export const ManagedTextColor = Mark.create({
  name: 'textStyle',
  priority: 90,
  addAttributes() {
    return { color: { default: null, parseHTML: el => parseColor(el, 'text') } };
  },
  parseHTML() {
    return [{ tag: 'span[data-color]', getAttrs: el => (parseColor(el, 'text') ? null : false) }];
  },
  renderHTML({ mark }) {
    const color = colorValue(mark.attrs.color, 'text');
    const dark = colorValue(mark.attrs.color, 'highlight');
    const style = color && '--next-font-color:' + color + ';--next-font-color-dark:' + dark;
    return ['span', color ? { 'data-color': mark.attrs.color, class: 'next-font-color', style } : {}, 0];
  },
});

export const WorkspaceTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      tableId: { default: null, rendered: false },
      columnIds: { default: null, rendered: false },
      sourceResourceId: {
        default: null,
        parseHTML: el => el.getAttribute('data-source-resource-id'),
        renderHTML: attrs => (attrs.sourceResourceId ? { 'data-source-resource-id': attrs.sourceResourceId } : {}),
      },
      sourceResourceTitle: {
        default: null,
        parseHTML: el => el.getAttribute('data-source-resource-title'),
        renderHTML: attrs => (attrs.sourceResourceTitle ? { 'data-source-resource-title': attrs.sourceResourceTitle } : {}),
      },
      sourceResourceType: {
        default: null,
        parseHTML: el => el.getAttribute('data-source-resource-type'),
        renderHTML: attrs => (attrs.sourceResourceType ? { 'data-source-resource-type': attrs.sourceResourceType } : {}),
      },
    };
  },
}).configure({ resizable: false });

export const ManagedImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: false,
  addAttributes() {
    return {
      resourceId: { default: null },
      alt: { default: '' },
      caption: { default: '' },
      width: { default: 100 },
      alignment: { default: 'center' },
    };
  },
  parseHTML() {
    return [{ tag: 'figure[data-vaultor-image]', getAttrs: el => ({ resourceId: el.getAttribute('data-vaultor-image') }) }];
  },
  renderHTML({ HTMLAttributes }) {
    const id = HTMLAttributes.resourceId || '';
    const src = id ? `https://appassets.androidplatform.net/media/${encodeURIComponent(id)}` : '';
    const cap = HTMLAttributes.caption || HTMLAttributes.alt || 'Image';
    return [
      'figure',
      mergeAttributes({ 'data-vaultor-image': id }, HTMLAttributes),
      ...(src ? [['img', { src, alt: HTMLAttributes.alt || '', style: 'max-width:100%;height:auto;border-radius:6px;display:block;margin:4px auto;' }]] : []),
      ['figcaption', cap],
    ];
  },
});

export const ResourceLinkExtension = Node.create({
  name: 'resourceLink',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      resourceId: { default: null },
      label: { default: null },
      type: { default: 'note' },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-resource-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-resource-id': HTMLAttributes.resourceId, class: 'resource-link' }), HTMLAttributes.label || 'Link'];
  },
});

const SYMBOL_RULES = [
  { re: /->$/, replace: '→ ' },
  { re: /=>$/, replace: '⇒ ' },
  { re: /<-$/, replace: '← ' },
  { re: /<=$/, replace: '≤ ' },
  { re: />=$/, replace: '≥ ' },
  { re: /!=$/, replace: '≠ ' },
  { re: /\.\.\.$/, replace: '… ' },
  { re: /--$/, replace: '— ' },
];

const SymbolSystemExtension = Extension.create({
  name: 'symbolSystem',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('symbolSystem'),
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== ' ') return false;
            const resolved = view.state.doc.resolve(from);
            if (resolved.parent.type.spec.code) return false;
            const before = resolved.parent.textContent.slice(0, resolved.parentOffset);
            for (const rule of SYMBOL_RULES) {
              const m = rule.re.exec(before);
              if (m) {
                const start = resolved.start() + m.index;
                view.dispatch(view.state.tr.insertText(rule.replace, start, to));
                return true;
              }
            }
            return false;
          },
        },
      }),
    ];
  },
});

const WRITING_PLUGIN_KEY = new PluginKey('vaultorWritingDecorations');
const JUMP_PLUGIN_KEY = new PluginKey('vaultorJumpFocus');

function resolveBlockOffsetToPm(doc, blockPath, utf16Start, utf16End) {
  const idx = Number(blockPath);
  if (!Number.isInteger(idx) || idx < 0 || idx >= doc.childCount) return null;
  let blockStart = 1;
  for (let i = 0; i < idx; i++) blockStart += doc.child(i).nodeSize;
  const blockNode = doc.child(idx);
  const wantStart = Number(utf16Start);
  const wantEnd = Number(utf16End);
  if (!Number.isFinite(wantStart) || !Number.isFinite(wantEnd) || wantEnd < wantStart) return null;
  let seen = 0;
  let pmFrom = null;
  let pmTo = null;
  blockNode.descendants((node, pos) => {
    if (node.isText && node.text) {
      const abs = blockStart + pos;
      const len = node.text.length;
      if (pmFrom === null && wantStart >= seen && wantStart <= seen + len) {
        pmFrom = abs + (wantStart - seen);
      }
      if (pmTo === null && wantEnd >= seen && wantEnd <= seen + len) {
        pmTo = abs + (wantEnd - seen);
      }
      seen += len;
    }
  });
  if (pmFrom === null || pmTo === null || pmTo < pmFrom) return null;
  return { from: pmFrom, to: pmTo };
}

function createWritingDecorationsExtension(onLintClick) {
  return Extension.create({
    name: 'vaultorWritingDecorations',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: WRITING_PLUGIN_KEY,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, prev) {
              const meta = tr.getMeta(WRITING_PLUGIN_KEY);
              if (meta && meta.decorations) return meta.decorations;
              if (tr.docChanged) return DecorationSet.empty; // invalidate stale lint ranges immediately on edit
              return prev;
            },
          },
          props: {
            decorations: state => WRITING_PLUGIN_KEY.getState(state),
            handleClick(view, pos) {
              const decos = WRITING_PLUGIN_KEY.getState(view.state);
              if (!decos) return false;
              const hit = decos.find(pos, pos);
              if (hit && hit.length > 0 && hit[0].spec?.lintId) {
                onLintClick(hit[0].spec.lintId, hit[0].spec.contextHash || '');
              }
              return false;
            },
          },
        }),
        new Plugin({
          key: JUMP_PLUGIN_KEY,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, prev) {
              const meta = tr.getMeta(JUMP_PLUGIN_KEY);
              if (meta && meta.decorations) return meta.decorations;
              if (tr.docChanged) return prev.map(tr.mapping, tr.doc);
              return prev;
            },
          },
          props: {
            decorations: state => JUMP_PLUGIN_KEY.getState(state),
          },
        }),
      ];
    },
  });
}

const lowlight = createLowlight(common);

function sendNative(msg) {
  if (typeof window !== 'undefined' && window.VaultorEditorHost && typeof window.VaultorEditorHost.postMessage === 'function') {
    window.VaultorEditorHost.postMessage(JSON.stringify(msg));
  }
}

export function createVaultorEditor(element, options = {}) {
  let currentNoteId = '';
  let contentError = false;
  let editable = true;
  const emit = options.onMessage || sendNative;

  const emitState = ed => {
    const sel = ed.state.selection;
    let slashQuery = null;
    const activeBlockPath = sel.$from.depth >= 1 ? String(sel.$from.index(0)) : '0';
    if (ed.isEditable && !ed.view?.composing && sel instanceof TextSelection && sel.empty && !ed.isActive('codeBlock')) {
      const { $from } = sel;
      const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC');
      const m = /(?:^|\s)\/([^\s/]*)$/.exec(before);
      if (m) slashQuery = m[1];
    }
    emit({
      type: 'selection',
      noteId: currentNoteId,
      empty: sel.empty,
      activeBlockPath,
      canColor: ed.isEditable && !ed.view?.composing && sel instanceof TextSelection && !sel.empty && !ed.isActive('codeBlock'),
      slashQuery,
      blocks: {
        heading: [1, 2, 3].find(l => ed.isActive('heading', { level: l })) || 0,
        bulletList: ed.isActive('bulletList'),
        orderedList: ed.isActive('orderedList'),
        taskList: ed.isActive('taskList'),
        blockquote: ed.isActive('blockquote'),
        codeBlock: ed.isActive('codeBlock'),
        inTable: ed.isActive('table'),
      },
      marks: {
        bold: ed.isActive('bold'),
        italic: ed.isActive('italic'),
        underline: ed.isActive('underline'),
        strike: ed.isActive('strike'),
        code: ed.isActive('code'),
        highlight: ed.getAttributes('highlight')?.color || null,
        textColor: ed.getAttributes('textStyle')?.color || null,
      },
      composing: Boolean(ed.view?.composing),
    });
  };

  const editor = new Editor({
    element,
    enableContentCheck: true,
    editorProps: {
      decorations: ({ doc }) => {
        const first = doc.firstChild;
        if (doc.childCount !== 1 || first.type.name !== 'paragraph' || first.content.size !== 0) return null;
        return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { class: 'is-editor-empty' })]);
      },
    },
    onContentError: ({ editor: ed }) => {
      contentError = true;
      ed.setEditable(false, false);
      emit({ type: 'contentError', noteId: currentNoteId });
    },
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        link: { openOnClick: false },
      }),
      CodeBlockLowlight.configure({ lowlight }),
      WorkspaceTable,
      TableRow,
      TableCell,
      TableHeader,
      TaskList,
      TaskItem.configure({ nested: true }),
      ManagedHighlight,
      ManagedTextColor,
      ManagedImage,
      ResourceLinkExtension,
      SymbolSystemExtension,
      createWritingDecorationsExtension((lintId, contextHash) => {
        emit({ type: 'lintClicked', lintId, contextHash });
      }),
    ],
    content: options.content || { type: 'doc', content: [{ type: 'paragraph' }] },
    onUpdate: ({ editor: ed, transaction }) => {
      if (transaction.docChanged && !contentError) {
        emit({
          type: 'changed',
          noteId: currentNoteId,
          content: ed.getJSON(),
          composing: Boolean(ed.view?.composing),
        });
      }
      emitState(ed);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      emitState(ed);
    },
  });

  if (editor.view?.dom) {
    editor.view.dom.addEventListener('compositionstart', () => {
      editor.view.dom.classList.add('writing-composing');
      emit({ type: 'composition', active: true });
    });
    editor.view.dom.addEventListener('compositionend', () => {
      editor.view.dom.classList.remove('writing-composing');
      emit({ type: 'composition', active: false });
    });
    editor.view.dom.addEventListener('click', ev => {
      const target = ev.target;
      const chip = target && target.closest ? target.closest('span[data-resource-id]') : null;
      if (chip) {
        emit({
          type: 'openResourceLink',
          resourceId: chip.getAttribute('data-resource-id') || '',
          resourceType: chip.getAttribute('data-resource-type') || 'note',
          title: chip.textContent || '',
        });
        return;
      }
      const fig = target && target.closest ? target.closest('figure[data-vaultor-image]') : null;
      if (fig) {
        const cap = fig.querySelector('figcaption');
        emit({
          type: 'openImage',
          resourceId: fig.getAttribute('data-vaultor-image') || '',
          caption: (cap && cap.textContent) || 'Image',
        });
      }
    });
  }

  const controller = {
    load(noteId, content, isEditable = true) {
      delete editor.view.dom.dataset.noteLoaded;
      currentNoteId = noteId || '';
      contentError = false;
      editable = Boolean(isEditable);
      try {
        editor.commands.setContent(content, { emitUpdate: false });
        if (!contentError) {
          // Reset ProseMirror plugin state (including Undo history) when reusing pooled WebView
          const clean = EditorState.create({
            doc: editor.state.doc,
            plugins: editor.state.plugins,
          });
          editor.view.updateState(clean);
          editor.setEditable(editable, false);
          editor.view.dom.dataset.noteLoaded = "true";
          editor.view.dom.setAttribute("aria-placeholder", "Start writing…");
        }
        emit({ type: 'loaded', noteId: currentNoteId, valid: !contentError });
      } catch (err) {
        contentError = true;
        editor.setEditable(false, false);
        emit({ type: 'contentError', noteId: currentNoteId, detail: String(err) });
      }
    },
    setEditable(next) {
      editable = Boolean(next);
      if (!contentError) editor.setEditable(editable, false);
    },
    setTheme(theme) {
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.theme = ['light', 'dark', 'oled'].includes(theme) ? theme : 'light';
      }
    },
    getJSON() {
      return editor.getJSON();
    },
    setTextSelection(from, to) {
      return editor.commands.setTextSelection({ from, to });
    },
    focus() {
      return editor.commands.focus();
    },
    command(name, arg) {
      if (contentError) return false;
      const chain = editor.chain().focus();
      switch (name) {
        case 'undo': return editor.commands.undo();
        case 'redo': return editor.commands.redo();
        case 'bold': return chain.toggleBold().run();
        case 'italic': return chain.toggleItalic().run();
        case 'underline': return chain.toggleUnderline().run();
        case 'strike': return chain.toggleStrike().run();
        case 'code': return chain.toggleCode().run();
        case 'bulletList': return chain.toggleBulletList().run();
        case 'orderedList': return chain.toggleOrderedList().run();
        case 'taskList': return chain.toggleTaskList().run();
        case 'blockquote': return chain.toggleBlockquote().run();
        case 'codeBlock': return chain.toggleCodeBlock().run();
        case 'heading': return chain.toggleHeading({ level: Number(arg) || 1 }).run();
        case 'paragraph': return chain.setParagraph().run();
        case 'horizontalRule': return chain.setHorizontalRule().run();
        case 'insertTable': {
          const tableId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'tbl-' + Date.now();
          const colIds = [0, 1, 2].map(i => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${tableId}-c${i}`);
          return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).updateAttributes('table', { tableId, columnIds: colIds }).run();
        }
        case 'addRowAfter': return chain.addRowAfter().run();
        case 'addColumnAfter': return chain.addColumnAfter().run();
        case 'deleteRow': return chain.deleteRow().run();
        case 'deleteColumn': return chain.deleteColumn().run();
        case 'deleteTable': return chain.deleteTable().run();
        case 'insertResourceLink': {
          const payload = typeof arg === 'string' ? JSON.parse(arg) : arg;
          if (!payload?.resourceId) return false;
          return chain.insertContent({
            type: 'resourceLink',
            attrs: {
              resourceId: payload.resourceId,
              label: payload.label || payload.title || 'Note',
              type: payload.resourceType || payload.type || 'note',
            },
          }).insertContent(' ').run();
        }
        case 'setWritingDecorations': {
          const items = typeof arg === 'string' ? JSON.parse(arg) : (arg || []);
          const doc = editor.state.doc;
          const decos = [];
          if (Array.isArray(items)) {
            for (const item of items) {
              const mapped = resolveBlockOffsetToPm(doc, item.blockPath, item.start, item.end);
              if (!mapped || mapped.to <= mapped.from) continue;
              const k = String(item.kind || '').toLowerCase();
              const cls = k.includes('spell') ? 'writing-lint-spelling'
                : (k.includes('style') || k.includes('enhance')) ? 'writing-lint-style'
                : 'writing-lint-grammar';
              decos.push(Decoration.inline(mapped.from, mapped.to, { class: cls }, {
                lintId: item.id || '',
                contextHash: item.contextHash || '',
              }));
            }
          }
          const decoSet = decos.length ? DecorationSet.create(doc, decos) : DecorationSet.empty;
          editor.view.dispatch(editor.state.tr.setMeta(WRITING_PLUGIN_KEY, { decorations: decoSet }));
          return true;
        }
        case 'applyWritingSuggestion': {
          const payload = typeof arg === 'string' ? JSON.parse(arg) : arg;
          if (!payload) return false;
          const mapped = resolveBlockOffsetToPm(editor.state.doc, payload.blockPath, payload.start, payload.end);
          if (!mapped) return false;
          const { from: pmFrom, to: pmTo } = mapped;
          const kind = String(payload.kind || 'replace');
          if (payload.expectedText) {
            const actualSlice = editor.state.doc.textBetween(pmFrom, pmTo, '', '');
            if (actualSlice !== payload.expectedText) return false;
          }
          const tr = editor.state.tr;
          const marks = editor.state.doc.resolve(pmFrom).marks();
          if (kind === 'remove') {
            tr.delete(pmFrom, pmTo);
            tr.setSelection(TextSelection.create(tr.doc, pmFrom));
          } else if (kind === 'insertAfter') {
            const ins = String(payload.replacement ?? '');
            if (!ins) return false;
            const node = editor.state.schema.text(ins, marks);
            tr.insert(pmTo, node);
            tr.setSelection(TextSelection.create(tr.doc, pmTo + ins.length));
          } else if (kind === 'replace') {
            const rep = String(payload.replacement ?? '');
            if (!rep) return false;
            const node = editor.state.schema.text(rep, marks);
            tr.replaceWith(pmFrom, pmTo, node);
            tr.setSelection(TextSelection.create(tr.doc, pmFrom + rep.length));
          } else {
            return false;
          }
          editor.view.dispatch(tr);
          return true;
        }
        case 'scrollToBlock': {
          const payload = typeof arg === 'string' ? JSON.parse(arg) : arg;
          const highlightId = payload?.highlightId;
          const occIdx = Number(payload?.occurrenceIdx || 0);
          if (highlightId && editor.view?.dom) {
            const matches = Array.from(editor.view.dom.querySelectorAll(`mark[data-highlight-id="${CSS.escape(highlightId)}"]`));
            const el = matches[occIdx] || matches[0];
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              el.classList.add('vaultor-jump-focus');
              setTimeout(() => el.classList.remove('vaultor-jump-focus'), 2200);
              return true;
            }
          }
          const idx = Number(payload?.blockPath ?? payload);
          const doc = editor.state.doc;
          if (!Number.isInteger(idx) || idx < 0 || idx >= doc.childCount) return false;
          let pos = 1;
          for (let i = 0; i < idx; i++) pos += doc.child(i).nodeSize;
          const blockNode = doc.child(idx);
          const deco = Decoration.node(pos - 1, pos - 1 + blockNode.nodeSize, { class: 'vaultor-jump-focus' });
          editor.view.dispatch(editor.state.tr.setMeta(JUMP_PLUGIN_KEY, { decorations: DecorationSet.create(doc, [deco]) }));
          editor.commands.setTextSelection(pos);
          editor.commands.scrollIntoView();
          setTimeout(() => {
            if (editor?.view) {
              editor.view.dispatch(editor.state.tr.setMeta(JUMP_PLUGIN_KEY, { decorations: DecorationSet.empty }));
            }
          }, 2200);
          return true;
        }
        case 'insertImage': {
          const payload = typeof arg === 'string' ? JSON.parse(arg) : arg;
          if (!payload?.resourceId) return false;
          return chain.insertContent({
            type: 'image',
            attrs: {
              resourceId: payload.resourceId,
              alt: payload.alt || '',
              caption: payload.caption || '',
              width: Number(payload.width) || 100,
              alignment: payload.alignment || 'center',
            },
          }).run();
        }
        case 'insertSymbol': {
          if (!arg) return false;
          return chain.insertContent(String(arg)).run();
        }
        case 'slashReplace': {
          const payload = typeof arg === 'string' ? JSON.parse(arg) : arg;
          const sel = editor.state.selection;
          if (sel instanceof TextSelection && sel.empty) {
            const { $from } = sel;
            const before = $from.parent.textBetween(0, $from.parentOffset, '\n', '\uFFFC');
            const m = /(?:^|\s)(\/[^\s/]*)$/.exec(before);
            if (m) {
              const delFrom = sel.from - m[1].length;
              editor.chain().focus().deleteRange({ from: delFrom, to: sel.from }).run();
            }
          }
          return controller.command(payload.cmd, payload.cmdArg ?? null);
        }
        case 'highlight': {
          if (!arg) return chain.unsetMark('highlight').run();
          if (!colorValue(arg, 'highlight')) return false;
          const id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'hl-' + Date.now();
          return chain.setMark('highlight', { color: arg, id, highlightId: null, createdAt: new Date().toISOString() }).run();
        }
        case 'textColor': {
          if (!arg) return chain.unsetMark('textStyle').run();
          if (!colorValue(arg, 'text')) return false;
          return chain.setMark('textStyle', { color: arg }).run();
        }
        case 'clearFormatting': return chain.unsetAllMarks().run();
        default: return false;
      }
    },
    destroy() {
      editor.destroy();
    },
  };

  return { editor, controller };
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('editor-root');
  if (root) {
    const { controller } = createVaultorEditor(root);
    window.VaultorEditor = controller;
    sendNative({ type: 'ready' });
  }
}
