import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { Link } from "react-router-dom";
import { PropertySection } from "@/components/records/RecordSheet";
import { tables } from "@/lib/data";
import { canSeeType, useMyAccess } from "@/lib/docs-settings";
import { positionLabel, type Rack, type RackDevice } from "@/lib/racks";
import "./racks.css";

type Found = { key: string; label: string; to: string; detail: string };

/** Where an asset is mounted, or which racks a location holds. Shows nothing when there are none. */
export function RackPlacement({ organizationId, assetId, locationId }: { organizationId: string; assetId?: string; locationId?: string }) {
  const access = useMyAccess(organizationId);
  const visible = Boolean(organizationId) && access.loaded && canSeeType(access, "racks");
  const [found, setFound] = useState<Found[]>([]);
  useEffect(() => {
    setFound([]);
    if (!visible) return;
    let active = true;
    const base = `/org/${encodeURIComponent(organizationId)}/racks`;
    const load = async (): Promise<Found[]> => {
      if (locationId) {
        const result = await tables.query("docs-racks", { where: { organization_id: organizationId, location_id: locationId }, order_by: "name", order_dir: "asc", limit: 200, skip_count: true });
        return (result.documents ?? []).map(row => { const rack = row.data as unknown as Rack; return { key: row.id, label: rack.name, to: `${base}/${encodeURIComponent(row.id)}`, detail: [`${rack.height_u}U`, rack.room].filter(Boolean).join(", ") }; });
      }
      const result = await tables.query("docs-rack-devices", { where: { organization_id: organizationId, asset_id: assetId }, limit: 1, skip_count: true });
      const row = result.documents?.[0];
      if (!row) return [];
      const device = row.data as unknown as RackDevice;
      const rack = device.rack_id ? (await tables.get("docs-racks", device.rack_id, organizationId))?.data as unknown as Rack | undefined : undefined;
      const query = `?device=${encodeURIComponent(row.id)}`;
      return [rack ? { key: row.id, label: rack.name, to: `${base}/${encodeURIComponent(device.rack_id!)}${query}`, detail: device.u_height ? `${positionLabel(rack, device)}, ${device.face}` : "Side mounted" }
        : { key: row.id, label: device.name, to: `${base}${query}`, detail: "Not in a rack" }];
    };
    // The record stays usable without this section, so a failed lookup only hides it.
    load().then(items => { if (active) setFound(items); }).catch(() => undefined);
    return () => { active = false; };
  }, [visible, organizationId, assetId, locationId]);
  return found.length ? <PropertySection title={locationId ? "Racks" : "Rack placement"} icon={Server} rows={found.map(item => ({ label: item.detail, value: <Link className="rack-link" to={item.to}>{item.label}</Link> }))} /> : null;
}
