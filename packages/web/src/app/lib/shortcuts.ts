export interface ShortcutItem {
  keys: string[];
  description: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return target.closest('[contenteditable="true"]') !== null;
}

export function hasOpenDialog(): boolean {
  if (typeof document === "undefined") return false;
  return document.querySelector('[role="dialog"]:not([hidden])') !== null;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function getShortcutGroups(): ShortcutGroup[] {
  const mod = isMacPlatform() ? "⌘" : "Ctrl";
  return [
    {
      title: "Layout & Theme",
      items: [
        { keys: ["T"], description: "Toggle light / dark theme" },
        { keys: ["F"], description: "Toggle full-width reading" },
        { keys: ["W"], description: "Cycle pane layout (3-Pane / 2:1 / Full)" },
        { keys: ["1", "2", "3"], description: "Jump to 3-Pane, Reader 2:1, or Full Width" },
      ],
    },
    {
      title: "Navigation",
      items: [
        { keys: ["/", `${mod}K`], description: "Focus artifact search" },
        { keys: ["J", "K"], description: "Next / previous artifact" },
        { keys: ["H"], description: "Go home & clear URL" },
        { keys: ["?"], description: "Show / hide keyboard shortcuts" },
      ],
    },
    {
      title: "Document & Workspace",
      items: [
        { keys: ["V"], description: "Toggle Preview / Source" },
        { keys: ["E"], description: "Edit artifact (inline Notion editor for Markdown)" },
        { keys: ["D"], description: "New blank Markdown doc" },
        { keys: ["C"], description: "Copy shareable link" },
        { keys: ["O"], description: "Open standalone / raw view" },
        { keys: ["N"], description: "Publish artifact via form / upload" },
        { keys: ["⇧", "N"], description: "New folder" },
      ],
    },
    {
      title: "Markdown Editor",
      items: [
        { keys: ["/"], description: "Open slash command block menu" },
        { keys: [`${mod}S`], description: "Save changes immediately" },
        { keys: [`${mod}K`], description: "Add or edit link on selection" },
      ],
    },
  ];
}
