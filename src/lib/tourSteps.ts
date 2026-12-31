import { displayShortcut } from "@/lib/shortcuts";

/**
 * Guided-tour step definitions for the Formaty workspace.
 *
 * Steps target stable `data-tour` attributes (see guided-tour-spec.md §7) so the
 * tour survives class-name churn. Copy is deliberately concise dev-speak.
 */

export interface TourStep {
  /** Stable step id (also used for analytics). */
  id: string;
  /** Value of the `data-tour` attribute to highlight. Omit for intro-style steps. */
  target?: string;
  /** Small-caps title shown above the body. */
  title: string;
  /** Body copy. */
  body: string;
  /** Centered card without spotlight (intro / finale). */
  centered?: boolean;
}

/** ⌘K on macOS, Ctrl+K elsewhere - shown in the last step. */
const PALETTE_SHORTCUT = displayShortcut("⌘K");

/** Three steps, in the order people work: put data in, pick a result, find the rest. */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "input-editor",
    target: "input-editor",
    title: "Paste your data here",
    body: "JSON, XML, YAML, TOML, CSV or a cURL command. The format is detected for you, and formatting and converting happen on your device.",
  },
  {
    id: "toolbar-menus",
    target: "toolbar-menus",
    title: "Pick what you want back",
    body: "Another format, SQL, types or a schema. Options holds the settings for the result, such as sorted keys and indent.",
  },
  {
    id: "command-palette",
    target: "command-palette",
    title: "Find everything else",
    body: `${PALETTE_SHORTCUT} searches every action. The + button opens Compare and Utils tabs.`,
  },
];
