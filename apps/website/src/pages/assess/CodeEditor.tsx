import * as React from 'react';
import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState, Prec } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { COPY_NOTICE, pasteFromPage, rememberCopy, typedInsert } from './integrity';

const dkHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#c7a4ff' },
  { tag: [t.definitionKeyword, t.modifier], color: '#c7a4ff' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#93a6ff' },
  { tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))], color: '#9fb2ff' },
  { tag: [t.propertyName], color: '#8fd3ff' },
  { tag: [t.string, t.special(t.string)], color: '#ffb48f' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#ff8fae' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#717693', fontStyle: 'italic' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#c3c6d8' },
  { tag: [t.variableName], color: '#eceef5' },
  { tag: [t.self, t.className, t.typeName], color: '#ffd28f' },
  { tag: t.invalid, color: '#ff6b7d' },
]);

const dkTheme = EditorView.theme(
  {
    '&': { color: '#eceef5', backgroundColor: 'transparent' },
    '.cm-content': { caretColor: '#ff8a6b', padding: '12px 0' },
    '.cm-line': { padding: '0 16px 0 8px' },
    '.cm-gutterElement': { padding: '0 10px 0 14px' },
  },
  { dark: true },
);

export type CodeEditorHandle = { focus: () => void };

/**
 * Clipboard rules for the candidate workspace. "edit": the candidate's own code,
 * where copy and paste work only within the page and anything from outside is
 * refused. "brief": read-only material, which cannot be copied out at all.
 */
export type EditorGuard = {
  mode: 'edit' | 'brief';
  msSinceKey: () => number;
  onBlocked: (kind: 'paste' | 'drop' | 'bulk') => void;
  onCopyOut: () => void;
  onOwnPaste: (chars: number) => void;
};

function selectedText(view: EditorView): string {
  return view.state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => view.state.sliceDoc(r.from, r.to))
    .join(view.state.lineBreak);
}

export const CodeEditor = React.forwardRef<
  CodeEditorHandle,
  {
    value: string;
    onChange?: (v: string) => void;
    onRun?: () => void;
    readOnly?: boolean;
    ariaLabel: string;
    className?: string;
    guard?: EditorGuard;
  }
>(function CodeEditor({ value, onChange, onRun, readOnly = false, ariaLabel, className = '', guard }, ref) {
  const host = React.useRef<HTMLDivElement>(null);
  const view = React.useRef<EditorView | null>(null);
  const onChangeRef = React.useRef(onChange);
  const onRunRef = React.useRef(onRun);
  const guardRef = React.useRef(guard);
  const valueRef = React.useRef(value);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  guardRef.current = guard;
  valueRef.current = value;
  const guarded = !!guard;

  React.useImperativeHandle(ref, () => ({ focus: () => view.current?.focus() }), []);

  React.useEffect(() => {
    if (!host.current) return;
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          Prec.highest(
            keymap.of([
              { key: 'Mod-Enter', run: () => { onRunRef.current?.(); return true; } },
              { key: 'Mod-s', run: () => true, preventDefault: true },
            ]),
          ),
          basicSetup,
          keymap.of([indentWithTab]),
          javascript(),
          syntaxHighlighting(dkHighlight),
          dkTheme,
          EditorState.tabSize.of(2),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({ 'aria-label': ariaLabel, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
          }),
          guarded ? clipboardGuard(() => guardRef.current) : [],
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, [readOnly, ariaLabel, guarded]);

  React.useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current !== value) v.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  return <div ref={host} className={`h-full min-h-0 overflow-hidden ${className}`} />;
});

function clipboardGuard(current: () => EditorGuard | undefined) {
  const copy = (e: ClipboardEvent, view: EditorView, cut: boolean) => {
    const g = current();
    if (!g) return false;
    e.preventDefault();
    e.clipboardData?.setData('text/plain', COPY_NOTICE);
    const text = selectedText(view);
    if (!text) return true;
    if (g.mode === 'brief') {
      g.onCopyOut();
      return true;
    }
    rememberCopy(text);
    if (cut && !view.state.readOnly) view.dispatch({ ...view.state.replaceSelection(''), userEvent: 'delete.cut' });
    return true;
  };
  return EditorView.domEventHandlers({
    copy: (e, view) => copy(e, view, false),
    cut: (e, view) => copy(e, view, true),
    paste: (e, view) => {
      const g = current();
      if (!g) return false;
      e.preventDefault();
      if (view.state.readOnly) return true;
      const own = g.mode === 'edit' ? pasteFromPage(e.clipboardData?.getData('text/plain') ?? '') : null;
      if (own === null) g.onBlocked('paste');
      else {
        g.onOwnPaste(own.replace(/\s+/g, '').length);
        view.dispatch({ ...view.state.replaceSelection(own), userEvent: 'input.paste', scrollIntoView: true });
      }
      return true;
    },
    drop: (e) => {
      const g = current();
      if (!g) return false;
      e.preventDefault();
      g.onBlocked('drop');
      return true;
    },
    dragstart: (e) => {
      if (!current()) return false;
      e.preventDefault();
      return true;
    },
    beforeinput: (e) => {
      const g = current();
      if (!g) return false;
      const { inputType, data } = e as InputEvent;
      if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop' || inputType === 'insertFromYank') {
        e.preventDefault();
        g.onBlocked(inputType === 'insertFromDrop' ? 'drop' : 'paste');
        return true;
      }
      if ((inputType === 'insertText' || inputType === 'insertReplacementText') && data && !typedInsert(data, g.msSinceKey())) {
        e.preventDefault();
        g.onBlocked('bulk');
        return true;
      }
      return false;
    },
  });
}
