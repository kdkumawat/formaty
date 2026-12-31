"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { DiffEditor, type DiffOnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import "@/lib/monaco/setup";
import { defineFormatyThemes, resolveFormatyTheme } from "@/lib/utils/monacoThemes";
import { applyLargeFileOptions, pinNoopJsonWorker, isHugeInput } from "@/lib/monaco/largeFile";
import type { LineDiffStats } from "@/lib/json/diff";

export interface DiffNavState {
  /** 1-based index of current change, or 0 if none. */
  current: number;
  total: number;
}

export interface JsonDiffEditorRef {
  pasteIntoFocusedEditor: (text: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  nextChange: () => void;
  prevChange: () => void;
  goToChange: (indexZeroBased: number) => void;
  getDiffCount: () => number;
  getLineStats: () => LineDiffStats;
  getOriginalValue: () => string;
  getModifiedValue: () => string;
  focusOriginal: () => void;
  focusModified: () => void;
  /** Replace both sides in one go (e.g. swap) without intermediate flicker. */
  setBoth: (original: string, modified: string) => void;
}

export interface JsonDiffEditorProps {
  original: string;
  modified: string;
  language?: string;
  monacoTheme?: string;
  className?: string;
  fontSize?: number;
  originalEditable?: boolean;
  modifiedEditable?: boolean;
  onOriginalChange?: (value: string) => void;
  onModifiedChange?: (value: string) => void;
  /** `null` while the diff is being recomputed. */
  onLineStatsChange?: (stats: LineDiffStats | null) => void;
  onNavChange?: (nav: DiffNavState) => void;
  outputPanelClass?: string;
  renderSideBySide?: boolean;
  ignoreTrimWhitespace?: boolean;
  /** Bypass the huge-input hardening (caller takes responsibility for the
   *  performance cost at > HUGE_INPUT_BYTES). */
  disableLargeMode?: boolean;
  /** Word wrap applied to BOTH sides of the diff so wrapped lines line up. */
  wordWrap?: "on" | "off";
}

function computeLineStats(changes: editor.ILineChange[] | null): LineDiffStats {
  if (!changes || changes.length === 0) {
    return {
      hunks: 0,
      linesAdded: 0,
      linesRemoved: 0,
      hunksModified: 0,
      hunksAdded: 0,
      hunksRemoved: 0,
    };
  }
  let linesAdded = 0;
  let linesRemoved = 0;
  let hunksAdded = 0;
  let hunksRemoved = 0;
  let hunksModified = 0;
  for (const c of changes) {
    const origLen =
      c.originalEndLineNumber === 0
        ? 0
        : c.originalEndLineNumber - c.originalStartLineNumber + 1;
    const modLen =
      c.modifiedEndLineNumber === 0
        ? 0
        : c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1;
    linesRemoved += origLen;
    linesAdded += modLen;
    if (origLen === 0 && modLen > 0) hunksAdded++;
    else if (modLen === 0 && origLen > 0) hunksRemoved++;
    else hunksModified++;
  }
  return {
    hunks: changes.length,
    linesAdded,
    linesRemoved,
    hunksModified,
    hunksAdded,
    hunksRemoved,
  };
}

/**
 * Live-friendly DiffEditor wrapper.
 *
 * @monaco-editor/react calls model.setValue() whenever `original` / `modified` props
 * change, which both wipes undo and can lag decorations by a keystroke when React
 * state is used as a controlled value. We therefore:
 *  - pass props only as the initial seed (stable after mount)
 *  - apply external updates via model.setValue on the live models
 *  - let typing update models natively so diff highlights stay live
 */
export const JsonDiffEditor = forwardRef<JsonDiffEditorRef, JsonDiffEditorProps>(function JsonDiffEditor(
  {
    original,
    modified,
    language = "json",
    monacoTheme = "vs-dark",
    className,
    fontSize = 13,
    originalEditable = false,
    modifiedEditable = false,
    onOriginalChange,
    onModifiedChange,
    onLineStatsChange,
    onNavChange,
    outputPanelClass = "border-base-300 bg-base-100",
    renderSideBySide = true,
    ignoreTrimWhitespace = false,
    disableLargeMode = false,
    wordWrap = "on",
  },
  ref,
) {
  const diffEditorRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const monacoRef = useRef<typeof import("monaco-editor") | null>(null);
  const huge = !disableLargeMode && (isHugeInput(original) || isHugeInput(modified));
  // See JsonEditor for the cast rationale.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hugeOptions = useMemo<Record<string, any>>(
    () =>
      huge
        ? {
            largeFileOptimizations: true,
            bracketPairColorization: { enabled: false },
            guides: { indentation: false, bracketPairs: false, highlightActiveIndentation: false },
            codeLens: false,
            lightbulb: { enabled: "off" },
          }
        : {},
    [huge],
  );
  const onOriginalChangeRef = useRef(onOriginalChange);
  const onModifiedChangeRef = useRef(onModifiedChange);
  const onLineStatsChangeRef = useRef(onLineStatsChange);
  const onNavChangeRef = useRef(onNavChange);
  onOriginalChangeRef.current = onOriginalChange;
  onModifiedChangeRef.current = onModifiedChange;
  onLineStatsChangeRef.current = onLineStatsChange;
  onNavChangeRef.current = onNavChange;

  // Values last known to match the live models (typing + external)
  const lastOriginalRef = useRef(original);
  const lastModifiedRef = useRef(modified);
  // Seed values frozen for the DiffEditor React props (never updated after first paint
  // of this instance - remount via parent key if a full reset is required)
  const seedOriginalRef = useRef(original);
  const seedModifiedRef = useRef(modified);
  const mountedRef = useRef(false);

  const emitStatsAndNav = useCallback(() => {
    const ed = diffEditorRef.current;
    if (!ed) return;
    const changes = ed.getLineChanges();
    // null = diff not computed yet (big documents take seconds): report "pending", not "no changes".
    if (!changes) return;
    onLineStatsChangeRef.current?.(computeLineStats(changes));

    const modEditor = ed.getModifiedEditor();
    const currentLine = modEditor.getPosition()?.lineNumber ?? 0;
    const list = changes;
    if (list.length === 0) {
      onNavChangeRef.current?.({ current: 0, total: 0 });
      return;
    }
    let idx = list.findIndex((c) => c.modifiedStartLineNumber >= currentLine);
    if (idx < 0) idx = list.length - 1;
    else if (idx > 0 && list[idx].modifiedStartLineNumber > currentLine) {
      const prev = list[idx - 1];
      if (prev.modifiedEndLineNumber > 0 && currentLine <= prev.modifiedEndLineNumber) {
        idx = idx - 1;
      }
    }
    onNavChangeRef.current?.({ current: idx + 1, total: list.length });
  }, []);

  const disposablesRef = useRef<{ dispose: () => void }[]>([]);
  const modelListenersRef = useRef<{ dispose: () => void }[]>([]);

  /** Content listeners for the current model pair; re-run whenever the pair is replaced. */
  const watchModels = useCallback(
    (pair: editor.IDiffEditorModel) => {
      modelListenersRef.current.forEach((d) => d.dispose());
      modelListenersRef.current = [
        pair.original.onDidChangeContent(() => {
          const value = pair.original.getValue();
          lastOriginalRef.current = value;
          onOriginalChangeRef.current?.(value);
          // Fallback if onDidUpdateDiff is unavailable
          window.setTimeout(emitStatsAndNav, 0);
        }),
        pair.modified.onDidChangeContent(() => {
          const value = pair.modified.getValue();
          lastModifiedRef.current = value;
          onModifiedChangeRef.current?.(value);
          window.setTimeout(emitStatsAndNav, 0);
        }),
      ];
    },
    [emitStatsAndNav],
  );

  const applyExternalValue = useCallback(
    (side: "original" | "modified", value: string) => {
      const ed = diffEditorRef.current;
      const monaco = monacoRef.current;
      const old = ed?.getModel();
      if (!ed || !monaco || !old) return;
      if ((side === "original" ? old.original : old.modified).getValue() === value) return;
      // Swap in fresh models instead of setValue (undo history of the replaced text is dropped, as before). A diff
      // still computing for the old text reads its model when it lands; rewriting that model under it threw
      // "Illegal value for lineNumber" (also from the diff gutter). The old pair stays untouched, then is disposed.
      const next = {
        original: monaco.editor.createModel(side === "original" ? value : old.original.getValue(), language),
        modified: monaco.editor.createModel(side === "modified" ? value : old.modified.getValue(), language),
      };
      next.original.setEOL(monaco.editor.EndOfLineSequence.LF);
      next.modified.setEOL(monaco.editor.EndOfLineSequence.LF);
      ed.setModel(next);
      watchModels(next);
      window.setTimeout(() => {
        old.original.dispose();
        old.modified.dispose();
      }, 15000);
      // The old result no longer describes the text; the editor reports again when the new diff lands.
      onLineStatsChangeRef.current?.(null);
      onNavChangeRef.current?.({ current: 0, total: 0 });
    },
    [language, watchModels],
  );

  // External prop sync (parent state changed, not from our own typing)
  useEffect(() => {
    if (!mountedRef.current) {
      lastOriginalRef.current = original;
      return;
    }
    if (original === lastOriginalRef.current) return;
    lastOriginalRef.current = original;
    applyExternalValue("original", original);
  }, [original, applyExternalValue]);

  useEffect(() => {
    if (!mountedRef.current) {
      lastModifiedRef.current = modified;
      return;
    }
    if (modified === lastModifiedRef.current) return;
    lastModifiedRef.current = modified;
    applyExternalValue("modified", modified);
  }, [modified, applyExternalValue]);

  // Language / theme / options updates without touching model text
  useEffect(() => {
    const ed = diffEditorRef.current;
    const monaco = monacoRef.current;
    if (!ed || !monaco) return;
    const model = ed.getModel();
    if (!model) return;
    monaco.editor.setModelLanguage(model.original, language);
    monaco.editor.setModelLanguage(model.modified, language);
  }, [language]);

  useEffect(() => {
    const monaco = monacoRef.current;
    if (monaco) monaco.editor.setTheme(resolveFormatyTheme(monacoTheme));
  }, [monacoTheme]);

  const editorOptions = useMemo(
    () => ({
      readOnly: !(originalEditable || modifiedEditable),
      automaticLayout: true,
      scrollBeyondLastLine: false,
      // Same overlap fix as JsonEditor: sticky scroll duplicates lines over
      // the viewport while scrolling.
      stickyScroll: { enabled: false },
      renderSideBySide,
      minimap: { enabled: false },
      hideCursorInOverviewRuler: true,
      fontFamily: "var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      wordWrap,
      fontSize,
      lineHeight: 1.6,
      originalEditable,
      // Keep the diff renderer's wrap in lockstep so both sides break lines
      // at the same points and corresponding rows stay aligned.
      diffWordWrap: wordWrap,
      ignoreTrimWhitespace,
      renderIndicators: true,
      renderMarginRevertIcon: originalEditable || modifiedEditable,
      enableSplitViewResizing: true,
      ...hugeOptions,
    }),
    [originalEditable, modifiedEditable, renderSideBySide, fontSize, ignoreTrimWhitespace, hugeOptions, wordWrap],
  );

  useEffect(() => {
    diffEditorRef.current?.updateOptions(editorOptions);
    // Diff recompute is async after option changes
    const t = window.setTimeout(emitStatsAndNav, 50);
    return () => window.clearTimeout(t);
  }, [editorOptions, emitStatsAndNav]);

  const getFocusedEditor = useCallback((): editor.IStandaloneCodeEditor | null => {
    const ed = diffEditorRef.current;
    if (!ed) return null;
    const orig = ed.getOriginalEditor();
    const mod = ed.getModifiedEditor();
    if (document.activeElement) {
      const origDom = orig.getContainerDomNode?.();
      const modDom = mod.getContainerDomNode?.();
      if (origDom?.contains(document.activeElement)) return orig;
      if (modDom?.contains(document.activeElement)) return mod;
    }
    if (orig.getModel()?.canUndo()) return orig;
    if (mod.getModel()?.canUndo()) return mod;
    return mod;
  }, []);

  const getPreferredEditor = useCallback((preferUndo: boolean): editor.IStandaloneCodeEditor | null => {
    const ed = diffEditorRef.current;
    if (!ed) return null;
    const orig = ed.getOriginalEditor();
    const mod = ed.getModifiedEditor();
    if (document.activeElement) {
      const origDom = orig.getContainerDomNode?.();
      const modDom = mod.getContainerDomNode?.();
      if (origDom?.contains(document.activeElement)) return orig;
      if (modDom?.contains(document.activeElement)) return mod;
    }
    if (preferUndo) {
      if (orig.getModel()?.canUndo()) return orig;
      if (mod.getModel()?.canUndo()) return mod;
    } else {
      if (orig.getModel()?.canRedo()) return orig;
      if (mod.getModel()?.canRedo()) return mod;
    }
    return mod;
  }, []);

  const goToChangeIndex = useCallback((indexZeroBased: number) => {
    const ed = diffEditorRef.current;
    if (!ed) return;
    const changes = ed.getLineChanges();
    if (!changes || changes.length === 0) return;
    const i = ((indexZeroBased % changes.length) + changes.length) % changes.length;
    const target = changes[i];
    const modEditor = ed.getModifiedEditor();
    // Clamped: the diff can lag an edit that shortened the document.
    const line = Math.min(
      modEditor.getModel()?.getLineCount() ?? 1,
      target.modifiedStartLineNumber > 0 ? target.modifiedStartLineNumber : Math.max(1, target.originalStartLineNumber),
    );
    modEditor.revealLineInCenter(line);
    modEditor.setPosition({ lineNumber: line, column: 1 });
    modEditor.focus();
    onNavChangeRef.current?.({ current: i + 1, total: changes.length });
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      pasteIntoFocusedEditor(text: string) {
        let ed = getFocusedEditor();
        if (!ed) {
          const diff = diffEditorRef.current;
          if (diff) {
            ed = diff.getOriginalEditor();
            ed.focus();
          } else return;
        }
        const model = ed.getModel();
        if (!model) return;
        const sel = ed.getSelection();
        const range = sel ?? model.getFullModelRange();
        ed.executeEdits("paste", [{ range, text }]);
      },
      undo() {
        const ed = getPreferredEditor(true);
        if (ed) ed.trigger("keyboard", "undo", null);
      },
      redo() {
        const ed = getPreferredEditor(false);
        if (ed) ed.trigger("keyboard", "redo", null);
      },
      canUndo() {
        const ed = diffEditorRef.current;
        if (!ed) return false;
        return (
          (ed.getOriginalEditor().getModel()?.canUndo() ?? false) ||
          (ed.getModifiedEditor().getModel()?.canUndo() ?? false)
        );
      },
      canRedo() {
        const ed = diffEditorRef.current;
        if (!ed) return false;
        return (
          (ed.getOriginalEditor().getModel()?.canRedo() ?? false) ||
          (ed.getModifiedEditor().getModel()?.canRedo() ?? false)
        );
      },
      nextChange() {
        const ed = diffEditorRef.current;
        if (!ed) return;
        const changes = ed.getLineChanges();
        if (!changes || changes.length === 0) return;
        const currentLine = ed.getModifiedEditor().getPosition()?.lineNumber ?? 0;
        const nextIdx = changes.findIndex((c) => c.modifiedStartLineNumber > currentLine);
        goToChangeIndex(nextIdx >= 0 ? nextIdx : 0);
      },
      prevChange() {
        const ed = diffEditorRef.current;
        if (!ed) return;
        const changes = ed.getLineChanges();
        if (!changes || changes.length === 0) return;
        const currentLine = ed.getModifiedEditor().getPosition()?.lineNumber ?? 0;
        let prevIdx = -1;
        for (let i = changes.length - 1; i >= 0; i--) {
          if (changes[i].modifiedStartLineNumber < currentLine) {
            prevIdx = i;
            break;
          }
        }
        goToChangeIndex(prevIdx >= 0 ? prevIdx : changes.length - 1);
      },
      goToChange(indexZeroBased: number) {
        goToChangeIndex(indexZeroBased);
      },
      getDiffCount() {
        return diffEditorRef.current?.getLineChanges()?.length ?? 0;
      },
      getLineStats() {
        return computeLineStats(diffEditorRef.current?.getLineChanges() ?? null);
      },
      getOriginalValue() {
        return diffEditorRef.current?.getOriginalEditor().getModel()?.getValue() ?? lastOriginalRef.current;
      },
      getModifiedValue() {
        return diffEditorRef.current?.getModifiedEditor().getModel()?.getValue() ?? lastModifiedRef.current;
      },
      focusOriginal() {
        diffEditorRef.current?.getOriginalEditor().focus();
      },
      focusModified() {
        diffEditorRef.current?.getModifiedEditor().focus();
      },
      setBoth(nextOriginal: string, nextModified: string) {
        lastOriginalRef.current = nextOriginal;
        lastModifiedRef.current = nextModified;
        applyExternalValue("original", nextOriginal);
        applyExternalValue("modified", nextModified);
        window.setTimeout(emitStatsAndNav, 30);
      },
    }),
    [getFocusedEditor, getPreferredEditor, goToChangeIndex, applyExternalValue, emitStatsAndNav],
  );

  const handleMount = useCallback<DiffOnMount>(
    (ed, monaco) => {
      // Dispose previous listeners if remounting
      disposablesRef.current.forEach((d) => d.dispose());
      disposablesRef.current = [];

      diffEditorRef.current = ed;
      monacoRef.current = monaco as unknown as typeof import("monaco-editor");
      mountedRef.current = true;
      lastOriginalRef.current = ed.getOriginalEditor().getModel()?.getValue() ?? seedOriginalRef.current;
      lastModifiedRef.current = ed.getModifiedEditor().getModel()?.getValue() ?? seedModifiedRef.current;

      const disposables: { dispose: () => void }[] = [];
      const model = ed.getModel();
      // LF on every OS (Monaco defaults to CRLF on Windows); set before the listeners so it is not an edit.
      model?.original.setEOL(monaco.editor.EndOfLineSequence.LF);
      model?.modified.setEOL(monaco.editor.EndOfLineSequence.LF);

      // Prefer Monaco's own "diff finished" event for live stats/highlights
      const anyEd = ed as editor.IStandaloneDiffEditor & {
        onDidUpdateDiff?: (listener: () => void) => { dispose: () => void };
      };
      if (typeof anyEd.onDidUpdateDiff === "function") {
        disposables.push(anyEd.onDidUpdateDiff(() => emitStatsAndNav()));
      }

      if (model) watchModels(model);
      disposables.push(ed.getModifiedEditor().onDidChangeCursorPosition(() => emitStatsAndNav()));
      disposablesRef.current = disposables;

      try {
        if (model) {
          monaco.editor.setModelLanguage(model.original, language);
          monaco.editor.setModelLanguage(model.modified, language);
        }
        monaco.editor.setTheme(resolveFormatyTheme(monacoTheme));
      } catch {
        /* ignore */
      }

      window.setTimeout(emitStatsAndNav, 50);
    },
    [emitStatsAndNav, language, monacoTheme, watchModels],
  );

  useEffect(
    () => () => {
      mountedRef.current = false;
      disposablesRef.current.forEach((d) => d.dispose());
      disposablesRef.current = [];
      modelListenersRef.current.forEach((d) => d.dispose());
      modelListenersRef.current = [];
      diffEditorRef.current = null;
    },
    [],
  );

  return (
    <div
      className={`relative h-full min-h-0 overflow-hidden border [--vscode-sash-hoverBorder:var(--edge)] ${outputPanelClass} ${className ?? ""}`}
    >
      <DiffEditor
        height="100%"
        // Stable seeds - never feed live React state back into these props
        original={seedOriginalRef.current}
        modified={seedModifiedRef.current}
        language={language}
        theme={resolveFormatyTheme(monacoTheme)}
        beforeMount={(monaco) => {
          defineFormatyThemes(monaco);
          if (huge) {
            // Disable the language worker so the JSON service does not
            // re-tokenize either side of a >2 MB diff on every keystroke.
            pinNoopJsonWorker();
          }
        }}
        onMount={(ed, monaco) => {
          handleMount(ed, monaco);
          for (const [side, ariaLabel] of [[ed.getOriginalEditor(), "Document A"], [ed.getModifiedEditor(), "Document B"]] as const) {
            side.updateOptions({ ariaLabel });
            // Monaco clears the name whenever it updates its own options.
            side.onDidChangeConfiguration(() => {
              if (!side.getRawOptions().ariaLabel) side.updateOptions({ ariaLabel });
            });
          }
          if (huge) {
            const m = monaco as unknown as typeof import("monaco-editor");
            applyLargeFileOptions(ed.getOriginalEditor(), m);
            applyLargeFileOptions(ed.getModifiedEditor(), m);
          }
        }}
        options={editorOptions}
      />
    </div>
  );
});
