import { IntegrationIcon, type IntegrationBrand } from "../IntegrationBrand";
import { assetIcon } from "../AssetIcon";
import { PropertySection } from "./RecordSheet";

export type IntegrationCardEntry = { source: string; card: unknown };

export function integrationCards(row: Record<string, unknown>): IntegrationCardEntry[] {
  const cards = row.integration_cards;
  if (cards && typeof cards === "object" && !Array.isArray(cards)) {
    const entries = Object.entries(cards as Record<string, unknown>).filter(([source, card]) => source.trim() !== "" && card && typeof card === "object" && !Array.isArray(card));
    if (entries.length) return entries.map(([source, card]) => ({ source, card }));
  }
  const source = typeof row.source_system === "string" ? row.source_system.trim() : "";
  return row.integration_card && typeof row.integration_card === "object" && !Array.isArray(row.integration_card) && source ? [{ source, card: row.integration_card }] : [];
}

export function IntegrationCard({ card, source, branding }: { card: unknown; source: string; branding?: IntegrationBrand }) {
  if (!card || typeof card !== "object" || Array.isArray(card)) return null;
  const { title, icon, fields, updated_at } = card as Record<string, unknown>;
  if (typeof title !== "string" || !fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const rows = Object.entries(fields).flatMap(([key, field]) => {
    const { display, value } = typeof field === "string" ? { display: key, value: field } : field ?? {};
    if (typeof display !== "string" || typeof value !== "string" || !value.trim()) return [];
    return [{ label: display, value, copy: true }];
  });
  if (!rows.length) return null;

  const updated = typeof updated_at === "string" ? new Date(updated_at) : null;
  const label = branding?.name || title;
  return (
    <PropertySection title={label} icon={assetIcon(icon)} titleIcon={branding?.icon ? <IntegrationIcon icon={branding.icon} size={20} /> : undefined} rows={rows}>
      <p className="mt-4 flex flex-wrap gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
        <span className="wrap-anywhere">Synced from {branding?.name || source}</span>
        {updated && Number.isFinite(updated.getTime()) && (
          <time dateTime={updated.toISOString()}>Updated {updated.toLocaleString()}</time>
        )}
      </p>
    </PropertySection>
  );
}
