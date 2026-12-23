# Migrating from IT Glue

The migration reads the IT Glue REST API. It never downloads a full account export. Each
completed run is a one-way sync:

- It creates or updates Bifrost copies of IT Glue records.
- It overwrites a copy's mapped fields only when the IT Glue source has changed. A local
  edit stays until then.
- It deletes a copy only after a complete listing omits the record and a direct API lookup
  returns 404.
- Records authored in Bifrost are never touched.

Runs are checkpointed per resource, and destination IDs are deterministic. You can stop and
resume a run at any point without creating duplicates.

## 1. Connect IT Glue

1. In Bifrost Integrations, open **IT Glue**. Set its secret `api_key`, which needs read
   access, including passwords if you want their values. Optionally set `base_url`; the
   default is `https://api.itglue.com`.
2. Add a mapping for each organization to migrate. The mapping's scope is the Bifrost
   organization, and its external entity ID is the IT Glue organization ID. The importer uses
   only these mappings, plus any merges (below). It does not create organizations or match
   them by name.
3. Make sure `docs_secrets_initialize` has run (see the README).

### When one customer has absorbed another

A mapping pairs one Bifrost organization with one IT Glue organization. To import a second
IT Glue organization into the same place, run `docs_migration_merge_source` as a provider
Docs Administrator with the second organization's IT Glue ID and the Bifrost organization ID.

- The Bifrost organization keeps its own mapping, and each run for it imports both sources.
- The second organization stops importing through its own mapping. The mapping itself is not
  changed, so other tools that use it are unaffected.
- The merge is refused if the second organization was already imported somewhere else.
- `docs_migration_unmerge_source` ends a merge. The next run for the Bifrost organization
  **deletes** the merged records from Docs.
- Bifrost Vault's crosswalk covers only the organization's own mapped source. Merged records
  are held there as a mapping mismatch, so no credential can be bound to them yet.

Rolling back to 0.4.9+mtg.1 or earlier: those versions do not know about merges, and an
import there deletes the merged records. A later import on this version restores them.

## 2. Proof run

As a provider Docs Administrator, open Administration → IT Glue migration. Start a **proof**
run for exactly one organization. Choose one with nested folders, attachments, inline
images, restricted and archived records, passwords (including TOTP and custom-asset password
fields), configuration interfaces and related items.

Check:

- Records, folders, images and attachments render. Restricted items stay restricted.
- Password values reveal correctly, and the reveals appear in the audit trail.
- Stopping and resuming the run creates no duplicates.
- A local edit survives a rerun with no source change, and is replaced after the source
  changes.

## 3. Bulk and delta runs

Run **bulk** for the remaining organizations, then **delta** runs as often as you like until
cutover. Monitor progress and retry failed resources from the migration page. Unmapped
organizations are reported, never guessed.

Records whose text looks like it carries a credential are skipped and counted as held. See
[ITGLUE_TEXT_HOLD.md](ITGLUE_TEXT_HOLD.md) for finding and cleaning them up.

## 4. One-time-password seeds

IT Glue's API returns only the current OTP code, never the seed. For each organization, run
`docs_import_otp_seeds` as a provider Docs Administrator. It creates a password-protected,
passwords-only IT Glue export, reads the `otp_secret` column over ranged HTTP requests,
encrypts each seed into its password row, audits the import, and deletes the export. Rerun
it after a sync adds new OTP logins.

## 5. Cutover

1. Stop writes in IT Glue, run a final delta, and resolve any reported failures.
2. Turn off IT Glue links in Settings → IT Glue. Source URLs stay stored as provenance.
3. Give customer roles their record-type grants, if they will use the app.
4. Keep IT Glue read-only until you no longer need it for reference.

## Backup

Use Bifrost's platform full backup, which covers configs, secrets, table data and files.
Include the `bifrost_docs_secret_keyring` secret config, and check that the IT Glue
Integration credential is present after a restore.
