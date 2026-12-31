import { assetIcon } from "@/components/AssetIcon";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { FileText, Globe, GripVertical, KeyRound, MapPin, ShieldCheck, Server, Trash2 } from "lucide-react";
import { moveNavigationItem, removeNavigationSection, type DocsNavigation } from "@/lib/navigation";
import "./NavigationOrder.css";

const icons: Record<string, typeof FileText> = { passwords: KeyRound, locations: MapPin, documents: FileText, domains: Globe, "ssl-certificates": ShieldCheck, racks: Server };
type Source = { group: number; index: number | null; label: string };
type Position = { group: number; index: number };
type Drag = { source: Source; target: Position | null; x: number; y: number };
type Props = { layout: DocsNavigation; onChange: (next: DocsNavigation) => void; itemIcon?: (key: string) => unknown; itemName: (key: string) => string };

export function NavigationOrder({ layout, onChange, itemName, itemIcon }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const groups = [...layout.sections, { id: null, name: "Unsectioned", items: layout.unsectioned }];
  const editable = layout.can_edit;

  // Targets describe gaps in the current display, before removing the dragged row.
  function targetAt(source: Source, x: number, y: number): Position | null {
    const list = root.current!;
    const bounds = list.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
    const sections = Array.from(list.children);
    const beforeMiddle = (node: Element) => {
      const rect = node.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    };
    if (source.index === null) {
      const next = sections.slice(0, -1).findIndex(beforeMiddle);
      return { group: next < 0 ? layout.sections.length : next, index: -1 };
    }
    const group = sections.findIndex(section => y < section.getBoundingClientRect().bottom + 6);
    if (group < 0) return null;
    const rows = Array.from(sections[group].querySelectorAll("[data-nav-row]"));
    const next = rows.findIndex(beforeMiddle);
    return { group, index: next < 0 ? rows.length : next };
  }

  const point = useRef({ x: 0, y: 0 });
  const source = drag?.source;
  useEffect(() => {
    if (!source) return;
    const scroll = root.current?.closest(".docs-shell__main");
    const cancel = (e: KeyboardEvent) => { if (e.key === "Escape") setDrag(null); };
    window.addEventListener("keydown", cancel);
    const timer = window.setInterval(() => {
      if (!scroll) return;
      const { x, y } = point.current;
      const bounds = scroll.getBoundingClientRect();
      const step = y < bounds.top + 52 ? -14 : y > bounds.bottom - 52 ? 14 : 0;
      if (step) {
        scroll.scrollTop += step;
        setDrag({ source, target: targetAt(source, x, y), x, y });
      }
    }, 22);
    return () => { window.clearInterval(timer); window.removeEventListener("keydown", cancel); };
  }, [source, layout.sections.length]);

  function place(from: Source, group: number, index: number, keyboard = false) {
    if (from.index === null) {
      if (group < 0 || group >= layout.sections.length) return;
      const sections = [...layout.sections];
      sections.splice(group, 0, ...sections.splice(from.group, 1));
      onChange({ ...layout, sections });
      setAnnouncement(`${from.label}, section ${group + 1} of ${sections.length}`);
    } else {
      const item = groups[from.group].items[from.index];
      onChange(moveNavigationItem(layout, item, groups[group].id, index));
      setAnnouncement(`${from.label}, ${groups[group].name}, position ${index + 1}`);
    }
    if (keyboard) requestAnimationFrame(() => {
      const section = root.current?.children[group];
      const parent = from.index === null ? section : section?.querySelectorAll("[data-nav-row]")[index];
      parent?.querySelector<HTMLButtonElement>("[data-grip]")?.focus();
    });
  }

  function finish(event: PointerEvent) {
    if (!drag) return;
    setDrag(null);
    const from = drag.source;
    const target = targetAt(from, event.clientX, event.clientY);
    if (!target) return;
    const { group, index } = target;
    if (from.index === null) place(from, group > from.group ? group - 1 : group, -1);
    else place(from, group, group === from.group && index > from.index ? index - 1 : index);
  }

  function handle(from: Source) {
    if (!editable) return null;
    return <button type="button" data-grip aria-label={`Move ${from.label}`} title="Drag or use the up and down arrow keys"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        point.current = { x: event.clientX, y: event.clientY };
        setDrag({ source: from, target: null, ...point.current });
      }}
      onPointerMove={event => {
        if (!source || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const { clientX: x, clientY: y } = event;
        point.current = { x, y };
        setDrag({ source, x, y, target: targetAt(source, x, y) });
      }}
      onPointerUp={finish} onLostPointerCapture={() => setDrag(null)} onPointerCancel={() => setDrag(null)}
      onKeyDown={event => {
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const delta = event.key === "ArrowUp" ? -1 : 1;
        if (from.index === null) return place(from, from.group + delta, -1, true);
        const index = from.index + delta;
        if (index >= 0 && index < groups[from.group].items.length) return place(from, from.group, index, true);
        const next = from.group + delta;
        if (groups[next]) place(from, next, delta < 0 ? groups[next].items.length : 0, true);
      }}><GripVertical size={16} /></button>;
  }

  const mark = (group: number, index: number) => drag?.target?.group === group && drag.target.index === index ? "insert" : undefined;
  return <>
    <div className="nav-order" ref={root}>
      {groups.map(({ id, name, items }, group) => <section key={id ?? ""} aria-label={name}
        className={mark(group, -1)} data-moving={source?.group === group && source.index === null}>
        <header>
          {id && handle({ group, index: null, label: `${name} section` })}
          {id && editable ? <input aria-label={`Section name ${name}`} value={name} onChange={event => onChange({
            ...layout, sections: layout.sections.map(section => section.id === id ? { ...section, name: event.target.value } : section),
          })} /> : <h3>{name}</h3>}
          <span className="text-xs text-muted-foreground">{items.length}</span>
          {editable && id && <button type="button" aria-label={`Delete ${name} section`} title="Delete section and keep its items under Unsectioned"
            onClick={() => onChange(removeNavigationSection(layout, id))}><Trash2 size={15} /></button>}
        </header>
        {items.map((key, index) => {
          const Icon = icons[key] ?? assetIcon(itemIcon?.(key));
          const label = itemName(key);
          return <div key={key} data-nav-row className={mark(group, index)} data-moving={source?.group === group && source.index === index}>
            {handle({ group, index, label })}<Icon size={15} aria-hidden />{label}
          </div>;
        })}
        <div className={mark(group, items.length)}>{!items.length && <p>{editable ? "Drop items here" : "No items"}</p>}</div>
      </section>)}
    </div>
    {drag && <div className="nav-drag" style={{ top: drag.y + 10, left: Math.min(drag.x + 10, window.innerWidth - 235) }}><GripVertical size={16} />{drag.source.label}</div>}
    <span aria-live="polite" className="sr-only">{announcement}</span>
  </>;
}
