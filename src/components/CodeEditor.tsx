import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { CodeDiagnostic, LanguageId } from '../../shared/types.ts';

export interface CodeEditorHandle {
  jumpTo: (line: number, column: number) => void;
  focus: () => void;
}

interface CodeEditorProps {
  value: string;
  language: LanguageId;
  isDark: boolean;
  diagnostics: CodeDiagnostic[];
  onChange: (value: string) => void;
  onRunShortcut: () => void;
}

const darkHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#93C5FD', fontWeight: '500' },
  { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#E2E8F0' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#60A5FA' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#FBBF24' },
  { tag: [tags.definition(tags.name), tags.separator], color: '#CBD5E1' },
  { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation, tags.modifier, tags.self, tags.namespace], color: '#38BDF8' },
  { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp, tags.link, tags.special(tags.string)], color: '#94A3B8' },
  { tag: [tags.meta, tags.comment], color: '#64748B', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.string, color: '#86EFAC' },
  { tag: tags.bool, color: '#F59E0B' },
  { tag: tags.invalid, color: '#F87171' },
]);

const lightHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#1D4ED8', fontWeight: '600' },
  { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#0F172A' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#0369A1' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#B45309' },
  { tag: [tags.definition(tags.name), tags.separator], color: '#334155' },
  { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation, tags.modifier, tags.self, tags.namespace], color: '#0F766E' },
  { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp, tags.link, tags.special(tags.string)], color: '#475569' },
  { tag: [tags.meta, tags.comment], color: '#64748B', fontStyle: 'italic' },
  { tag: tags.string, color: '#15803D' },
  { tag: tags.bool, color: '#B45309' },
  { tag: tags.invalid, color: '#DC2626' },
]);

function createEditorTheme(isDark: boolean): Extension {
  const base = EditorView.theme(
    {
      '&': {
        backgroundColor: isDark ? '#111622' : '#FFFFFF',
        color: isDark ? '#E2E8F0' : '#0F172A',
        height: '100%',
      },
      '.cm-content': {
        caretColor: isDark ? '#60A5FA' : '#2563EB',
        padding: '12px 0',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: isDark ? '#60A5FA' : '#2563EB',
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: isDark ? 'rgba(59, 130, 246, 0.24)' : 'rgba(37, 99, 235, 0.16)',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? '#0E131E' : '#F8FAFC',
        color: isDark ? '#475569' : '#94A3B8',
        borderRight: isDark ? '1px solid #1E293B' : '1px solid #E2E8F0',
        paddingRight: '4px',
      },
      '.cm-activeLineGutter': {
        backgroundColor: isDark ? '#172033' : '#EFF6FF',
        color: isDark ? '#CBD5E1' : '#1E293B',
      },
      '.cm-activeLine': {
        backgroundColor: isDark ? 'rgba(30, 41, 59, 0.45)' : 'rgba(241, 245, 249, 0.8)',
      },
      '.cm-tooltip': {
        backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
        color: isDark ? '#F1F5F9' : '#0F172A',
        border: isDark ? '1px solid #334155' : '1px solid #CBD5E1',
        borderRadius: '6px',
        fontFamily: 'var(--font-sans)',
        fontSize: '12px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
      },
      '.cm-diagnostic-error': {
        borderLeft: '3px solid #EF4444',
        padding: '6px 10px',
      },
      '.cm-diagnostic-warning': {
        borderLeft: '3px solid #F59E0B',
        padding: '6px 10px',
      },
      '.cm-lintRange-error': {
        textDecoration: 'underline wavy #EF4444',
        textUnderlineOffset: '3px',
      },
      '.cm-lintRange-warning': {
        textDecoration: 'underline wavy #F59E0B',
        textUnderlineOffset: '3px',
      },
    },
    { dark: isDark },
  );

  return [
    base,
    syntaxHighlighting(isDark ? darkHighlightStyle : lightHighlightStyle),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  ];
}

function getLanguageExtension(lang: LanguageId): Extension {
  switch (lang) {
    case 'c':
    case 'cpp':
      return cpp();
    case 'python':
      return python();
    case 'javascript':
      return javascript();
    case 'typescript':
      return javascript({ typescript: true });
    case 'bash':
      return [];
  }
}

function mapDiagnosticsToCm(state: EditorState, diagnostics: CodeDiagnostic[]): CmDiagnostic[] {
  const doc = state.doc;
  const result: CmDiagnostic[] = [];

  for (const d of diagnostics) {
    const lineIdx = Math.max(1, Math.min(doc.lines, d.line));
    const lineObj = doc.line(lineIdx);
    const colOffset = Math.max(0, Math.min(lineObj.length, (d.column || 1) - 1));
    const from = lineObj.from + colOffset;

    let to = from + 1;
    if (d.endLine && d.endColumn) {
      const endLineIdx = Math.max(lineIdx, Math.min(doc.lines, d.endLine));
      const endLineObj = doc.line(endLineIdx);
      const endColOffset = Math.max(0, Math.min(endLineObj.length, d.endColumn - 1));
      to = Math.max(from + 1, endLineObj.from + endColOffset);
    } else {
      // Highlight up to end of token or end of line
      const rest = lineObj.text.slice(colOffset);
      const tokenMatch = rest.match(/^[A-Za-z0-9_]+|^\S+/);
      if (tokenMatch) {
        to = from + tokenMatch[0].length;
      }
    }
    to = Math.min(doc.length, Math.max(from, to));

    const flagSuffix = d.code ? ` [${d.code}]` : '';
    result.push({
      from,
      to,
      severity: d.severity,
      source: d.source,
      message: `${d.message}${flagSuffix}`,
    });
  }

  return result;
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
  { value, language, isDark, diagnostics, onChange, onRunShortcut },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompRef = useRef(new Compartment());
  const themeCompRef = useRef(new Compartment());

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onRunRef = useRef(onRunShortcut);
  onRunRef.current = onRunShortcut;

  useImperativeHandle(ref, () => ({
    jumpTo(line: number, column: number) {
      const view = viewRef.current;
      if (!view) return;
      const doc = view.state.doc;
      const clampedLine = Math.max(1, Math.min(doc.lines, line));
      const lineObj = doc.line(clampedLine);
      const colOffset = Math.max(0, Math.min(lineObj.length, column - 1));
      const pos = lineObj.from + colOffset;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    focus() {
      viewRef.current?.focus();
    },
  }));

  useEffect(() => {
    if (!hostRef.current) return;

    const runKeymap = keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          onRunRef.current();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: value,
      extensions: [
        runKeymap,
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        foldGutter(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        lintGutter(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap]),
        langCompRef.current.of(getLanguageExtension(language)),
        themeCompRef.current.of(createEditorTheme(isDark)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Sync external value updates (e.g. preset change)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  // Sync language compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompRef.current.reconfigure(getLanguageExtension(language)),
    });
  }, [language]);

  // Sync theme compartment
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(createEditorTheme(isDark)),
    });
  }, [isDark]);

  // Sync live compiler / syntax diagnostics
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cmDiags = mapDiagnosticsToCm(view.state, diagnostics);
    view.dispatch(setDiagnostics(view.state, cmDiags));
  }, [diagnostics]);

  return (
    <div
      ref={hostRef}
      className="h-full w-full overflow-hidden bg-white dark:bg-[#111622]"
      aria-label="Code editor"
    />
  );
});
