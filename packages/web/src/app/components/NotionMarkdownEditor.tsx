import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from "solid-js";
import {
  createMarkdownEditorExtensions,
  filterSlashCommands,
  normalizeMarkdownOutput,
  type SlashCommandIcon,
  type SlashCommandItem,
} from "../lib/markdown-editor-extensions.js";
import { isMacPlatform } from "../lib/shortcuts.js";
import { ApiError } from "../lib/api.js";
import {
  CheckIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  LinkIcon,
  PlusIcon,
  TrashIcon,
  UnlinkIcon,
} from "./Icons.js";

export interface NotionMarkdownEditorHandle {
  flushSave: () => Promise<void>;
  focus: () => void;
  resetContent: (title: string, content: string) => void;
  getDraft: () => { title: string; content: string };
}

export interface NotionMarkdownEditorProps {
  docId: string;
  title: string;
  content: string;
  isDraft?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  /** Halts debounced autosave and Cmd/Ctrl+S saves while a 409 conflict banner is active. */
  paused?: boolean;
  onSave: (payload: { title: string; content: string }) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onDraftChange?: (draft: { title: string; content: string }) => void;
  onHandle?: (handle: NotionMarkdownEditorHandle | null) => void;
}

type SaveStatus =
  | "saved"
  | "dirty"
  | "saving"
  | "error"
  | "conflict"
  | "draft-empty";

interface SlashMenuState {
  open: boolean;
  from: number;
  to: number;
  query: string;
  top: number;
  left: number;
  flipUp: boolean;
  fromSlashKey: boolean;
}

interface BubbleState {
  open: boolean;
  top: number;
  left: number;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  linkHref: string;
  blockLabel: string;
}

interface HoveredBlockState {
  pos: number;
  index: number;
  count: number;
  top: number;
  nodeType: string;
}

interface TableBarState {
  open: boolean;
  top: number;
  left: number;
}

const AUTOSAVE_DEBOUNCE_MS = 5000;

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

function isVersionConflictError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 409 && err.code === "VERSION_CONFLICT";
  }
  if (err && typeof err === "object") {
    const rec = err as { status?: unknown; code?: unknown };
    return rec.status === 409 && rec.code === "VERSION_CONFLICT";
  }
  return false;
}

function getBlockLabel(editor: Editor): string {
  if (editor.isActive("heading", { level: 1 })) return "H1";
  if (editor.isActive("heading", { level: 2 })) return "H2";
  if (editor.isActive("heading", { level: 3 })) return "H3";
  if (editor.isActive("heading", { level: 4 })) return "H4";
  if (editor.isActive("bulletList")) return "Bullet";
  if (editor.isActive("orderedList")) return "Numbered";
  if (editor.isActive("taskList")) return "To-do";
  if (editor.isActive("blockquote")) return "Quote";
  return "Text";
}

function SlashBadge(props: { icon: SlashCommandIcon }) {
  const glyph = () => {
    switch (props.icon) {
      case "text":
        return "T";
      case "h1":
        return "H1";
      case "h2":
        return "H2";
      case "h3":
        return "H3";
      case "bullet":
        return "•";
      case "ordered":
        return "1.";
      case "todo":
        return "☑";
      case "quote":
        return "“";
      case "code":
        return "</>";
      case "mermaid":
        return "◇";
      case "table":
        return "⊞";
      case "divider":
        return "—";
    }
  };

  return <span class="art-notion-slash-badge">{glyph()}</span>;
}

export function NotionMarkdownEditor(props: NotionMarkdownEditorProps) {
  const modKey = isMacPlatform() ? "⌘" : "Ctrl+";

  const [titleDraft, setTitleDraft] = createSignal(() => props.title);
  const [saveStatus, setSaveStatus] = createSignal<SaveStatus>(() =>
    props.isDraft ? "draft-empty" : "saved"
  );
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [wordCount, setWordCount] = createSignal(() => countWords(props.content));

  const [slash, setSlash] = createSignal<SlashMenuState>({
    open: false,
    from: 0,
    to: 0,
    query: "",
    top: 0,
    left: 0,
    flipUp: false,
    fromSlashKey: false,
  });
  const [slashIndex, setSlashIndex] = createSignal(0);

  const [bubble, setBubble] = createSignal<BubbleState>({
    open: false,
    top: 0,
    left: 0,
    bold: false,
    italic: false,
    strike: false,
    code: false,
    link: false,
    linkHref: "",
    blockLabel: "Text",
  });
  const [turnIntoOpen, setTurnIntoOpen] = createSignal(false);
  const [linkMode, setLinkMode] = createSignal(false);
  const [linkUrlInput, setLinkUrlInput] = createSignal("");

  const [hoveredBlock, setHoveredBlock] = createSignal<HoveredBlockState | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = createSignal(false);
  const [tableBar, setTableBar] = createSignal<TableBarState>({
    open: false,
    top: 0,
    left: 0,
  });

  let surfaceRef: HTMLDivElement | undefined;
  let editorMountRef: HTMLDivElement | undefined;
  let titleInputRef: HTMLTextAreaElement | undefined;
  let linkInputRef: HTMLInputElement | undefined;
  let slashListRef: HTMLDivElement | undefined;

  let editor: Editor | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let activeSavePromise: Promise<void> | null = null;
  let pendingResave = false;
  let suppressDirty = false;
  let lastSavedTitle = "";
  let lastSavedContent = "";
  let loadedDocId = "";
  let initialMounted = false;

  const filteredSlashCommands = createMemo(() =>
    filterSlashCommands(slash().query)
  );

  const groupedSlashCommands = createMemo(() => {
    const items = filteredSlashCommands();
    const groups: Array<{
      label: string;
      items: Array<{ item: SlashCommandItem; flatIndex: number }>;
    }> = [];
    const byGroup = new Map<
      string,
      Array<{ item: SlashCommandItem; flatIndex: number }>
    >();

    items.forEach((item, idx) => {
      const existing = byGroup.get(item.group) ?? [];
      existing.push({ item, flatIndex: idx });
      byGroup.set(item.group, existing);
    });

    for (const [label, entries] of byGroup) {
      groups.push({ label, items: entries });
    }
    return groups;
  });

  function autoSizeTitle(el: HTMLTextAreaElement | undefined) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 44)}px`;
  }

  function currentMarkdown(): string {
    if (!editor) return normalizeMarkdownOutput(props.content);
    return normalizeMarkdownOutput(editor.getMarkdown());
  }

  function isContentDirty(): boolean {
    const cleanTitle = titleDraft().trim();
    const cleanMd = currentMarkdown();
    return cleanTitle !== lastSavedTitle.trim() || cleanMd !== lastSavedContent;
  }

  function closeSlashMenu() {
    if (slash().open) {
      setSlash((prev) => ({ ...prev, open: false, query: "" }));
      setSlashIndex(0);
    }
  }

  function computeRelativePos(rect: { left: number; top: number; bottom: number }) {
    if (!surfaceRef) return { top: 0, left: 0, flipUp: false };
    const host = surfaceRef.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipUp = spaceBelow < 320 && rect.top > 320;
    const left = Math.max(
      0,
      Math.min(rect.left - host.left, Math.max(0, host.width - 280))
    );
    const top = flipUp ? rect.top - host.top - 8 : rect.bottom - host.top + 6;
    return { top, left, flipUp };
  }

  function openSlashAtSelection(fromSlashKey: boolean, from?: number, to?: number, query = "") {
    if (!editor) return;
    const sel = editor.state.selection;
    const posFrom = from ?? sel.from;
    const posTo = to ?? sel.to;
    try {
      const coords = editor.view.coordsAtPos(posTo);
      const pos = computeRelativePos(coords);
      setSlash({
        open: true,
        from: posFrom,
        to: posTo,
        query,
        top: pos.top,
        left: pos.left,
        flipUp: pos.flipUp,
        fromSlashKey,
      });
      setSlashIndex(0);
      setBubble((prev) => ({ ...prev, open: false }));
      setBlockMenuOpen(false);
    } catch {
      // ignore if coords unavailable during layout
    }
  }

  function detectSlashTrigger(ed: Editor) {
    const { state } = ed;
    const { selection } = state;
    if (!selection.empty) {
      closeSlashMenu();
      return;
    }

    const $from = selection.$from;
    if ($from.parent.type.name === "codeBlock") {
      closeSlashMenu();
      return;
    }

    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
    const match = textBefore.match(/(?:^|\s)\/([a-z0-9-]*)$/i);
    if (!match) {
      closeSlashMenu();
      return;
    }

    const query = match[1] ?? "";
    const slashStartOffset = textBefore.lastIndexOf("/");
    const blockStart = $from.start();
    const from = blockStart + slashStartOffset;
    const to = selection.from;
    openSlashAtSelection(true, from, to, query);
  }

  function executeSlashCommand(item: SlashCommandItem) {
    if (!editor) return;
    const st = slash();
    closeSlashMenu();

    if (st.fromSlashKey && st.to > st.from) {
      editor.chain().focus().deleteRange({ from: st.from, to: st.to }).run();
    }
    item.run(editor);
  }

  function updateBubbleAndTableBars(ed: Editor) {
    if (!surfaceRef) return;
    const host = surfaceRef.getBoundingClientRect();

    // Update contextual table toolbar
    if (ed.isActive("table")) {
      try {
        const domAtPos = ed.view.domAtPos(ed.state.selection.from);
        const nodeEl =
          domAtPos.node instanceof HTMLElement
            ? domAtPos.node
            : domAtPos.node.parentElement;
        const tableEl = nodeEl?.closest("table");
        if (tableEl) {
          const rect = tableEl.getBoundingClientRect();
          setTableBar({
            open: true,
            top: Math.max(0, rect.top - host.top - 36),
            left: Math.max(0, rect.left - host.left),
          });
        }
      } catch {
        setTableBar((prev) => ({ ...prev, open: false }));
      }
    } else if (tableBar().open) {
      setTableBar((prev) => ({ ...prev, open: false }));
    }

    // Update selection bubble toolbar
    const { selection } = ed.state;
    const isTextSel =
      selection instanceof TextSelection &&
      !selection.empty &&
      !ed.isActive("codeBlock") &&
      !slash().open;

    if (!isTextSel) {
      if (bubble().open) {
        setBubble((prev) => ({ ...prev, open: false }));
        setTurnIntoOpen(false);
        setLinkMode(false);
      }
      return;
    }

    try {
      const start = ed.view.coordsAtPos(selection.from);
      const end = ed.view.coordsAtPos(selection.to);
      const midX = (start.left + end.left) / 2 - host.left;
      const topY = Math.min(start.top, end.top) - host.top - 48;
      const clampedLeft = Math.max(12, Math.min(midX, Math.max(12, host.width - 12)));
      const clampedTop = Math.max(4, topY);
      const linkAttrs = ed.getAttributes("link") as { href?: string };

      setBubble({
        open: true,
        top: clampedTop,
        left: clampedLeft,
        bold: ed.isActive("bold"),
        italic: ed.isActive("italic"),
        strike: ed.isActive("strike"),
        code: ed.isActive("code"),
        link: ed.isActive("link"),
        linkHref: linkAttrs?.href ?? "",
        blockLabel: getBlockLabel(ed),
      });
    } catch {
      setBubble((prev) => ({ ...prev, open: false }));
    }
  }

  function clearSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  async function performSaveNow(): Promise<void> {
    clearSaveTimer();

    if (props.paused) {
      pendingResave = false;
      return;
    }

    if (activeSavePromise) {
      pendingResave = true;
      await activeSavePromise;
      return;
    }

    const cleanTitle = titleDraft().trim();
    const cleanMd = currentMarkdown();

    if (!cleanTitle || !cleanMd.trim()) {
      setSaveStatus("draft-empty");
      props.onDirtyChange?.(false);
      return;
    }

    if (cleanTitle === lastSavedTitle.trim() && cleanMd === lastSavedContent) {
      setSaveStatus("saved");
      props.onDirtyChange?.(false);
      return;
    }

    setSaveStatus("saving");
    setSaveError(null);

    const run = (async () => {
      let hadConflict = false;
      try {
        await props.onSave({ title: cleanTitle, content: cleanMd });
        lastSavedTitle = cleanTitle;
        lastSavedContent = cleanMd;
        const stillDirty =
          titleDraft().trim() !== lastSavedTitle.trim() ||
          currentMarkdown() !== lastSavedContent;
        setSaveStatus(stillDirty ? "dirty" : "saved");
        props.onDirtyChange?.(stillDirty);
      } catch (err) {
        if (isVersionConflictError(err)) {
          hadConflict = true;
          clearSaveTimer();
          pendingResave = false;
          setSaveStatus("conflict");
          setSaveError("Version conflict — autosave paused");
          props.onDirtyChange?.(true);
        } else {
          setSaveStatus("error");
          setSaveError(err instanceof Error ? err.message : "Failed to save");
          props.onDirtyChange?.(true);
        }
      } finally {
        activeSavePromise = null;
        if (pendingResave) {
          pendingResave = false;
          if (!hadConflict && !props.paused && isContentDirty()) {
            void performSaveNow();
          }
        }
      }
    })();

    activeSavePromise = run;
    await run;
  }

  function scheduleAutosave(overrideTitle?: string) {
    if (suppressDirty) return;
    const rawTitle = overrideTitle ?? titleDraft();
    const cleanTitle = rawTitle.trim();
    const cleanMd = currentMarkdown();
    props.onDraftChange?.({ title: rawTitle, content: cleanMd });

    if (!cleanTitle || !cleanMd.trim()) {
      clearSaveTimer();
      if (!props.paused) {
        setSaveStatus("draft-empty");
      }
      props.onDirtyChange?.(false);
      return;
    }

    if (props.paused) {
      clearSaveTimer();
      pendingResave = false;
      setSaveStatus("conflict");
      setSaveError("Version conflict — autosave paused");
      props.onDirtyChange?.(true);
      return;
    }

    if (cleanTitle === lastSavedTitle.trim() && cleanMd === lastSavedContent) {
      clearSaveTimer();
      setSaveStatus("saved");
      props.onDirtyChange?.(false);
      return;
    }

    setSaveStatus("dirty");
    setSaveError(null);
    props.onDirtyChange?.(true);

    clearSaveTimer();
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!props.paused) {
        void performSaveNow();
      }
    }, AUTOSAVE_DEBOUNCE_MS);
  }

  function resetContent(nextTitle: string, nextContent: string) {
    clearSaveTimer();
    pendingResave = false;
    suppressDirty = true;

    setTitleDraft(nextTitle);

    if (editor) {
      const incomingNormalized = normalizeMarkdownOutput(nextContent);
      const needsEditorReplace = incomingNormalized !== currentMarkdown();
      if (needsEditorReplace) {
        editor.commands.setContent(nextContent, {
          contentType: "markdown",
          emitUpdate: false,
        });
        closeSlashMenu();
        setBlockMenuOpen(false);
        setHoveredBlock(null);
        setBubble((prev) => ({ ...prev, open: false }));
        setTableBar((prev) => ({ ...prev, open: false }));
      }
      lastSavedTitle = nextTitle;
      lastSavedContent = normalizeMarkdownOutput(editor.getMarkdown());
      setWordCount(countWords(editor.getText()));
    } else {
      lastSavedTitle = nextTitle;
      lastSavedContent = normalizeMarkdownOutput(nextContent);
      setWordCount(countWords(nextContent));
    }

    const isEmptyDraft =
      Boolean(props.isDraft) && !nextTitle.trim() && !nextContent.trim();
    setSaveStatus(isEmptyDraft ? "draft-empty" : "saved");
    setSaveError(null);
    props.onDirtyChange?.(false);

    queueMicrotask(() => {
      suppressDirty = false;
      autoSizeTitle(titleInputRef);
    });
  }

  function handleSurfaceMouseMove(e: MouseEvent) {
    if (!editor || !surfaceRef || blockMenuOpen()) return;
    const proseEl = editor.view.dom;
    const hostRect = surfaceRef.getBoundingClientRect();
    const children = Array.from(proseEl.children) as HTMLElement[];
    if (children.length === 0) {
      setHoveredBlock(null);
      return;
    }

    let matchedIdx = -1;
    let matchedEl: HTMLElement | null = null;
    for (let i = 0; i < children.length; i++) {
      const rect = children[i].getBoundingClientRect();
      if (e.clientY >= rect.top - 6 && e.clientY <= rect.bottom + 6) {
        matchedIdx = i;
        matchedEl = children[i];
        break;
      }
    }

    if (!matchedEl || matchedIdx === -1) return;

    const doc = editor.state.doc;
    if (matchedIdx >= doc.childCount) return;

    let pos = 0;
    for (let i = 0; i < matchedIdx; i++) {
      pos += doc.child(i).nodeSize;
    }
    const node = doc.child(matchedIdx);
    const rect = matchedEl.getBoundingClientRect();
    setHoveredBlock({
      pos,
      index: matchedIdx,
      count: doc.childCount,
      top: rect.top - hostRect.top + 3,
      nodeType: node.type.name,
    });
  }

  function handleInsertBlockBelow(block: HoveredBlockState) {
    if (!editor) return;
    const doc = editor.state.doc;
    const node = doc.nodeAt(block.pos);
    if (!node) return;
    const insertPos = block.pos + node.nodeSize;
    editor
      .chain()
      .focus()
      .insertContentAt(insertPos, { type: "paragraph" })
      .setTextSelection(insertPos + 1)
      .run();
    queueMicrotask(() => {
      openSlashAtSelection(false);
    });
  }

  function handleBlockAction(
    action:
      | "paragraph"
      | "h1"
      | "h2"
      | "h3"
      | "bulletList"
      | "orderedList"
      | "taskList"
      | "blockquote"
      | "codeBlock"
      | "moveUp"
      | "moveDown"
      | "duplicate"
      | "delete"
  ) {
    const block = hoveredBlock();
    if (!editor || !block) return;
    setBlockMenuOpen(false);

    const { state, view } = editor;
    const doc = state.doc;
    if (block.index < 0 || block.index >= doc.childCount) return;
    const node = doc.child(block.index);
    const from = block.pos;
    const to = from + node.nodeSize;

    if (action === "delete") {
      if (doc.childCount === 1) {
        editor.chain().focus().clearContent().run();
      } else {
        view.dispatch(state.tr.delete(from, to));
        editor.commands.focus();
      }
      setHoveredBlock(null);
      return;
    }

    if (action === "duplicate") {
      const copy = node.type.create(node.attrs, node.content, node.marks);
      view.dispatch(state.tr.insert(to, copy));
      editor.commands.focus();
      return;
    }

    if (action === "moveUp" && block.index > 0) {
      const prevNode = doc.child(block.index - 1);
      const prevPos = from - prevNode.nodeSize;
      const tr = state.tr.delete(from, to).insert(prevPos, node);
      view.dispatch(tr);
      editor.commands.focus();
      return;
    }

    if (action === "moveDown" && block.index < doc.childCount - 1) {
      const nextNode = doc.child(block.index + 1);
      const afterNext = to + nextNode.nodeSize;
      const tr = state.tr.insert(afterNext, node).delete(from, to);
      view.dispatch(tr);
      editor.commands.focus();
      return;
    }

    // Focus inside the block before transforming its type
    const innerPos = Math.min(from + 1, Math.max(1, doc.content.size - 1));
    const chain = editor.chain().focus().setTextSelection(innerPos);
    switch (action) {
      case "paragraph":
        chain.setParagraph().run();
        break;
      case "h1":
        chain.setHeading({ level: 1 }).run();
        break;
      case "h2":
        chain.setHeading({ level: 2 }).run();
        break;
      case "h3":
        chain.setHeading({ level: 3 }).run();
        break;
      case "bulletList":
        chain.toggleBulletList().run();
        break;
      case "orderedList":
        chain.toggleOrderedList().run();
        break;
      case "taskList":
        chain.toggleTaskList().run();
        break;
      case "blockquote":
        chain.toggleBlockquote().run();
        break;
      case "codeBlock":
        chain.setCodeBlock({ language: "typescript" }).run();
        break;
    }
  }

  function applyLinkFromInput() {
    if (!editor) return;
    const raw = linkUrlInput().trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else {
      const href = /^(https?:\/\/|mailto:|\/|#)/i.test(raw)
        ? raw
        : `https://${raw}`;
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    setLinkMode(false);
  }

  function openLinkEditor() {
    if (!editor) return;
    const existing = (editor.getAttributes("link") as { href?: string })?.href ?? "";
    setLinkUrlInput(existing);
    setTurnIntoOpen(false);
    setLinkMode(true);
    queueMicrotask(() => {
      linkInputRef?.focus();
      linkInputRef?.select();
    });
  }

  onSettled(() => {
    if (!editorMountRef) return;

    const ed = new Editor({
      element: editorMountRef,
      extensions: createMarkdownEditorExtensions({
        placeholder: props.placeholder,
      }),
      content: props.content,
      contentType: "markdown",
      autofocus: false,
      editorProps: {
        attributes: {
          class: "art-prose art-notion-prose focus:outline-none",
          spellcheck: "true",
        },
        handleKeyDown(_view, event) {
          // Handle Cmd/Ctrl+K for inline links when text is selected
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            event.key.toLowerCase() === "k"
          ) {
            if (editor && !editor.state.selection.empty && !editor.isActive("codeBlock")) {
              event.preventDefault();
              event.stopPropagation();
              openLinkEditor();
              return true;
            }
          }

          if (!slash().open) return false;

          const items = filteredSlashCommands();
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (items.length > 0) {
              setSlashIndex((i) => (i + 1) % items.length);
            }
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            if (items.length > 0) {
              setSlashIndex((i) => (i - 1 + items.length) % items.length);
            }
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            if (items.length > 0) {
              event.preventDefault();
              const chosen = items[Math.min(slashIndex(), items.length - 1)];
              if (chosen) executeSlashCommand(chosen);
              return true;
            }
            closeSlashMenu();
            return false;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            closeSlashMenu();
            return true;
          }
          return false;
        },
      },
      onUpdate({ editor: updated }) {
        setWordCount(countWords(updated.getText()));
        detectSlashTrigger(updated);
        updateBubbleAndTableBars(updated);
        scheduleAutosave();
      },
      onSelectionUpdate({ editor: updated }) {
        detectSlashTrigger(updated);
        updateBubbleAndTableBars(updated);
      },
      onBlur() {
        // Slight delay so clicks on floating menus run before closing
        setTimeout(() => {
          if (!surfaceRef?.contains(document.activeElement)) {
            setTurnIntoOpen(false);
          }
        }, 120);
      },
    });

    editor = ed;
    initialMounted = true;
    // Record canonical baseline right after Tiptap parses the initial Markdown
    lastSavedTitle = props.title;
    lastSavedContent = normalizeMarkdownOutput(ed.getMarkdown());
    loadedDocId = props.docId;
    setWordCount(countWords(ed.getText()));
    autoSizeTitle(titleInputRef);

    if (props.autoFocus) {
      queueMicrotask(() => {
        if (!editor) return;
        const active = document.activeElement;
        if (active && surfaceRef?.contains(active)) return;
        if (props.isDraft && !titleDraft().trim()) {
          titleInputRef?.focus();
        } else if (active !== titleInputRef) {
          ed.commands.focus("start");
        }
      });
    }

    const handle: NotionMarkdownEditorHandle = {
      flushSave: () => performSaveNow(),
      focus: () => ed.commands.focus(),
      resetContent,
      getDraft: () => ({
        title: titleDraft().trim(),
        content: currentMarkdown(),
      }),
    };
    props.onHandle?.(handle);

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!props.paused) {
          void performSaveNow();
        }
      }
    };

    const onGlobalPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (blockMenuOpen() && !surfaceRef?.contains(target)) {
        setBlockMenuOpen(false);
      }
      if (slash().open && !surfaceRef?.contains(target)) {
        closeSlashMenu();
      }
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const status = saveStatus();
      if (status === "dirty" || status === "saving" || status === "error") {
        e.preventDefault();
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    window.addEventListener("pointerdown", onGlobalPointerDown);
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      window.removeEventListener("keydown", onGlobalKeyDown);
      window.removeEventListener("pointerdown", onGlobalPointerDown);
      window.removeEventListener("beforeunload", onBeforeUnload);
      clearSaveTimer();
      props.onHandle?.(null);
      ed.destroy();
      editor = null;
    };
  });

  // Reset editor cleanly if switching to a different docId while mounted.
  // If a new draft was just created and promoted to a real ID with identical content,
  // adopt the new ID seamlessly without resetting ProseMirror's cursor or undo history.
  createEffect(
    () => ({ id: props.docId, title: props.title, content: props.content, isDraft: props.isDraft }),
    ({ id, title, content, isDraft }) => {
      if (!editor || !initialMounted || id === loadedDocId) return;
      const incomingNormalized = normalizeMarkdownOutput(content);
      const sameContent =
        incomingNormalized === currentMarkdown() &&
        title.trim() === titleDraft().trim();

      if (sameContent) {
        loadedDocId = id;
        lastSavedTitle = title;
        lastSavedContent = incomingNormalized;
        return;
      }

      clearSaveTimer();
      pendingResave = false;
      suppressDirty = true;
      loadedDocId = id;
      setTitleDraft(title);
      editor.commands.setContent(content, { contentType: "markdown", emitUpdate: false });
      lastSavedTitle = title;
      lastSavedContent = normalizeMarkdownOutput(editor.getMarkdown());
      setWordCount(countWords(editor.getText()));
      setSaveStatus(isDraft ? "draft-empty" : "saved");
      setSaveError(null);
      props.onDirtyChange?.(false);
      closeSlashMenu();
      setBlockMenuOpen(false);
      setHoveredBlock(null);
      queueMicrotask(() => {
        suppressDirty = false;
        autoSizeTitle(titleInputRef);
      });
    },
    { defer: true }
  );

  // Sync conflict-paused state cleanly without spurious re-runs (runs on mount too when paused=true)
  const isPaused = createMemo(() => Boolean(props.paused));
  createEffect(
    () => isPaused(),
    (paused, prevPaused) => {
      if (paused) {
        clearSaveTimer();
        pendingResave = false;
        setSaveStatus("conflict");
        setSaveError("Version conflict — autosave paused");
      } else if (prevPaused === true) {
        const dirty = isContentDirty();
        setSaveStatus(dirty ? "dirty" : "saved");
        setSaveError(null);
        props.onDirtyChange?.(dirty);
      }
    }
  );

  // Keep active slash item scrolled into view
  createEffect(
    () => ({ idx: slashIndex(), open: slash().open }),
    ({ idx, open }) => {
      if (!open || !slashListRef) return;
      const el = slashListRef.querySelector<HTMLElement>(`[data-slash-idx="${idx}"]`);
      el?.scrollIntoView({ block: "nearest" });
    }
  );

  return (
    <div class="art-notion-shell">
      {/* Subtle Top Editor Status & Quick-Insert Strip */}
      <div class="art-notion-statusbar">
        <div class="flex items-center gap-2 min-w-0">
          <span
            class={[
              "art-notion-status-pill",
              {
                "is-saved": saveStatus() === "saved",
                "is-dirty": saveStatus() === "dirty",
                "is-saving": saveStatus() === "saving",
                "is-error": saveStatus() === "error",
                "is-conflict": saveStatus() === "conflict",
                "is-draft": saveStatus() === "draft-empty",
              },
            ]}
          >
            <span class="art-notion-status-dot" />
            <span>
              {saveStatus() === "saved"
                ? "Saved"
                : saveStatus() === "saving"
                  ? "Saving…"
                  : saveStatus() === "dirty"
                    ? "Unsaved changes"
                    : saveStatus() === "conflict"
                      ? "Version conflict · autosave paused"
                      : saveStatus() === "error"
                        ? saveError() || "Save failed"
                        : props.isDraft
                          ? "New draft — start writing to publish"
                          : "Add title & content to save"}
            </span>
          </span>

          <Show when={saveStatus() === "error" && !props.paused}>
            <button
              type="button"
              class="text-xs font-medium text-[var(--accent)] hover:underline bg-transparent border-0 p-0 cursor-pointer"
              onClick={() => void performSaveNow()}
            >
              Retry
            </button>
          </Show>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <span class="hidden sm:inline font-mono text-[11px] text-[var(--text-muted)]">
            {wordCount()} {wordCount() === 1 ? "word" : "words"}
          </span>

          <button
            type="button"
            class="art-btn art-btn-ghost art-btn-sm h-7 px-2 text-xs"
            title="Insert block (/)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!editor) return;
              editor.commands.focus();
              openSlashAtSelection(false);
            }}
          >
            <PlusIcon class="w-3.5 h-3.5" />
            <span>Insert</span>
          </button>

          <Show
            when={
              (saveStatus() === "dirty" || saveStatus() === "error") &&
              !props.paused
            }
          >
            <button
              type="button"
              class="art-btn art-btn-primary art-btn-sm h-7 px-2.5 text-xs"
              onClick={() => void performSaveNow()}
            >
              <CheckIcon class="w-3 h-3" />
              <span>{props.isDraft ? "Publish" : "Save"}</span>
            </button>
          </Show>

          <span class="hidden md:inline font-mono text-[10.5px] text-[var(--text-muted)]">
            {modKey}S
          </span>
        </div>
      </div>

      {/* Inline Editable Document Title (hero serif for new drafts; clean metadata row for existing docs) */}
      <Show
        when={props.isDraft}
        fallback={
          <div class="art-notion-meta-title">
            <label for={`doc-title-${props.docId}`} class="art-notion-meta-label">
              Title
            </label>
            <input
              id={`doc-title-${props.docId}`}
              type="text"
              class="art-notion-meta-input"
              placeholder="Untitled document"
              value={titleDraft()}
              onInput={(e) => {
                const nextTitle = e.currentTarget.value;
                setTitleDraft(nextTitle);
                scheduleAutosave(nextTitle);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (editor) {
                    editor.view.dom.focus();
                    editor.commands.focus("start");
                  }
                }
              }}
            />
          </div>
        }
      >
        <div class="art-notion-title-wrap">
          <textarea
            ref={(el) => {
              titleInputRef = el;
              autoSizeTitle(el);
            }}
            rows={1}
            class="art-notion-title-input"
            placeholder="Untitled document"
            aria-label="Document title"
            value={titleDraft()}
            onInput={(e) => {
              const nextTitle = e.currentTarget.value;
              setTitleDraft(nextTitle);
              autoSizeTitle(e.currentTarget);
              scheduleAutosave(nextTitle);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (editor) {
                  editor.view.dom.focus();
                  editor.commands.focus("start");
                } else {
                  const pm = editorMountRef?.querySelector<HTMLElement>(".ProseMirror");
                  pm?.focus();
                }
              }
            }}
          />
        </div>
      </Show>

      {/* Main Editable Canvas with Floating Notion Controls */}
      <div
        ref={(el) => {
          surfaceRef = el;
        }}
        class="art-notion-surface"
        onMouseMove={(e) => handleSurfaceMouseMove(e)}
        onMouseLeave={() => {
          if (!blockMenuOpen()) setHoveredBlock(null);
        }}
      >
        {/* Left Gutter Block Handle (+ and ⋮⋮) */}
        <Show when={hoveredBlock()}>
          {(block) => (
            <div
              class="art-notion-gutter hidden md:flex"
              style={{ top: `${block().top}px` }}
            >
              <button
                type="button"
                class="art-notion-gutter-btn"
                title="Add block below"
                aria-label="Add block below"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleInsertBlockBelow(block())}
              >
                <PlusIcon class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                class="art-notion-gutter-btn"
                title="Block actions"
                aria-label="Block actions"
                aria-expanded={blockMenuOpen() ? "true" : "false"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  closeSlashMenu();
                  setBlockMenuOpen((v) => !v);
                }}
              >
                <GripVerticalIcon class="w-3.5 h-3.5" />
              </button>

              {/* Block Actions Popover */}
              <Show when={blockMenuOpen()}>
                <div
                  class="art-notion-block-menu"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  <div class="art-notion-menu-label">Turn into</div>
                  <div class="grid grid-cols-2 gap-0.5 px-1">
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("paragraph")}
                    >
                      Text
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("h1")}
                    >
                      Heading 1
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("h2")}
                    >
                      Heading 2
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("h3")}
                    >
                      Heading 3
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("bulletList")}
                    >
                      Bullet list
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("orderedList")}
                    >
                      Numbered
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("taskList")}
                    >
                      To-do list
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item"
                      onClick={() => handleBlockAction("blockquote")}
                    >
                      Quote
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item col-span-2"
                      onClick={() => handleBlockAction("codeBlock")}
                    >
                      Code block
                    </button>
                  </div>

                  <div class="art-notion-menu-divider" />

                  <div class="px-1 space-y-0.5">
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      disabled={block().index === 0}
                      onClick={() => handleBlockAction("moveUp")}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      disabled={block().index >= block().count - 1}
                      onClick={() => handleBlockAction("moveDown")}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => handleBlockAction("duplicate")}
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item art-notion-block-item-danger w-full"
                      onClick={() => handleBlockAction("delete")}
                    >
                      <TrashIcon class="w-3 h-3" />
                      <span>Delete block</span>
                    </button>
                  </div>
                </div>
              </Show>
            </div>
          )}
        </Show>

        {/* Contextual Table Controls Bar */}
        <Show when={tableBar().open}>
          <div
            class="art-notion-table-bar"
            style={{ top: `${tableBar().top}px`, left: `${tableBar().left}px` }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              type="button"
              class="art-notion-table-btn"
              onClick={() => editor?.chain().focus().addRowAfter().run()}
            >
              + Row
            </button>
            <button
              type="button"
              class="art-notion-table-btn"
              onClick={() => editor?.chain().focus().addColumnAfter().run()}
            >
              + Col
            </button>
            <button
              type="button"
              class="art-notion-table-btn"
              onClick={() => editor?.chain().focus().deleteRow().run()}
            >
              − Row
            </button>
            <button
              type="button"
              class="art-notion-table-btn"
              onClick={() => editor?.chain().focus().deleteColumn().run()}
            >
              − Col
            </button>
            <span class="art-notion-bubble-sep" />
            <button
              type="button"
              class="art-notion-table-btn is-danger"
              onClick={() => editor?.chain().focus().deleteTable().run()}
            >
              Delete table
            </button>
          </div>
        </Show>

        {/* Floating Selection Bubble Toolbar */}
        <Show when={bubble().open}>
          <div
            class="art-notion-bubble"
            style={{
              top: `${bubble().top}px`,
              left: `${bubble().left}px`,
            }}
            onMouseDown={(e) => {
              if (!(e.target instanceof HTMLInputElement)) {
                e.preventDefault();
              }
            }}
          >
            <Show
              when={!linkMode()}
              fallback={
                <form
                  class="flex items-center gap-1 px-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    applyLinkFromInput();
                  }}
                >
                  <input
                    ref={(el) => {
                      linkInputRef = el;
                    }}
                    type="text"
                    class="art-notion-link-input"
                    placeholder="https://…"
                    value={linkUrlInput()}
                    onInput={(e) => setLinkUrlInput(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setLinkMode(false);
                        editor?.commands.focus();
                      }
                    }}
                  />
                  <button type="submit" class="art-notion-bubble-btn is-active">
                    Apply
                  </button>
                  <Show when={bubble().link}>
                    <button
                      type="button"
                      class="art-notion-bubble-btn"
                      title="Remove link"
                      aria-label="Remove link"
                      onClick={() => {
                        editor?.chain().focus().extendMarkRange("link").unsetLink().run();
                        setLinkMode(false);
                      }}
                    >
                      <UnlinkIcon class="w-3.5 h-3.5" />
                    </button>
                  </Show>
                </form>
              }
            >
              <div class="relative">
                <button
                  type="button"
                  class="art-notion-bubble-btn gap-1 px-2"
                  onClick={() => setTurnIntoOpen((v) => !v)}
                >
                  <span>{bubble().blockLabel}</span>
                  <ChevronDownIcon class="w-2.5 h-2.5 opacity-70" />
                </button>
                <Show when={turnIntoOpen()}>
                  <div class="art-notion-turn-dropdown">
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().setParagraph().run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Text
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleHeading({ level: 1 }).run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Heading 1
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleHeading({ level: 2 }).run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Heading 2
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleHeading({ level: 3 }).run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Heading 3
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleBulletList().run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Bullet list
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleOrderedList().run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Numbered list
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleTaskList().run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      To-do list
                    </button>
                    <button
                      type="button"
                      class="art-notion-block-item w-full"
                      onClick={() => {
                        editor?.chain().focus().toggleBlockquote().run();
                        setTurnIntoOpen(false);
                      }}
                    >
                      Quote
                    </button>
                  </div>
                </Show>
              </div>

              <span class="art-notion-bubble-sep" />

              <button
                type="button"
                class={["art-notion-bubble-btn font-bold", { "is-active": bubble().bold }]}
                title={`Bold (${modKey}B)`}
                aria-label="Bold"
                onClick={() => editor?.chain().focus().toggleBold().run()}
              >
                B
              </button>
              <button
                type="button"
                class={["art-notion-bubble-btn italic font-serif", { "is-active": bubble().italic }]}
                title={`Italic (${modKey}I)`}
                aria-label="Italic"
                onClick={() => editor?.chain().focus().toggleItalic().run()}
              >
                I
              </button>
              <button
                type="button"
                class={["art-notion-bubble-btn line-through", { "is-active": bubble().strike }]}
                title="Strikethrough"
                aria-label="Strikethrough"
                onClick={() => editor?.chain().focus().toggleStrike().run()}
              >
                S
              </button>
              <button
                type="button"
                class={["art-notion-bubble-btn font-mono text-[11px]", { "is-active": bubble().code }]}
                title={`Inline code (${modKey}E)`}
                aria-label="Inline code"
                onClick={() => editor?.chain().focus().toggleCode().run()}
              >
                {"<>"}
              </button>

              <span class="art-notion-bubble-sep" />

              <button
                type="button"
                class={["art-notion-bubble-btn", { "is-active": bubble().link }]}
                title={`Link (${modKey}K)`}
                aria-label="Add or edit link"
                onClick={() => openLinkEditor()}
              >
                <LinkIcon class="w-3.5 h-3.5" />
              </button>
            </Show>
          </div>
        </Show>

        {/* Slash Command Menu (/) */}
        <Show when={slash().open}>
          <div
            ref={(el) => {
              slashListRef = el;
            }}
            class={[
              "art-notion-slash-menu art-thin-scroll",
              { "is-flip-up": slash().flipUp },
            ]}
            style={{
              top: `${slash().top}px`,
              left: `${slash().left}px`,
            }}
            role="listbox"
            aria-label="Insert block commands"
            onMouseDown={(e) => e.preventDefault()}
          >
            <Show
              when={groupedSlashCommands().length > 0}
              fallback={
                <div class="px-3 py-4 text-xs text-center text-[var(--text-muted)]">
                  No matching blocks for “/{slash().query}”
                </div>
              }
            >
              <For each={groupedSlashCommands()}>
                {(group) => (
                  <div class="art-notion-slash-group">
                    <div class="art-notion-menu-label">{group.label}</div>
                    <For each={group.items}>
                      {(entry) => (
                        <button
                          type="button"
                          role="option"
                          data-slash-idx={entry.flatIndex}
                          aria-selected={slashIndex() === entry.flatIndex ? "true" : "false"}
                          class={[
                            "art-notion-slash-item",
                            { "is-selected": slashIndex() === entry.flatIndex },
                          ]}
                          onMouseEnter={() => setSlashIndex(entry.flatIndex)}
                          onClick={() => executeSlashCommand(entry.item)}
                        >
                          <SlashBadge icon={entry.item.icon} />
                          <div class="min-w-0 flex-1 text-left">
                            <div class="text-[13px] font-medium text-[var(--text)] leading-tight">
                              {entry.item.title}
                            </div>
                            <div class="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                              {entry.item.description}
                            </div>
                          </div>
                          <Show when={entry.item.shortcut}>
                            {(sc) => (
                              <span class="font-mono text-[10px] text-[var(--text-muted)] shrink-0">
                                {sc()}
                              </span>
                            )}
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </Show>

        {/* Tiptap ProseMirror Mount Point */}
        <div
          ref={(el) => {
            editorMountRef = el;
          }}
          class="art-notion-mount"
        />

        {/* Generous bottom click zone (click below doc to focus end, Notion-style) */}
        <div
          class="min-h-[12rem] cursor-text"
          onClick={() => {
            editor?.commands.focus("end");
          }}
        />
      </div>
    </div>
  );
}
