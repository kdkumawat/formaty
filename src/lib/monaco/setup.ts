/**
 * The code editor, bundled with the app, with only the languages Formaty shows. (Its features depend on each other: leaving some out breaks others.) The default of
 * @monaco-editor/react loads all of Monaco from a public CDN, which is slower and does not work offline.
 * Import this before rendering an editor.
 */
import { loader } from "@monaco-editor/react";
import * as api from "monaco-editor/editor/editor.api";
import * as json from "monaco-editor/languages/features/json/register";
import "monaco-editor/features/register.all";
import "monaco-editor/languages/definitions/csharp/register";
import "monaco-editor/languages/definitions/go/register";
import "monaco-editor/languages/definitions/ini/register";
import "monaco-editor/languages/definitions/java/register";
import "monaco-editor/languages/definitions/javascript/register";
import "monaco-editor/languages/definitions/kotlin/register";
import "monaco-editor/languages/definitions/python/register";
import "monaco-editor/languages/definitions/rust/register";
import "monaco-editor/languages/definitions/shell/register";
import "monaco-editor/languages/definitions/sql/register";
import "monaco-editor/languages/definitions/swift/register";
import "monaco-editor/languages/definitions/typescript/register";
import "monaco-editor/languages/definitions/xml/register";
import "monaco-editor/languages/definitions/yaml/register";

// JSON Lines: JSON's colours without its checks, which would mark every line after the first as an error.
api.languages.register({ id: "jsonl" });
api.languages.setMonarchTokensProvider("jsonl", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "string.key.json"],
      [/"(?:[^"\\]|\\.)*"/, "string.value.json"],
      [/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/, "number.json"],
      [/true|false|null/, "keyword.json"],
      [/[{}[\],:]/, "delimiter"],
    ],
  },
});

self.MonacoEnvironment = {
  getWorker: (_id: string, label: string) =>
    label === "json"
      ? new Worker(new URL("../../workers/monacoJson.worker.ts", import.meta.url), { type: "module" })
      : new Worker(new URL("../../workers/monacoEditor.worker.ts", import.meta.url), { type: "module" }),
};

loader.config({ monaco: { ...api, languages: { ...api.languages, json } } as unknown as typeof import("monaco-editor") });
