/** Browser twin of modules/migration_core.stable_id (UUIDv5 over the Docs namespace). */
const NAMESPACE = "bc379242-26d8-5fc6-9986-b659b8ab71f4";

function uuidBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  return Uint8Array.from({ length: 16 }, (_, index) => parseInt(hex.slice(index * 2, index * 2 + 2), 16));
}

export async function uuidV5(name: string, namespace = NAMESPACE): Promise<string> {
  const ns = uuidBytes(namespace);
  const data = new TextEncoder().encode(name);
  const input = new Uint8Array(ns.length + data.length);
  input.set(ns); input.set(data, ns.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", input)).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function stableId(organizationId: string, resourceType: string, sourceId: string | number): Promise<string> {
  return uuidV5(`bifrost-docs:${organizationId}:${resourceType}:${sourceId}`);
}
