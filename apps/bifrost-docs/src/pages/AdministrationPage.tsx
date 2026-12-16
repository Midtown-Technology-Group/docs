import { Link } from "react-router-dom";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { ChevronRight, DatabaseZap, FileArchive, Printer, ScrollText, Settings as SettingsIcon, Tags } from "lucide-react";
import "./AdministrationPage.css";

export const ADMINISTRATION_PATH = "/administration";

/** Administrative and operational tools; the sidebar is reserved for documentation content. */
export const ADMINISTRATION_SECTIONS = [
  { name: "Data operations", href: "/migration", icon: DatabaseZap, description: "Run and monitor IT Glue migrations, recover exports, and review reconciliation findings.", providerOnly: true },
  { name: "Exports", href: "/exports", icon: FileArchive, description: "Export one or more organizations as a zip of CSV files, document HTML, attachments, and a manifest.", providerOnly: false },
  { name: "Runbooks", href: "/runbook", icon: Printer, description: "Generate a print-ready runbook file for one or more organizations.", providerOnly: false },
  { name: "Audit trail", href: "/global/audit-trail", icon: ScrollText, description: "Who viewed, changed, revealed, or exported documentation, across every organization.", providerOnly: true },
  { name: "Audit trail", href: "/audit-trail", icon: ScrollText, description: "Who viewed, changed, revealed, or exported your organization's documentation.", providerOnly: false, customerOnly: true },
  { name: "Asset types", href: "/settings/custom-asset-types", icon: Tags, description: "Manage shared asset types, fields and templates.", providerOnly: true },
  { name: "Settings", href: "/settings", icon: SettingsIcon, description: "Access, IT Glue links, navigation, knowledge, and backup and recovery.", providerOnly: true },
] as const;

/** Customer administrators see only their own exports, runbooks and audit trail. */
export function visibleAdministrationSections(isProvider: boolean) {
  return ADMINISTRATION_SECTIONS.filter((section) => isProvider ? !("customerOnly" in section && section.customerOnly) : !section.providerOnly);
}

export function AdministrationPage() {
  const { isProvider } = useDocsOrganizations();
  return <div className="docs-page administration-page">
    <section className="page-heading"><div><p className="section-kicker">Administrator area</p><h1>Administration</h1><p>Operational and configuration tools for Bifrost Docs administrators.</p></div></section>
    <nav aria-label="Administration sections">
      <ul className="administration-page__list">
        {visibleAdministrationSections(isProvider).map(({ name, href, icon: Icon, description }) => <li key={href}>
          <Link to={href} className="administration-page__item">
            <span className="administration-page__icon" aria-hidden="true"><Icon size={18} /></span>
            <span className="administration-page__copy"><strong>{name}</strong><small>{description}</small></span>
            <ChevronRight size={16} aria-hidden="true" className="administration-page__chevron" />
          </Link>
        </li>)}
      </ul>
    </nav>
  </div>;
}
