"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
import type { JsonEditorProps } from "@/components/JsonEditor";

/** Kept after the first load, so later editors appear at once. */
let loaded: ComponentType<JsonEditorProps> | null = null;

/** Above this a plain text box is slower to lay out than waiting for the editor. */
const MAX_PLAIN_CHARS = 200_000;

function caretOf(el: HTMLTextAreaElement) {
  const before = el.value.slice(0, el.selectionStart);
  const line = before.split("\n").length;
  return { line, column: before.length - before.lastIndexOf("\n") };
}

/**
 * JsonEditor (Monaco, about 1 MB) with a plain text box in its place until it has loaded, so text can be read,
 * typed and pasted right away. The box hands over its text, focus and cursor.
 */
export function CodeEditor(props: JsonEditorProps) {
  const { value, onChange, readOnly, className, fontSize = 13, wordWrap = "on", hideLineNumbers, plain, ariaLabel, onPaste, onCursorChange, onEditorMount } = props;
  const [Editor, setEditor] = useState<ComponentType<JsonEditorProps> | null>(() => loaded);
  const [ready, setReady] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (loaded) return;
    let gone = false;
    import("@/components/JsonEditor").then(
      (m) => {
        loaded = m.JsonEditor;
        if (!gone) setEditor(() => m.JsonEditor);
      },
      () => {
        /* No connection: the text box stays and works. */
      },
    );
    return () => {
      gone = true;
    };
  }, []);

  return (
    <div className={`relative ${className ?? ""} h-full min-h-0`}>
      {Editor && (
        <Editor
          {...props}
          onEditorMount={(api) => {
            onEditorMount?.(api);
            const box = boxRef.current;
            if (box && document.activeElement === box) {
              const { line, column } = caretOf(box);
              api.goToLine(line, column);
            }
            setReady(true);
          }}
        />
      )}
      {!ready && value.length < MAX_PLAIN_CHARS && (
        <textarea
          ref={boxRef}
          aria-label={ariaLabel ?? (readOnly ? "Result" : "Input")}
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            const box = e.currentTarget;
            if (onPaste) window.setTimeout(() => onPaste(box.value));
          }}
          onSelect={(e) => {
            const { line, column } = caretOf(e.currentTarget);
            onCursorChange?.(line, column);
          }}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap={wordWrap === "on" ? "soft" : "off"}
          // The editor's own metrics, so the text stays put when it takes over.
          style={{ fontSize, lineHeight: `${Math.round(fontSize * 1.6)}px`, paddingLeft: plain ? 12 : hideLineNumbers ? 0 : 70 }}
          className="absolute inset-0 h-full w-full resize-none border border-[var(--workspace-border)] bg-[var(--sunk)] py-1.5 pr-3 font-mono text-[var(--workspace-text)] outline-none"
        />
      )}
    </div>
  );
}
