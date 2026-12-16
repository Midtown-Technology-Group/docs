import { BifrostHeader } from "bifrost";
import { forwardRef, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { SearchDialog } from "./SearchDialog";
import { OrgSelector } from "./OrgSelector";
import { ADMINISTRATION_PATH, ADMINISTRATION_SECTIONS } from "@/pages/AdministrationPage";

const administrationPaths = [ADMINISTRATION_PATH, ...ADMINISTRATION_SECTIONS.map((section) => section.href)];

export function isAdministrationPath(pathname: string) {
  return administrationPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

type NavLinkProps = { to: string; end?: boolean; className?: string; style?: CSSProperties; onClick?: () => void; children: ReactNode };

/** The header's section links: Administration owns the admin routes; Documentation owns everything else. */
const SectionLink = forwardRef<HTMLAnchorElement, NavLinkProps>(function SectionLink({ to, end: _end, ...props }, ref) {
  const { pathname } = useLocation();
  const admin = isAdministrationPath(pathname);
  const current = to === ADMINISTRATION_PATH ? admin : !admin;
  return <Link ref={ref} to={to} aria-current={current ? "page" : undefined} {...props} />;
});

export function Header({
  isAdmin = false,
  searchOpen,
  onSearchOpenChange,
}: {
  /** Docs administrators and platform admins see the Administration section. */
  isAdmin?: boolean;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
}) {
  const items = [{ label: "Documentation", to: "/" }, ...(isAdmin ? [{ label: "Administration", to: ADMINISTRATION_PATH }] : [])];
  return (
    <>
      <BifrostHeader
        className="docs-shell__header"
        title="Docs"
        logo={null}
        nav={{ items, link: SectionLink }}
        action={<div className="docs-shell__header-action"><OrgSelector /></div>}
      />
      <SearchDialog open={searchOpen} onOpenChange={onSearchOpenChange} />
    </>
  );
}
