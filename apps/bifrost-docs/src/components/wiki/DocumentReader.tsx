import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useMediaQuery } from "@/lib/use-media-query";
import { Link } from "react-router-dom";
import { ChevronRight, BookOpen, ListTree, PanelRight, PanelRightClose, PanelRightOpen } from "lucide-react";
import type { ReaderHeading } from "@/lib/document-html";
import { folderTrail, useDocumentIndexContext } from "./documentIndex";
import "./DocumentReader.css";

export function relativeTime(value: unknown): { label: string; exact: string } | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  const exact = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const seconds = Math.round((date.valueOf() - Date.now()) / 1000);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return { label: format.format(Math.round(seconds / size), unit), exact };
  return { label: "just now", exact };
}

export function DocumentBreadcrumbs({ organizationId, folderId }: { organizationId: string; folderId?: string | null }) {
  const index = useDocumentIndexContext();
  const trail = folderTrail(index?.folders ?? [], folderId ?? null);
  const base = `/org/${encodeURIComponent(organizationId)}/documents`;
  return <nav className="wiki-crumbs" aria-label="Breadcrumb"><ol>
    <li><Link to={base}><BookOpen size={14} aria-hidden="true" />Documents</Link></li>
    {trail.map((folder, position) => <li key={folder.id} className={position < trail.length - 2 ? "is-collapsible" : undefined}>
      <ChevronRight size={13} aria-hidden="true" />
      <Link to={`${base}?folder=${encodeURIComponent(folder.id)}`} title={folder.name}>{folder.name}</Link>
    </li>)}
  </ol></nav>;
}

/** Outline with scroll-spy. The shell's main element is the scroll container. */
export function DocumentOutline({ headings, variant = "rail" }: { headings: ReaderHeading[]; variant?: "rail" | "inline" }) {
  const [active, setActive] = useState(headings[0]?.id ?? "");
  useEffect(() => {
    if (!headings.length || typeof IntersectionObserver === "undefined") return;
    const elements = headings.map(heading => document.getElementById(heading.id)).filter((element): element is HTMLElement => Boolean(element));
    const visible = new Map<string, boolean>();
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => visible.set(entry.target.id, entry.isIntersecting));
      const first = elements.find(element => visible.get(element.id));
      if (first) setActive(first.id);
    }, { root: document.querySelector(".docs-shell__main"), rootMargin: "0px 0px -70% 0px" });
    elements.forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [headings]);
  if (!headings.length) return null;
  const minLevel = Math.min(...headings.map(heading => heading.level));
  const list = <ul>{headings.map(heading => <li key={heading.id} data-depth={Math.min(2, heading.level - minLevel)}>
    <a href={`#${heading.id}`} aria-current={active === heading.id ? "location" : undefined} onClick={event => {
      const target = document.getElementById(heading.id);
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      history.replaceState(history.state, "", `#${heading.id}`);
      setActive(heading.id);
      if (event.currentTarget.closest("details")) (event.currentTarget.closest("details") as HTMLDetailsElement).open = false;
    }}>{heading.text}</a>
  </li>)}</ul>;
  if (variant === "inline") return <details className="wiki-outline wiki-outline--inline">
    <summary><ListTree size={15} aria-hidden="true" />On this page<span className="wiki-outline__count">{headings.length}</span></summary>
    <nav aria-label="Document sections">{list}</nav>
  </details>;
  return <nav className="wiki-outline" aria-label="Document sections"><p className="wiki-rail__label">On this page</p>{list}</nav>;
}

/** Measure available width so supporting content renders in exactly one place. */
export function useWideLayout(threshold = 940) {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = (width: number) => { if (width > 0) setWide(width >= threshold); };
    measure(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => measure(entries[0]?.contentRect.width ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, [threshold]);
  return { ref, wide: wide ?? (typeof window !== "undefined" && window.innerWidth >= 1440) };
}

export function DocumentReaderLayout({ topbar, header, details, notices, body, outline, supporting }: {
  topbar: ReactNode; header: ReactNode; details?: ReactNode; notices?: ReactNode; body: ReactNode; outline: ReaderHeading[]; supporting: ReactNode;
}) {
  const { ref, wide: hasRoom } = useWideLayout(840);
  const drawer = useMediaQuery("(max-width: 1023px)");
  const wide = hasRoom && !drawer;
  const [collapsed, setCollapsed] = useState(false);
  const [open, setOpen] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const inline = useRef<HTMLDivElement>(null);

  // Move the portal host, never its React children. This keeps selected files,
  // active uploads and relationship searches alive even when the drawer closes.
  const [host] = useState(() => document.createElement("div"));
  useLayoutEffect(() => {
    if (!drawer && open) setOpen(false);
    if (!drawer || !open) inline.current?.appendChild(host);
  }, [drawer, open, host]);

  return <div ref={ref} className={`wiki-doc${wide ? " is-wide" : ""}${wide && collapsed ? " is-collapsed" : ""}`}>
    <div className="wiki-doc__topbar">{topbar}
      {drawer && <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger className="wiki-doc__toggle" aria-label="Show document details"><PanelRight size={17} aria-hidden="true" />Details</DialogTrigger>
        <DialogContent className="wiki-doc__drawer" aria-describedby={undefined}>
          <DialogTitle>Document details</DialogTitle>
          <div ref={node => { if (node && open && node !== host.parentNode) node.appendChild(host); }} />
        </DialogContent>
      </Dialog>}
    </div>
    <div className="wiki-doc__grid">
      <article className="wiki-doc__article" aria-label="Document content">
        <header className="wiki-doc__header">{header}</header>
        {notices}
        {(!wide || collapsed) && outline.length > 2 && <DocumentOutline headings={outline} variant="inline" />}
        <div className="wiki-doc__body">{body}</div>
      </article>
      {wide && collapsed && <button ref={expand} type="button" className="wiki-doc__toggle wiki-doc__rail" aria-expanded={false} aria-label="Show document details"
        onClick={() => { setCollapsed(false); requestAnimationFrame(() => close.current?.focus()); }}>
        <PanelRightOpen size={17} aria-hidden="true" /><span>Details</span>
      </button>}
      <div ref={inline} className="wiki-doc__panel" hidden={drawer || (wide && collapsed)} />
      {createPortal(<aside className="wiki-doc__support" aria-label="Document details">
        <section className="wiki-doc__details">
          {!drawer && <h2><PanelRight size={17} aria-hidden="true" />Document details
            {wide && <button ref={close} type="button" className="wiki-doc__toggle" aria-expanded={true} aria-label="Collapse document details"
              onClick={() => { setCollapsed(true); requestAnimationFrame(() => expand.current?.focus()); }}>
              <PanelRightClose size={17} aria-hidden="true" />
            </button>}
          </h2>}
          {details}
        </section>
        {wide && !collapsed && outline.length > 0 && <div className="wiki-doc__outline-slot"><DocumentOutline headings={outline} /></div>}
        {supporting}
      </aside>, host)}
    </div>
  </div>;
}
