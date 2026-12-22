import { Node as TiptapNode } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { RecordChip } from "./RecordChip";
import { SearchDialog } from "./layout/SearchDialog";
import { parseReference, recordSelector } from "@/lib/recordReferences";
import { createContext, useContext, Fragment, useId, useEffect, useRef, useState } from "react";
import { Link as TiptapLink } from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import { VideoEmbed } from "@/lib/video-embed";
import { sopFormatting } from "@/lib/sop-formatting";
import StarterKit from "@tiptap/starter-kit";
import { files } from "bifrost";
import { tables } from "@/lib/data";
import {
  ClipboardPaste, CodeXml, AtSign,
  Bold,
  Code,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Highlighter,
  ListChecks,
  MessageSquareText,
  Video,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo,
  Rows3,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo,
  Unlink,
} from "lucide-react";
import { cn } from "@/lib/ds-utils";
import { duplicatesInlineImage, loadPastedImageFile, preparePastedHtml } from "@/lib/pasted-images";
import { richImageError } from "@/lib/rich-image";
import { createAuthoredHtml } from "@/lib/authored-html";
import { AuthoredHtmlControls } from "./AuthoredHtmlControls";
import { BfActionMenu } from "./bifrost/BfActionMenu";
import { dismissRecordSuggestions, insertRecordReference, recordSuggestions } from "./RecordSuggestions";
import { normalizeLegacyEditorColors } from "@/lib/document-styles";

const MANAGED_IMAGE_REFERENCE = /^bifrost-(?:attachment|pending):[^\s"'<>]+$/;
const MANAGED_ATTACHMENT_REFERENCE = /^bifrost-attachment:([^\s"'<>]+)$/;
const MANAGED_IMAGE_ATTRIBUTE = /\b(?:src|data-src)\s*=\s*(["'])(bifrost-(?:attachment|pending):[^\s"'<>]+)\1/gi;
const MANAGED_IMAGE_PLACEHOLDER = "about:blank#bifrost-image-";

function imagePlaceholder(reference: string) {
  return `${MANAGED_IMAGE_PLACEHOLDER}${encodeURIComponent(reference)}`;
}

function managedImageReferences(html: string) {
  const references = new Set<string>();
  for (const match of html.matchAll(MANAGED_IMAGE_ATTRIBUTE)) references.add(match[2]);
  return references;
}

function editorHtmlForManagedImages(html: string, previews: Map<string, string>) {
  return html.replace(MANAGED_IMAGE_ATTRIBUTE, (_match, quote: string, reference: string) => {
    const preview = previews.get(reference) ?? imagePlaceholder(reference);
    previews.set(reference, preview);
    return `src=${quote}${preview}${quote}`;
  });
}

function escapedForHtmlPattern(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function serializedManagedImageHtml(html: string, previews: ReadonlyMap<string, string>, transientSources: ReadonlySet<string> = new Set()) {
  let serialized = html;
  for (const [reference, preview] of previews) serialized = serialized.split(preview).join(reference);
  // A save during an asynchronous HTML paste must preserve the text while
  // never persisting this operation's placeholder or preview. Legitimate
  // `bifrost-pending:` references are used by new-document staging and stay.
  for (const source of transientSources) {
    const escaped = escapedForHtmlPattern(source);
    serialized = serialized.replace(new RegExp(`<img\\b(?=[^>]*\\bsrc=(?:"${escaped}"|'${escaped}'))[^>]*>`, "gi"), "");
  }
  return serialized;
}

function unavailableImageAlt(alt: string | null | undefined) {
  const label = alt?.trim() || "Image";
  return label.endsWith(" — image unavailable") ? label : `${label} — image unavailable`;
}

function revokeObjectUrl(url: string) {
  if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
}

function replaceEditorImageSource(editor: Editor, previousSource: string, source: string | null, markUnavailable = false) {
  let transaction = editor.state.tr;
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== "image" || node.attrs.src !== previousSource) return;
    if (source === null) {
      const start = transaction.mapping.map(position);
      transaction.delete(start, start + node.nodeSize);
      return;
    }
    transaction = transaction.setNodeMarkup(position, node.type, {
      ...node.attrs,
      src: source,
      ...(markUnavailable ? { alt: unavailableImageAlt(node.attrs.alt) } : {}),
    }, node.marks);
  });
  if (transaction.docChanged) editor.view.dispatch(transaction);
}

function ToolButton({
  editor,
  label,
  icon: Icon,
  active,
  disabled,
  onRun,
}: {
  editor: Editor;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  disabled?: boolean;
  onRun: () => void;
}) {
  void editor;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active ? "true" : undefined}
      disabled={disabled}
      onClick={onRun}
      className={cn("rich-toolbar-button", active && "is-active")}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

const EditorOrganization = createContext("");

function recordNode() {
  return TiptapNode.create({
    name: "recordReference", group: "inline", inline: true, atom: true, marks: "",
    addAttributes: () => ({ reference: { default: null, parseHTML: element => element.dataset.docsRecord } }),
    parseHTML: () => [{
      tag: recordSelector,
      getAttrs: element => {
        const reference = (element as HTMLElement).dataset.docsRecord;
        return parseReference(reference) ? { reference } : false;
      },
    }],
    renderHTML: ({ node }) => ["span", { "data-docs-record": node.attrs.reference }, "Linked record"],
    addNodeView: () => ReactNodeViewRenderer(function EditorChip({ node }) {
      const organizationId = useContext(EditorOrganization);
      return <NodeViewWrapper as="span">
        <RecordChip passive value={node.attrs.reference} organizationId={organizationId} />
      </NodeViewWrapper>;
    }),
  });
}

function Toolbar({ organizationId, documentId, openHtml, editor, onImageUpload, imageBusy, imageError, onInsertFile }: { organizationId?: string; documentId?: string; openHtml?: (mode: "paste" | "code") => void; editor: Editor; onImageUpload?: (file: File) => Promise<string>; imageBusy: boolean; imageError: string; onInsertFile: (file: File) => void }) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(() => window.matchMedia?.("(max-width: 640px)").matches ? 5 : Infinity);
  function pickImage() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const file = (input.files ?? [])[0];
      if (!file || !onImageUpload) return;
      onInsertFile(file);
    };
    input.click();
  }
  const [choosing, setChoosing] = useState(false);
  const [videoError, setVideoError] = useState("");
  function insertVideo() {
    setVideoError("");
    const url = window.prompt("YouTube video or Microsoft Stream embed URL");
    if (!url?.trim()) return;
    if (!editor.commands.insertVideoEmbed(url.trim())) {
      setVideoError("Use a YouTube video URL or a Microsoft Stream embed URL. For other videos, use Set link.");
    }
  }
  function setLink() {
    const previous = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Link URL", previous ?? "https://");
    if (url === null) return;
    if (url.trim() === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url.trim() }).run();
  }

  const commands = [
    { label: "Undo", icon: Undo, disabled: !editor.can().undo(), run: () => editor.chain().focus().undo().run() },
    { label: "Redo", icon: Redo, disabled: !editor.can().redo(), run: () => editor.chain().focus().redo().run() },
    { label: "Heading 1", icon: Heading1, separatorBefore: true, active: editor.isActive("heading", { level: 1 }), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: "Heading 2", icon: Heading2, active: editor.isActive("heading", { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: "Heading 3", icon: Heading3, active: editor.isActive("heading", { level: 3 }), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: "Heading 4", icon: Heading4, active: editor.isActive("heading", { level: 4 }), run: () => editor.chain().focus().toggleHeading({ level: 4 }).run() },
    { label: "Bold", icon: Bold, separatorBefore: true, active: editor.isActive("bold"), run: () => editor.chain().focus().toggleBold().run() },
    { label: "Italic", icon: Italic, active: editor.isActive("italic"), run: () => editor.chain().focus().toggleItalic().run() },
    { label: "Strikethrough", icon: Strikethrough, active: editor.isActive("strike"), run: () => editor.chain().focus().toggleStrike().run() },
    { label: "Highlight", icon: Highlighter, active: editor.isActive("highlight"), run: () => editor.chain().focus().toggleHighlight({ color: "#ffeb80" }).run() },
    { label: "Inline code", icon: Code, active: editor.isActive("code"), run: () => editor.chain().focus().toggleCode().run() },
    { label: "Bulleted list", icon: List, separatorBefore: true, active: editor.isActive("bulletList"), run: () => editor.chain().focus().toggleBulletList().run() },
    { label: "Numbered list", icon: ListOrdered, active: editor.isActive("orderedList"), run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: "Task list", icon: ListChecks, active: editor.isActive("taskList"), run: () => editor.chain().focus().toggleTaskList().run() },
    { label: "Callout", icon: MessageSquareText, active: editor.isActive("callout"), run: () => editor.chain().focus().toggleWrap("callout").run() },
    { label: "Quote", icon: Quote, active: editor.isActive("blockquote"), run: () => editor.chain().focus().toggleBlockquote().run() },
    { label: "Set link", icon: Link2, separatorBefore: true, active: editor.isActive("link"), run: setLink },
    ...(organizationId ? [{ label: "Insert record", icon: AtSign, run: () => setChoosing(true) }] : []),
    { label: "Insert video", icon: Video, run: insertVideo },
    { label: "Remove link", icon: Unlink, run: () => editor.chain().focus().extendMarkRange("videoEmbed").unsetMark("videoEmbed").unsetLink().run() },
    { label: "Insert table", icon: TableIcon, separatorBefore: true, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: "Add row", icon: Rows3, run: () => editor.chain().focus().addRowAfter().run() },
    { label: "Add column", icon: Columns3, run: () => editor.chain().focus().addColumnAfter().run() },
    { label: "Delete table", icon: Trash2, run: () => editor.chain().focus().deleteTable().run() },
    ...(openHtml ? [
      { label: "Paste HTML", icon: ClipboardPaste, separatorBefore: true, disabled: imageBusy, run: () => openHtml("paste") },
      { label: "Code view", icon: CodeXml, disabled: imageBusy, run: () => openHtml("code") },
    ] : []),
    ...(onImageUpload ? [{ label: imageBusy ? "Uploading image…" : "Insert image", icon: ImageIcon, run: pickImage }] : []),
  ];
  const commandCount = commands.length;
  const dividerCount = commands.filter(command => command.separatorBefore).length;
  useEffect(() => {
    const bar = toolbar.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (!bar.clientWidth) return;
      const style = getComputedStyle(bar);
      const gap = parseFloat(style.columnGap) || 0;
      const width = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const button = bar.querySelector<HTMLElement>(".rich-toolbar-button");
      const color = bar.querySelector<HTMLElement>(".bds-action-menu__trigger");
      const slot = (button?.offsetWidth || 44) + gap;
      const menu = (color?.offsetWidth || 80) + gap;
      // Full size includes group dividers. Reserve both menu triggers
      // when overflowing, including room for the slightly wider label.
      const full = commandCount * slot + dividerCount * (9 + gap) + menu;
      setCapacity(width >= full ? Infinity : Math.max(0, Math.floor((width - 2 * menu - 8) / slot)));
    };
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    window.addEventListener("resize", update);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, [commandCount, dividerCount]);
  const priority = ["Insert record", "Bold", "Italic", "Bulleted list", "Heading 2", "Set link", "Insert image",
    "Task list", "Numbered list", "Highlight", "Undo", "Redo", "Heading 3", "Insert table", "Callout", "Paste HTML", "Code view",
    "Insert video", "Quote", "Strikethrough", "Inline code", "Heading 1", "Heading 4", "Remove link"];
  const compact = Number.isFinite(capacity);
  const ranked = [...priority, ...commands.map(command => command.label).filter(label => !priority.includes(label))];
  const core = new Set(ranked.filter(label => commands.some(command => command.label === label)).slice(0, capacity));
  const visible = compact ? commands.filter(command => core.has(command.label)) : commands;
  const advanced = commands.filter(command => !core.has(command.label));

  return <>
    <div ref={toolbar} className="rich-toolbar" role="toolbar" aria-label="Formatting">
      {visible.map(command => <Fragment key={command.label}>
        {!compact && command.separatorBefore && <span className="rich-toolbar-separator" aria-hidden="true" />}
        <ToolButton editor={editor} label={command.label} icon={command.icon} active={command.active} disabled={command.disabled} onRun={command.run} />
      </Fragment>)}
      <BfActionMenu label="Text color" triggerLabel="Color" items={[
        { label: "Default", value: "" }, { label: "Red", value: "#dc4646" },
        { label: "Blue", value: "#3478cf" }, { label: "Green", value: "#178455" },
        { label: "Purple", value: "#9654ce" }, { label: "Orange", value: "#bc6218" },
      ].map(item => ({ ...item, icon: <span aria-hidden="true" style={{ color: item.value || "inherit" }}>●</span> }))}
        onSelect={value => value ? editor.chain().focus().setColor(value).run() : editor.chain().focus().unsetColor().run()} />
      {compact && advanced.length > 0 && <span style={{ marginLeft: "auto", display: "inline-flex" }}>
        <BfActionMenu label="More formatting" triggerLabel="More" items={advanced.map(command => ({ value: command.label, label: command.label, icon: <command.icon size={16} />, disabled: command.disabled, separatorBefore: command.separatorBefore }))}
        onSelect={value => {
          const command = advanced.find(item => item.label === value);
          if (!command) return;
          // File pickers keep the user gesture; editor commands restore the saved selection after the menu closes.
          if (value === "Insert image") command.run();
          else requestAnimationFrame(() => { if (!editor.isDestroyed) command.run(); });
        }} />
      </span>}
    </div>
    {choosing && organizationId && <SearchDialog container={toolbar.current?.closest("dialog")} open onOpenChange={setChoosing} organizationScope={organizationId}
      excludedRecord={documentId ? { kind: "documents", id: documentId } : undefined} title="Insert record"
      onSelect={result => {
        insertRecordReference(editor, result);
        setChoosing(false);
      }} />}
    {videoError && <p className="rich-image-error" role="alert">{videoError}</p>}
    {imageError && <p className="rich-image-error" role="alert">{imageError}</p>}
  </>;
}

export function RichEditor({
  label,
  value,
  onChange,
  placeholder = "Start writing...",
  onImageUpload,
  onImageBusyChange,
  organizationId, documentId,
  authoredHtml = false,
  onHtmlOpenChange,
}: {
  label: string;
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  onImageUpload?: (file: File) => Promise<string>;
  onImageBusyChange?: (busy: boolean) => void;
  organizationId?: string;
  documentId?: string;
  authoredHtml?: boolean;
  onHtmlOpenChange?: (open: boolean) => void;
}) {
  const labelId = useId();
  const [htmlTools] = useState(() => authoredHtml ? createAuthoredHtml() : null);
  const [htmlLoadFailed, setHtmlLoadFailed] = useState(false);
  const [sourceMode, setSourceMode] = useState<"paste" | "code" | null>(null);
  const previewMap = useRef(new Map<string, string>());
  const objectUrls = useRef(new Set<string>());
  const hydrationVersion = useRef(0);
  const previousOrganizationId = useRef(organizationId);
  const mentionScope = useRef({ organizationId, documentId });
  mentionScope.current = { organizationId, documentId };
  const suppressUpdate = useRef(false);
  const uploadRef = useRef(onImageUpload);
  const editorRef = useRef<Editor | null>(null);
  const pasteSequence = useRef(0);
  const transientPasteSources = useRef(new Set<string>());
  const activeUploadCount = useRef(0);
  const [imageError, setImageError] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  useEffect(() => { onImageBusyChange?.(imageBusy); }, [imageBusy, onImageBusyChange]);
  uploadRef.current = onImageUpload;
  const beginImageUpload = () => {
    activeUploadCount.current += 1;
    setImageBusy(true);
  };
  const finishImageUpload = () => {
    activeUploadCount.current = Math.max(0, activeUploadCount.current - 1);
    setImageBusy(activeUploadCount.current > 0);
  };
  const rememberPreview = (reference: string, preview: string) => {
    const previous = previewMap.current.get(reference);
    if (previous && objectUrls.current.delete(previous)) revokeObjectUrl(previous);
    previewMap.current.set(reference, preview);
    objectUrls.current.add(preview);
  };
  const releasePreview = (reference: string) => {
    const preview = previewMap.current.get(reference);
    if (preview && objectUrls.current.delete(preview)) revokeObjectUrl(preview);
    previewMap.current.delete(reference);
  };
  function imageSource(reference: string) {
    if (!MANAGED_IMAGE_REFERENCE.test(reference)) return reference;
    const preview = previewMap.current.get(reference) ?? imagePlaceholder(reference);
    previewMap.current.set(reference, preview);
    return preview;
  }
  function parseHtml(activeEditor: Editor, html: string) {
    return htmlTools ? htmlTools.parse(activeEditor, html, imageSource) : legacyEditorHtml(html);
  }

  function legacyEditorHtml(html: string) {
    return editorHtmlForManagedImages(normalizeLegacyEditorColors(html), previewMap.current);
  }
  const insertImageFiles = async (view: Editor["view"], files: File[]) => {
    const upload = uploadRef.current;
    if (!upload || !files.length) return;
    const validationError = files.map(richImageError).find((error): error is string => Boolean(error));
    if (validationError) { setImageError(validationError); return; }
    setImageError(""); beginImageUpload();
    try {
      for (const file of files) {
        const src = await upload(file);
        if (!MANAGED_IMAGE_REFERENCE.test(src)) throw new Error("The image upload did not return a managed attachment reference.");
        // The DOM renders a local preview; onUpdate replaces it with the
        // attachment reference before draft content is persisted.
        const preview = URL.createObjectURL(file);
        rememberPreview(src, preview);
        view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.nodes.image.create({ src: preview })));
      }
    } catch (uploadError) {
      setImageError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      finishImageUpload();
    }
  };
  const insertMixedPastedHtml = async (html: string, files: File[]) => {
    const upload = uploadRef.current;
    const activeEditor = editorRef.current;
    if (!upload || !activeEditor) return;
    const pasteId = `paste-${++pasteSequence.current}`;
    const prepared = preparePastedHtml(html, files, pasteId);
    if (prepared.images.length === 0) return;
    prepared.images.forEach((image) => transientPasteSources.current.add(image.placeholder));

    // Insert all textual and structural content synchronously at the native
    // paste selection. Image positions remain as pending nodes until their
    // corresponding managed attachment upload completes.
    activeEditor.chain().insertContent(prepared.html).run();
    setImageError("");
    beginImageUpload();
    try {
      const embedded: File[] = [];
      for (const image of prepared.images) {
        const placeholder = image.placeholder;
        let displayedSource = placeholder;
        try {
          const file = await loadPastedImageFile(image);
          if (image.extra && await duplicatesInlineImage(file, embedded)) {
            replaceEditorImageSource(activeEditor, placeholder, null);
            continue;
          }
          const validationError = richImageError(file);
          if (validationError) throw new Error(validationError);
          const preview = URL.createObjectURL(file);
          objectUrls.current.add(preview);
          transientPasteSources.current.delete(placeholder);
          transientPasteSources.current.add(preview);
          replaceEditorImageSource(activeEditor, placeholder, preview);
          displayedSource = preview;
          const src = await upload(file);
          if (!MANAGED_IMAGE_REFERENCE.test(src)) throw new Error("The image upload did not return a managed attachment reference.");
          transientPasteSources.current.delete(preview);
          rememberPreview(src, preview);
          if (/^data:image/i.test(image.source)) embedded.push(file);
          if (activeEditor.isEditable) onChange(serializedManagedImageHtml(activeEditor.getHTML(), previewMap.current, transientPasteSources.current));
        } catch (uploadError) {
          // Keep the failed image at its original position, but omit its local
          // placeholder/preview from serialized content and show the alert.
          replaceEditorImageSource(activeEditor, displayedSource, displayedSource, true);
          const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
          setImageError(`Could not import pasted image: ${message}`);
        }
      }
    } finally {
      finishImageUpload();
    }
  };
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({ link: false, heading: { levels: [1, 2, 3, 4] } }),
        ...sopFormatting,
        ...(htmlTools?.extensions ?? []),
        VideoEmbed,
        recordNode(),
        recordSuggestions(() => mentionScope.current),
        TiptapLink.configure({ openOnClick: false }),
        Image.configure({ inline: false }),
        Table.configure({ resizable: true }),
        TableRow,
        TableHeader,
        TableCell,
        Placeholder.configure({ placeholder }),
      ],
      content: htmlTools ? "" : legacyEditorHtml(value),
      onBeforeCreate: ({ editor: active }) => {
        if (!htmlTools) return;
        const content = htmlTools.parse(active, value, imageSource);
        if (content) active.options.content = content.toJSON();
        else {
          active.options.editable = false;
          setHtmlLoadFailed(true);
        }
      },
      editable: true,
      immediatelyRender: false,
      onUpdate: ({ editor: updated }) => {
        if (updated.isEditable && !suppressUpdate.current) onChange(serializedManagedImageHtml(updated.getHTML(), previewMap.current, transientPasteSources.current));
      },
      editorProps: {
        attributes: { "aria-label": label, role: "textbox", "aria-multiline": "true", "aria-autocomplete": "list" },
        handlePaste: (view, event) => {
          if (!uploadRef.current) return false;
          const clipboard = event.clipboardData;
          const files = Array.from(clipboard?.files ?? []).filter((file) => file.type.startsWith("image/"));
          const html = clipboard?.getData("text/html") ?? "";
          if (html && (/<img\b/i.test(html) || files.length > 0)) {
            event.preventDefault();
            void insertMixedPastedHtml(html, files);
            return true;
          }
          if (files.length === 0) return false;
          event.preventDefault();
          void insertImageFiles(view, files);
          return true;
        },
      },
    },
    [],
  );
  editorRef.current = editor;

  useEffect(() => {
    if (editor) dismissRecordSuggestions(editor);
  }, [editor, organizationId, documentId]);

  useEffect(() => {
    if (!editor) return;
    if (previousOrganizationId.current !== organizationId) {
      for (const reference of [...previewMap.current.keys()]) releasePreview(reference);
      previousOrganizationId.current = organizationId;
    }
    if (!editor.isFocused && (!editor.isEditable || serializedManagedImageHtml(editor.getHTML(), previewMap.current, transientPasteSources.current) !== value)) {
      const content = parseHtml(editor, value);
      if (content === null) {
        editor.setEditable(false, false);
        setHtmlLoadFailed(true);
        return;
      }
      suppressUpdate.current = true;
      editor.chain().setMeta("addToHistory", false).setContent(content, { emitUpdate: false }).run();
      suppressUpdate.current = false;
      if (!editor.isEditable) {
        editor.setEditable(true, false);
        setHtmlLoadFailed(false);
      }
    }
    const currentReferences = managedImageReferences(value);
    for (const reference of [...previewMap.current.keys()]) {
      if (!currentReferences.has(reference)) releasePreview(reference);
    }
  }, [editor, organizationId, value]);

  useEffect(() => {
    if (!editor || !editor.isEditable) return;
    const version = hydrationVersion.current + 1;
    hydrationVersion.current = version;
    let active = true;
    const attachmentReferences = [...managedImageReferences(value)].flatMap((reference) => {
      const match = reference.match(MANAGED_ATTACHMENT_REFERENCE);
      return match ? [{ reference, attachmentId: match[1] }] : [];
    });
    const canApply = () => active && hydrationVersion.current === version;
    const unavailable = (reference: string) => {
      if (!canApply()) return;
      const preview = previewMap.current.get(reference);
      if (!preview) return;
      suppressUpdate.current = true;
      replaceEditorImageSource(editor, preview, preview, true);
      suppressUpdate.current = false;
    };
    if (!organizationId) {
      attachmentReferences.forEach(({ reference }) => unavailable(reference));
      return () => { active = false; };
    }
    attachmentReferences.forEach(({ reference, attachmentId }) => {
      const existing = previewMap.current.get(reference);
      if (existing && objectUrls.current.has(existing)) return;
      tables.get("docs-attachments", attachmentId, organizationId).then((row) => {
        const data = row?.data ?? {};
        const path = typeof data.storage_path === "string" ? data.storage_path : "";
        const location = typeof data.storage_location === "string" ? data.storage_location : "";
        if (data.quarantined === true || data.organization_id !== organizationId || !path.startsWith(`${organizationId}/`) || !location) {
          unavailable(reference);
          return undefined;
        }
        return files.download(path, { location, scope: organizationId });
      }).then((blob) => {
        if (!blob || !canApply()) return;
        const previous = previewMap.current.get(reference);
        if (!previous) return;
        const preview = URL.createObjectURL(blob);
        if (!canApply()) { revokeObjectUrl(preview); return; }
        rememberPreview(reference, preview);
        suppressUpdate.current = true;
        replaceEditorImageSource(editor, previous, preview);
        suppressUpdate.current = false;
      }).catch(() => unavailable(reference));
    });
    return () => { active = false; };
  }, [editor, organizationId, value]);

  useEffect(() => {
    if (!editor) return;
    const handleImageDrop = (event: DragEvent) => {
      if (!uploadRef.current) return;
      const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith("image/"));
      if (!files.length) return;
      // Capture before ProseMirror parses the transfer so a local file never
      // becomes a second browser-inserted image alongside the upload result.
      event.preventDefault();
      event.stopImmediatePropagation();
      void insertImageFiles(editor.view, files);
    };
    const dom = editor.view.dom;
    dom.addEventListener("drop", handleImageDrop, true);
    return () => dom.removeEventListener("drop", handleImageDrop, true);
  }, [editor]);

  useEffect(() => {
    return () => {
      hydrationVersion.current += 1;
      objectUrls.current.forEach(revokeObjectUrl);
      objectUrls.current.clear();
      previewMap.current.clear();
    };
  }, []);

  if (!editor) return null;
  if (htmlLoadFailed) return <p role="alert">Could not open the document for editing. The original content has been preserved.</p>;
  return (
    <div className="rich-editor">
      <span className="rich-editor-label" id={labelId}>
        {label}
      </span>
      {!sourceMode && <Toolbar organizationId={organizationId} documentId={documentId} openHtml={htmlTools ? mode => {
        setSourceMode(mode);
        onHtmlOpenChange?.(true);
      } : undefined} editor={editor} onImageUpload={onImageUpload} imageBusy={imageBusy} imageError={imageError} onInsertFile={(file) => { void insertImageFiles(editor.view, [file]); }} />}
      {htmlTools && sourceMode && <AuthoredHtmlControls
        mode={sourceMode}
        getSource={() => serializedManagedImageHtml(editor.getHTML(), previewMap.current, transientPasteSources.current)}
        renderPreview={(html) => htmlTools.preview(editor, html)}
        onInsert={(html) => {
          const content = htmlTools.parse(editor, html, imageSource);
          return content !== null && editor.commands.insertContent(content.content.toJSON() ?? []);
        }}
        onReplace={(html) => {
          const content = htmlTools.parse(editor, html, imageSource);
          return content !== null && editor.commands.setContent(content);
        }}
        onClose={() => { setSourceMode(null); onHtmlOpenChange?.(false); editor.commands.focus(); }}
      />}
      <div hidden={Boolean(sourceMode)}><EditorOrganization.Provider value={organizationId ?? ""}><EditorContent editor={editor} aria-labelledby={labelId} /></EditorOrganization.Provider></div>
    </div>
  );
}
