# Bifrost Vault credential bindings

Status: **offline only**. Attaching and display both fail closed until the
Vault handoff and display continuity are qualified. Contract: Bifrost Vault
ADR-0008, contract v1 (MTG-Thomas/bifrost-workspace-next,
`docs/vault/adr/0008-openbao-docs.md`).

Credentials migrated from IT Glue live in Bifrost Vault (OpenBao). Docs
never stores, resolves or reveals a credential. It records only that a
verified Vault binding belongs to one imported record.

## Docs to Vault: the crosswalk

`docs_credential_crosswalk(organization_id)` projects the organization's
`docs-source-map` rows for `configurations`, `flexible_assets`, `documents`,
`locations`, `domains` and `ssl_certificates`. Each row has these fields only:
`crosswalk_version, source_system, source_organization_id, parent_kind,
parent_source_id, organization_id, asset_kind, asset_id, imported_at`. The
response also carries the current IT Glue mapping's `mapping_id` and
`mapping_updated_at`, which Vault pins in its provenance.

- `imported_at` is the map row's `migrated_at`: the **last source-driven
  write**, not the first import. Any IT Glue edit to the parent changes it.
- `asset_id` is `uuid5(bc379242-26d8-5fc6-9986-b659b8ab71f4,
  "bifrost-docs:{organization_id}:{asset_kind}:{parent_source_id}")`. It is
  deterministic, not secret, and reveals the parent source ID by enumeration.
- The organization must be active and have an IT Glue mapping read through
  `integrations.get_mapping("IT Glue", scope=organization_id)`.
- A row is held, not projected, when:
  - the map's source organization differs from the mapping's. This includes
    records of an IT Glue organization merged into this one
    (MIGRATING_FROM_ITGLUE.md);
  - the ID is inconsistent;
  - the record is not live.

  A live record is in the same organization, unarchived, has
  `source_system: itglue` and the map's `source_id`, and is of exactly that
  kind. Configurations and flexible assets share `docs-assets`: a
  configuration has `flexible_asset_type_id == CONFIGURATION_TYPE_ID`, and a
  flexible asset has a non-empty type other than that.

## Vault to Docs: binding batches

`docs_credential_bindings_attach(batch, provenance)` takes the batch as its
**exact JSON text**. The batch is `{batch_version: 1, batch_id, bindings:
[{organization_id, asset_kind, asset_id, purpose: "itglue_password",
binding_id}]}` for one organization.

- The digest is SHA-256 over the exact UTF-8 bytes received, including
  whitespace and key order. A reformatted batch is a different batch.
- Duplicate keys are rejected without echoing the key.

Provenance (`verify_provenance`) must pin all of the following:

- the batch digest;
- the organization and approved source organization;
- the mapping's `mapping_id` and `mapping_updated_at`;
- the validity window;
- the complete crosswalk snapshot: each `asset_id` mapped to the
  `migrated_at` Vault verified, or `unparented` for an organization binding.

Every binding is validated before anything is written, including on a replay
of an applied batch; one failure rejects the whole batch. The shared typed
validation, also used for display, checks that:

- a unique map row exists in the same organization with the approved source
  organization, a consistent ID and the verified `migrated_at`;
- the record is live, source-owned and of that kind;
- the organization is active and its current mapping equals the approved
  triple (source organization, `mapping_id`, `mapping_updated_at`), so a
  remap, including a remap and restore, is detected.

`organization` bindings need `asset_id == organization_id` and verified
unparented evidence.

Writes happen in this order:

1. The batch receipt is inserted (`applying`).
2. New rows are inserted as `pending`. These are inserts, never upserts.
3. Scope is rechecked.
4. This batch's pending rows become `active`.
5. The commit gate re-reads the complete final set. That covers new rows and
   no-ops. Every row must still exist, be `active`, be consistent with the
   batch and point at a valid target.
6. The commit gate checks scope and the validity window again, immediately
   before the receipt write.
7. The receipt becomes `applied`.

Nothing displays until step 7. An interruption at any step leaves the batch
hidden, and an exact retry with the same proof resumes it. Rows of this batch
that are `active` while the receipt reads `applying` are a normal staged
state, and the retry accepts them. If the final response is lost after step
7, the retry returns `already_applied`. A failed commit gate leaves the
receipt at `applying`.

| Case | Result |
| --- | --- |
| Same batch again, everything still valid | `already_applied` |
| Same batch again, a row withdrawn, missing or a target no longer valid | Rejected; missing rows are never recreated |
| Batch ID reused with different bytes | Rejected |
| Same binding ID and tuple in a new batch, same approved scope, original row `active` in an `applied` batch | No-op; original `attached_at` kept |
| Same tuple under a different source organization or mapping revision | Rejected |
| Another batch's row that is `pending`, or whose batch is not `applied` | Rejected |
| Own-batch row without a receipt, or `pending` in an `applied` batch | Rejected |
| Own-batch row `active` while the receipt reads `applying` | Staged; an exact retry resumes it |
| Binding ID reused for a different tuple, or withdrawn | Rejected |
| Two binding IDs on one record | Two rows; nothing is overwritten |

## Storage, withdrawal and display

`docs-credential-bindings` (keyed by `binding_id`) and
`docs-credential-binding-batches` have one table policy: platform
administrators or provider Docs Administrators may `read`, `create` and
`update`. Nobody has `delete`. No export, search, index, revision, app or
agent tool reads them. The workflows are operator `workflow`s, not agent
tools.

When migration deletes a source-owned record, its pending and active bindings
are tombstoned (`state: withdrawn`) before anything else is removed. Rows are
never deleted. Because IDs are deterministic, a re-imported or remapped record
returns with the same `asset_id`; its old bindings stay withdrawn and their
IDs cannot be reused.

`docs_credential_placeholders` returns only counts. A row counts only if all
of these hold:

- it is `active` and its batch is `applied`;
- the organization is active, for every asset kind;
- its approved triple equals the current mapping;
- the shared target validation passes;
- `verify_display_continuity` returns `True`. The verifier receives the row
  with `binding_id` taken from the document ID, never from the writable row
  body. Two bindings on one record therefore stay distinguishable.

Any read failure suppresses every placeholder for the record.
`verify_display_continuity` fails closed today, so nothing is shown.

## Limits

The binding, batch, source-map and target rows are writable Docs data. A
provider administrator can edit them directly, which is why they corroborate
but never establish provenance or continuity. Both trust decisions belong to
verifiers that are not yet qualified.

## Live prerequisites

- A qualified provenance mechanism: `verify_provenance` fails closed.
- A qualified display-continuity verifier: `verify_display_continuity` fails
  closed.
- Serialized attach and withdrawal for an organization. Concurrent runs are
  not yet coordinated.
- Proof that the deployed table store's `insert` refuses an existing ID. The
  tests model that behaviour; it has not been shown against the live store.
- A Docs UI placeholder, the pre-ingestion file hold, and Vault's V9 run.
