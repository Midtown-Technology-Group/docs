import { Extension, type Editor, type Range } from "@tiptap/core";
import { ReactRenderer } from "@tiptap/react";
import { exitSuggestion, Suggestion, SuggestionPluginKey, type SuggestionProps } from "@tiptap/suggestion";
import { ChevronDown, CornerDownLeft } from "lucide-react";
import { recordIcons } from "./RecordChip";
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { catalogEntry } from "@/lib/catalog";
import { isRackKind, searchKindLabel, searchKinds, useCatalogSearch, type CatalogSearchResult, type SearchKindFilter } from "@/lib/catalog-search";

export function insertRecordReference(editor: Editor, result: CatalogSearchResult, range?: Range) {
  if (isRackKind(result.kind)) return false; // racks have no reference chip
  const node = { type: "recordReference", attrs: { reference: `${catalogEntry(result.kind).kind}:${result.id}` } };
  const { from, to } = range ?? editor.state.selection;
  const next = editor.state.doc.resolve(to).nodeAfter?.text?.[0] ?? "";
  const spaceAfter = next === " " || next === "\u00a0";
  const content = /^[.,;:!?)\]]$/.test(next) ? node : [node, { type: "text", text: spaceAfter ? next : " " }];
  return editor.chain().focus().insertContentAt({ from, to: spaceAfter ? to + 1 : to }, content).run();
}

type Scope = { organizationId?: string; documentId?: string };
type Props = SuggestionProps<never, CatalogSearchResult> & Scope;
type KeyboardHandler = { onKeyDown: (event: KeyboardEvent) => boolean };
const primaryFilters: SearchKindFilter[] = ["all", "documents", "flexible-assets", "passwords"];
const typeFilters = [...primaryFilters, ...searchKinds.filter(kind => !primaryFilters.includes(kind))];
const filterLabel = (filter: SearchKindFilter) => filter === "all" ? "All records" : searchKindLabel(filter);

const Suggestions = forwardRef<KeyboardHandler, Props>(function Suggestions({ editor, query, command, organizationId, documentId }, ref) {
  const [kind, setKind] = useState<SearchKindFilter>("all");
  const [expanded, setExpanded] = useState(false);
  const [filterIndex, setFilterIndex] = useState<number | null>(null);
  const choosingType = filterIndex !== null;
  const term = query.trim();
  const { results, loading, error, hasMore, showMore, loadOnScroll, retry } = useCatalogSearch(term, {
    scope: organizationId ?? "", kind, excludedRecord: documentId ? { kind: "documents", id: documentId } : undefined,
  }, !!organizationId, 1);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const actions = [
    ...(hasMore ? [{ label: "Show more results", run: showMore }] : []),
    ...(error ? [{ label: "Retry search", run: retry }] : []),
  ];
  const count = results.length + actions.length;
  const active = Math.min(index, count - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    const input = editor.view.dom;
    input.setAttribute("aria-controls", listId);
    input.setAttribute("aria-keyshortcuts", "Alt+ArrowDown");
    if (choosingType) input.setAttribute("aria-activedescendant", `${listId}-filter-${filterIndex}`);
    else if (active >= 0) input.setAttribute("aria-activedescendant", optionId(active));
    return () => {
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-keyshortcuts");
      input.removeAttribute("aria-activedescendant");
    };
  }, [editor, listId, active, choosingType, filterIndex]);

  useEffect(() => {
    setIndex(0);
    setFilterIndex(null);
    if (list.current) list.current.scrollTop = 0;
  }, [term, kind]);

  function chooseType(filter: SearchKindFilter) {
    setKind(filter);
    setExpanded(false);
    setFilterIndex(null);
    setIndex(0);
  }

  function select(index: number) {
    const result = results[index];
    if (result) command(result);
    else if (!loading) actions[index - results.length]?.run();
  }

  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      if (event.altKey && event.key === "ArrowDown") {
        setExpanded(!choosingType);
        setFilterIndex(choosingType ? null : typeFilters.indexOf(kind));
        return true;
      }
      if (filterIndex !== null) {
        if (event.key === "Enter") { chooseType(typeFilters[filterIndex]); return true; }
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!step) return false;
        setFilterIndex((filterIndex + step + typeFilters.length) % typeFilters.length);
        return true;
      }
      if (!count || event.altKey) return false;
      if (event.key === "Enter") { select(active); return true; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
      const next = (active + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
      setIndex(next);
      list.current?.children[next]?.scrollIntoView?.({ block: "nearest" });
      return true;
    },
  }));

  function filterButton(filter: SearchKindFilter) {
    const position = typeFilters.indexOf(filter);
    return <button key={filter} type="button" tabIndex={-1} id={`${listId}-filter-${position}`}
      aria-label={filterLabel(filter)} aria-pressed={kind === filter} data-focused={position === filterIndex}
      onClick={() => chooseType(filter)}>
      {filter === "all" ? "All" : filter === "documents" ? "Docs" : filterLabel(filter)}
    </button>;
  }

  const extraFilters = typeFilters.slice(primaryFilters.length);
  const extraSelected = extraFilters.includes(kind);
  return <div onMouseDown={event => event.preventDefault()}>
    <div className="record-suggestions__filters" role="group" aria-label="Record type" title="Filter by type (Alt+Down)">
      {primaryFilters.map(filterButton)}
      <button type="button" tabIndex={-1} aria-expanded={expanded} aria-label="More record types"
        aria-pressed={extraSelected && !expanded} onClick={() => { setExpanded(!expanded); setFilterIndex(null); }}>
        {extraSelected && !expanded ? filterLabel(kind) : "More"} <ChevronDown size={13} aria-hidden="true" />
      </button>
      {expanded && <div>{extraFilters.map(filterButton)}</div>}
    </div>
    <div role="status" className="record-suggestions__status">
      {!term ? "Type to find a record" : loading && !results.length ? "Searching…" : error ? "Some results could not load" : !results.length ? "No matching records" : null}
    </div>
    <div id={listId} ref={list} role="listbox" aria-label="Record suggestions" aria-busy={loading || undefined} onScroll={loadOnScroll}>
      {results.map((result, index) => {
        if (isRackKind(result.kind)) return null;
        const Icon = recordIcons[result.kind === "configurations" ? "flexible-assets" : result.kind];
        const selected = !choosingType && index === active;
        return <div key={`${result.kind}:${result.id}`} id={optionId(index)} role="option" aria-selected={selected}
          onMouseMove={() => setIndex(index)} onClick={() => select(index)}>
          <Icon size={16} aria-hidden="true" />
          <span title={result.name}>{result.name}</span>
          {kind === "all" && <small>{catalogEntry(result.kind).singular}</small>}
          {selected && <CornerDownLeft size={14} aria-hidden="true" />}
        </div>;
      })}
      {actions.map(({ label }, actionIndex) => {
        const index = results.length + actionIndex;
        return <div key={label} id={optionId(index)} role="option" aria-selected={!choosingType && index === active} aria-disabled={loading || undefined}
          onMouseMove={() => setIndex(index)} onClick={() => select(index)}>{loading ? "Loading…" : label}</div>;
      })}
    </div>
  </div>;
});

export function dismissRecordSuggestions(editor: Editor) {
  if (SuggestionPluginKey.getState(editor.state)?.active) exitSuggestion(editor.view);
}

export function recordSuggestions(getScope: () => Scope) {
  return Extension.create({
    name: "recordSuggestions",
    priority: 110,
    addProseMirrorPlugins() {
      return [Suggestion<never, CatalogSearchResult>({
        editor: this.editor,
        allowedPrefixes: [" ", "\u00a0", "("],
        allowSpaces: true,
        minQueryLength: Infinity, // The popup owns search and pagination.
        allow: ({ editor, state }) => {
          const { $from } = state.selection;
          const marks = state.storedMarks ?? $from.marks();
          return editor.isFocused && !!getScope().organizationId && !$from.parent.type.spec.code &&
            !marks.some(mark => mark.type.spec.code || mark.type.name === "link");
        },
        command: ({ editor, range, props }) => insertRecordReference(editor, props, range),
        floatingUi: { strategy: "fixed" },
        render: () => {
          let renderer: ReactRenderer<KeyboardHandler, Props> | undefined;
          let unmount: (() => void) | undefined;
          const update = (props: SuggestionProps<never, CatalogSearchResult>) => {
            unmount?.();
            const editor = props.editor;
            const componentProps = { ...props, ...getScope() };
            if (renderer) renderer.updateProps(componentProps);
            else renderer = new ReactRenderer(Suggestions, { editor, className: "record-suggestions", props: componentProps });
            const popup = renderer.element as HTMLElement;
            const parent = editor.view.dom.closest('dialog, [role="dialog"]') ?? document.body;
            if (!popup.isConnected) parent.appendChild(popup);
            unmount = props.mount(popup, { onPosition: ({ x, y, strategy }) => {
              popup.style.position = strategy;
              popup.style.left = `${Math.max(8, Math.min(x, window.innerWidth - popup.offsetWidth - 8))}px`;
              popup.style.top = `${y}px`;
              popup.style.visibility = "visible";
            } });
          };
          return {
            onStart: update,
            onUpdate: update,
            onKeyDown: ({ event }) => {
              if (event.key === "Escape") { event.preventDefault(); return true; }
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit: () => { unmount?.(); renderer?.destroy(); renderer = undefined; unmount = undefined; },
          };
        },
      })];
    },
  });
}
