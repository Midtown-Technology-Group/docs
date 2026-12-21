# Bifrost Vault credential bindings

Status: **offline only**. Attaching is disabled until the Vault handoff
provenance is qualified. Contract: Bifrost Vault ADR-0008, contract v1
(MTG-Thomas/bifrost-workspace-next, `docs/vault/adr/0008-openbao-docs.md`).

Credentials migrated from IT Glue live in Bifrost Vault (OpenBao). Docs
never stores, resolves or reveals a credential. It records only that a
verified Vault binding belongs to one imported record.

## Docs to Vault: the crosswalk

`docs_credential_crosswalk(organization_id)` projects the organization's
`docs-source-map` rows for `configurations`, `flexible_assets`, `documents`,
`locations`, `domains` and `ssl_certificates`. It returns these fields only:
`crosswalk_version, source_system, source_organization_id, parent_kind,
parent_source_id, organization_id, asset_kind, asset_id, imported_at`.

- `imported_at` is the map row's `migrated_at`: the **last source-driven
  write**, not the first import. Any IT Glue edit to the parent changes it.
- `asset_id` is `uuid5(bc379242-26d8-5fc6-9986-b659b8ab71f4,
  "bifrost-docs:{organization_id}:{asset_kind}:{parent_source_id}")`. It is
  deterministic, not secret, and reveals the parent source ID by enumeration.
- Rows are held (not projected) when the map's source organization differs
  from the current IT Glue mapping, the ID is inconsistent, or the record is
  missing, archived or of another kind. Configurations and flexible assets
  share `docs-assets`; a configuration's `flexible_asset_type_id` is
  `CONFIGURATION_TYPE_ID`.

## Vault to Docs: binding batches

`docs_credential_bindings_attach(batch, provenance)` takes the batch as its
**exact JSON text** so duplicate keys can be rejected; workflow parameters
would already have collapsed them. The batch is
`{batch_version: 1, batch_id, bindings: [{organization_id, asset_kind,
asset_id, purpose: "itglue_password", binding_id}]}` for one organization.

Every binding is checked before anything is written; one failure rejects the
whole batch. Checks: provenance matches the batch digest, organization and
validity window; the current IT Glue mapping equals the approved source
organization; a unique map row exists in the same organization with that
source organization, a consistent ID and the `migrated_at` Vault verified;
the record is live, unarchived and of that kind. `organization` bindings need
`asset_id == organization_id`, verified unparented evidence and a live
organization.

| Case | Result |
| --- | --- |
| Same batch again | `already_applied` |
| Batch ID reused with different content | Rejected |
| Same binding ID and tuple in a new batch | No-op; original `attached_at` kept |
| Binding ID reused for a different tuple, or withdrawn | Rejected |
| Two binding IDs on one record | Two rows; nothing is overwritten |

## Storage, withdrawal and display

`docs-credential-bindings` (keyed by `binding_id`) and
`docs-credential-binding-batches` have one table policy: platform
administrators or provider Docs Administrators. No export, search, index,
revision, app or agent tool reads them; the workflows are operator
`workflow`s, not agent tools.

When migration deletes a source-owned record, its bindings are tombstoned
(`state: withdrawn`) before anything else is removed. Rows are never deleted.
Because IDs are deterministic, a re-imported or remapped record returns with
the same `asset_id`; its old bindings stay withdrawn and their IDs cannot be
reused.

`docs_credential_placeholders` returns only counts. It suppresses every
placeholder when the mapping, map row or record can't be read or no longer
matches the binding's approved source organization.

## Live prerequisites

- A qualified provenance mechanism (`verify_provenance` currently fails closed).
- A mapping revision or equivalent: an organization remapped and restored
  between two reads cannot be detected today.
- A Docs UI placeholder, the pre-ingestion file hold, and Vault's V9 run.
