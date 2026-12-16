import { useCallback, useEffect, useState } from "react";
import { tables, useWorkflowMutation } from "@/lib/data";

export const SETTINGS_TABLE = "docs-settings";
export const SETTINGS_ID = "settings";
export type DocsSettings = { itglueLinksEnabled: boolean };
const DEFAULTS: DocsSettings = { itglueLinksEnabled: true };

let cached: DocsSettings | null = null;
const listeners = new Set<(value: DocsSettings) => void>();
let inflight: Promise<DocsSettings> | null = null;

function load(force = false): Promise<DocsSettings> {
  if (cached && !force) return Promise.resolve(cached);
  if (inflight && !force) return inflight;
  inflight = tables.get(SETTINGS_TABLE, SETTINGS_ID).then(row => {
    const data = (row?.data ?? {}) as Record<string, unknown>;
    cached = { itglueLinksEnabled: data.itglue_links_enabled !== false };
    listeners.forEach(listener => listener(cached!));
    return cached;
  }).catch(() => { cached = cached ?? DEFAULTS; return cached; }).finally(() => { inflight = null; });
  return inflight;
}

/** Install-wide Docs settings. IT Glue links default on until an administrator turns them off at cutover. */
export function useDocsSettings() {
  const [settings, setSettings] = useState<DocsSettings>(cached ?? DEFAULTS);
  useEffect(() => {
    listeners.add(setSettings);
    void load().then(setSettings);
    return () => { listeners.delete(setSettings); };
  }, []);
  const update = useCallback(async (next: DocsSettings) => {
    await tables.upsert(SETTINGS_TABLE, { id: SETTINGS_ID, data: { itglue_links_enabled: next.itglueLinksEnabled } });
    await load(true);
  }, []);
  return { settings, update };
}

export type MyAccess = { allTypes: boolean; types: Set<string>; loaded: boolean };
const accessCache = new Map<string, MyAccess>();

/** Record types the caller may see; provider staff see every type. */
export function useMyAccess(organizationId: string): MyAccess {
  const workflow = useWorkflowMutation<{ all_types: boolean; types: string[] }>("functions/access.py::docs_my_access");
  const [access, setAccess] = useState<MyAccess>(() => accessCache.get(organizationId) ?? { allTypes: true, types: new Set(), loaded: false });
  useEffect(() => {
    if (!organizationId) { setAccess({ allTypes: true, types: new Set(), loaded: true }); return; }
    const known = accessCache.get(organizationId);
    if (known) { setAccess(known); return; }
    let active = true;
    workflow.mutate({ organization_id: organizationId }).then(result => {
      const value = { allTypes: Boolean(result?.all_types), types: new Set(result?.types ?? []), loaded: true };
      accessCache.set(organizationId, value);
      if (active) setAccess(value);
    }).catch(() => { if (active) setAccess({ allTypes: true, types: new Set(), loaded: true }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);
  return access;
}

export function canSeeType(access: MyAccess, typeKey: string, assetTypeId?: string) {
  if (access.allTypes) return true;
  if (typeKey === "flexible-assets") return access.types.has("flexible-assets:*") || Boolean(assetTypeId && access.types.has(assetTypeId));
  return access.types.has(typeKey);
}
