import { useEffect, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import { Header } from "./Header";
import { Sidebar } from "./Sidebar";
import { DocsOrganizationsProvider, type DocsOrganizationViewer } from "./useDocsOrganizations";
import "./AppShell.css";

export function AppShell({ children, isAdmin, viewer }: { children: React.ReactNode; isAdmin: boolean; viewer?: DocsOrganizationViewer | null }) {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // The SDK header grows a section-link row on wider screens; publish its real height
  // so full-height panes below it never assume a fixed header.
  const shellRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const header = shellRef.current?.querySelector<HTMLElement>(".docs-shell__header");
    if (!header || typeof ResizeObserver === "undefined") return;
    const publish = () => shellRef.current?.style.setProperty("--docs-header-height", `${Math.round(header.getBoundingClientRect().height)}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  return (
    <DocsOrganizationsProvider viewer={viewer}>
      <div ref={shellRef} className="docs-shell" data-density="compact">
        <Sidebar
          isMobileMenuOpen={isMobileMenuOpen}
          setIsMobileMenuOpen={setIsMobileMenuOpen}
          onSearchClick={() => setSearchOpen(true)}
        />
        <Header isAdmin={isAdmin} searchOpen={searchOpen} onSearchOpenChange={setSearchOpen} />
        <main className="docs-shell__main"><button type="button" className="docs-shell__browse" onClick={() => setIsMobileMenuOpen(true)} aria-haspopup="dialog"><PanelLeft size={16} aria-hidden="true" />Browse</button>{children}</main>
      </div>
    </DocsOrganizationsProvider>
  );
}
