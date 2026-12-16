import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReaderHeading } from "@/lib/document-html";
import { DocumentOutline, DocumentReaderLayout, relativeTime } from "./DocumentReader";

const headings: ReaderHeading[] = [
  { id: "section-install", level: 2, text: "Install" },
  { id: "section-configure", level: 3, text: "Configure" },
  { id: "section-deep", level: 5, text: "Deep detail" },
  { id: "section-verify", level: 2, text: "Verify" },
];

type ObserverCallback = (entries: Array<{ target: Element; isIntersecting: boolean; contentRect?: { width: number } }>) => void;
let intersections: ObserverCallback[] = [];
let resizes: ObserverCallback[] = [];

beforeEach(() => {
  intersections = []; resizes = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: ObserverCallback) { intersections.push(callback); }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ObserverCallback) { resizes.push(callback); }
    observe() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Targets() {
  return <>{headings.map(heading => <h2 key={heading.id} id={heading.id}>{heading.text}</h2>)}</>;
}

describe("DocumentOutline", () => {
  it("renders an 'On this page' rail with depth relative to the shallowest heading", () => {
    render(<><Targets /><DocumentOutline headings={headings} /></>);
    const outline = screen.getByRole("navigation", { name: "Document sections" });
    expect(screen.getByText("On this page")).toBeInTheDocument();
    const links = within(outline).getAllByRole("link");
    expect(links.map(link => [link.textContent, link.getAttribute("href"), link.closest("li")?.getAttribute("data-depth")])).toEqual([
      ["Install", "#section-install", "0"],
      ["Configure", "#section-configure", "1"],
      ["Deep detail", "#section-deep", "2"],
      ["Verify", "#section-verify", "0"],
    ]);
    expect(links[0]).toHaveAttribute("aria-current", "location");
  });

  it("tracks the first visible section with scroll-spy", () => {
    render(<><Targets /><DocumentOutline headings={headings} /></>);
    act(() => intersections[0]([
      { target: document.getElementById("section-install")!, isIntersecting: false },
      { target: document.getElementById("section-verify")!, isIntersecting: true },
    ]));
    expect(screen.getByRole("link", { name: "Verify" })).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("link", { name: "Install" })).not.toHaveAttribute("aria-current");
  });

  it("scrolls to a section, records it in the URL, and closes the inline outline", () => {
    const replaceState = vi.spyOn(history, "replaceState");
    render(<><Targets /><DocumentOutline headings={headings} variant="inline" /></>);
    const details = screen.getByText("On this page").closest("details")!;
    expect(within(details).getByText("4")).toBeInTheDocument();
    details.open = true;

    fireEvent.click(within(details).getByRole("link", { name: "Configure" }));
    expect(document.getElementById("section-configure")!.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(replaceState).toHaveBeenLastCalledWith(history.state, "", "#section-configure");
    expect(screen.getByRole("link", { name: "Configure" })).toHaveAttribute("aria-current", "location");
    expect(details.open).toBe(false);
    replaceState.mockRestore();
  });

  it("respects reduced motion when jumping", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<><Targets /><DocumentOutline headings={headings} /></>);
    fireEvent.click(screen.getByRole("link", { name: "Verify" }));
    expect(document.getElementById("section-verify")!.scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
  });

  it("renders nothing without headings", () => {
    const { container } = render(<DocumentOutline headings={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("DocumentReaderLayout", () => {
  function layout(outline: ReaderHeading[] = headings) {
    return <MemoryRouter><DocumentReaderLayout topbar={<span>Topbar</span>} header={<h1>Title</h1>} notices={<p>Notice</p>} body={<Targets />} outline={outline} supporting={<section><h2>Attachments</h2></section>} /></MemoryRouter>;
  }

  it("collapses and reopens the whole panel without replacing its contents", () => {
    render(layout());
    act(() => resizes[0]([{ target: document.body, isIntersecting: false, contentRect: { width: 1100 } }]));
    const panel = screen.getByRole("complementary", { name: "Document details" });
    expect(within(panel).getByRole("navigation", { name: "Document sections" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Collapse document details" }));
    expect(panel).not.toBeVisible();
    const rail = screen.getByRole("button", { name: "Show document details", expanded: false });
    expect(rail.parentElement).toBe(screen.getByRole("article").parentElement);
    expect(rail).toHaveTextContent("Details");
    fireEvent.click(rail);
    expect(screen.getByRole("button", { name: "Collapse document details", expanded: true })).toBeVisible();
    expect(screen.getByRole("complementary")).toBe(panel);
    expect(panel).toBeVisible();
  });

  it("opens the mobile drawer and retains its controls on dismissal and resize", async () => {
    let change = () => {};
    let matches = true;
    vi.stubGlobal("matchMedia", () => ({
      get matches() { return matches; }, addEventListener: (_: string, fn: () => void) => { change = fn; }, removeEventListener: vi.fn(),
    }));
    render(layout());
    const trigger = screen.getByRole("button", { name: "Show document details" });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Document details" });
    const attachments = within(dialog).getByRole("heading", { name: "Attachments" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(attachments).not.toBeVisible();
    fireEvent.click(trigger);
    expect(within(await screen.findByRole("dialog")).getByText("Attachments")).toBe(attachments);
    matches = false;
    act(() => {
      change();
      resizes[0]([{ target: document.body, isIntersecting: false, contentRect: { width: 1200 } }]);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(screen.getByRole("complementary")).getByText("Attachments")).toBe(attachments);
  });

  it("uses the 1440px window fallback before a width is measured", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1500 });
    try {
      render(layout());
      expect(screen.getByRole("complementary", { name: "Document details" })).toBeInTheDocument();
    } finally { Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 }); }
  });

  it("puts the outline inline and supporting content in the appendix when narrow", () => {
    render(layout());
    const article = screen.getByRole("article", { name: "Document content" });
    const support = screen.getByRole("complementary", { name: "Document details" });
    expect(support.closest(".wiki-doc.is-wide")).toBeNull();
    expect(within(article).getByText("On this page").closest("details")).not.toBeNull();
    expect(within(article).queryByRole("heading", { name: "Attachments" })).not.toBeInTheDocument();
    expect(within(support).getByRole("heading", { name: "Attachments" })).toBeInTheDocument();
    expect(within(article).getByText("Notice")).toBeInTheDocument();
    expect(screen.getByText("Topbar").closest(".wiki-doc__topbar")).not.toBeNull();
  });

  it("omits the inline outline for two or fewer headings", () => {
    render(layout(headings.slice(0, 2)));
    expect(screen.queryByText("On this page")).not.toBeInTheDocument();
  });

  it("moves the outline and supporting content to a single rail once measured wide", () => {
    render(layout());
    act(() => resizes[0]([{ target: document.body, isIntersecting: false, contentRect: { width: 1200 } }]));
    const rail = screen.getByRole("complementary", { name: "Document details" });
    expect(rail.closest(".wiki-doc.is-wide")).not.toBeNull();
    expect(screen.getByRole("navigation", { name: "Document sections" }).closest("details")).toBeNull();
    expect(screen.getAllByRole("heading", { name: "Attachments" })).toHaveLength(1);
    expect(within(rail).getByRole("heading", { name: "Attachments" })).toBeInTheDocument();
    expect(screen.queryByText("On this page")?.closest("details")).toBeFalsy();

    // A zero-width measurement (hidden or detached) keeps the last known layout.
    act(() => resizes[0]([{ target: document.body, isIntersecting: false, contentRect: { width: 0 } }]));
    expect(screen.getByRole("complementary", { name: "Document details" })).toBeInTheDocument();
  });
});

describe("relativeTime", () => {
  it("formats recent and past timestamps and rejects invalid values", () => {
    const now = Date.now();
    expect(relativeTime(new Date(now - 10_000).toISOString())?.label).toBe("just now");
    expect(relativeTime(new Date(now - 3 * 86_400_000).toISOString())?.label).toMatch(/3 days ago/);
    expect(relativeTime(new Date(now).toISOString())?.exact).toBeTruthy();
    expect(relativeTime("not a date")).toBeNull();
    expect(relativeTime("")).toBeNull();
    expect(relativeTime(42)).toBeNull();
  });
});
