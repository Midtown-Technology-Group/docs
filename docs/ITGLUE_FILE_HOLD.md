# IT Glue file hold

Status: **on**. Bifrost Vault ADR-0008 requires every IT Glue file to be held
before ingestion until a reviewed classification exists, and requires image
descriptions to stay off while review is absent. Both are code gates in
`modules/file_hold.py` (`itglue_files_held`, `image_descriptions_held`).
Releasing either one is a reviewed code change, not a setting.

## What is held

Attachments and document images, including legacy inline images. No IT Glue
file is downloaded, uploaded to managed storage, previewed, indexed or sent
to a model on any path:

- import, retry and resume;
- child-only sync of unchanged parents;
- export file recovery (start, resume, already-queued steps and member
  transfer);
- inline index sync, the admin repair page and the scheduled image pickup.

`_transfer_file`, `_transfer_member` and `_describe` refuse while held, as
defense in depth behind the callers' checks.

Image descriptions are off for every image while held, native editor uploads
included. No row, cached description, byte or model is read. Documents index
as text with image placeholders. The scheduled pickup leaves its queue intact
for after release. Interactive uploads are unchanged.

## What still imports

Records, fields, document text and relationships import and reconcile as
usual. In imported HTML (document bodies, notes, rich-text traits), every
inline image source is blanked. That covers `src`, `data-src`, `lowsrc` and
`dynsrc`, and always `srcset`. The only exception is the canonical
`bifrost-attachment:` reference of a stored file that is all of the
following:

- this organization's verified IT Glue copy of that exact image;
- attached to this exact document;
- at the document's restriction level and in the matching location;
- registered, with a valid digest, and neither quarantined nor failed.

A held image gets no reference and no gallery tag, so presentation never
creates an unresolved link. A `bifrost-attachment:` reference already in
incoming HTML is not trusted. The unchanged-document image backfill does
nothing while held, so existing content and references stay as they are.

## Nothing is deleted

- Existing attachment rows and stored objects are untouched. Attachment
  children are not pruned while held.
- A source deletion of a record that has any stored file is held for review.
  Credential bindings are withdrawn first. The record, its files,
  relationships and map stay, so nothing is orphaned and a later record
  with the same deterministic ID cannot silently reattach them.
- Reconciliation records the item as `skipped` with disposition
  `deletion_held_for_file_review`.
- An organization remap that would retire such a record stops with the same
  error.

Records without files delete as before.

## Reporting

Each migration item records `held_file_count` and up to 50 `held_files`
entries. Each entry has only these fields:

- `file_kind`;
- the numeric IT Glue `source_id`, or `null` for a composite or opaque ID;
- a validated `content_type`;
- `declared_size_bytes`;
- `source_missing`.

No file name, URL, alias or byte is kept.

## Release

Releasing the hold takes a reviewed change to the gate. After release, the
next run's child sync transfers held attachments and images: it runs for
every document and every parent with includes. The document backfill then
links them in unedited document bodies.

Inline image sources already blanked in notes or rich-text fields of
unchanged parents return only when the source record changes.

## Limitations

- Image sources outside `<img>` and `<source>` (CSS `url()`, SVG `<image>`)
  are not rewritten. The app's sanitizers already drop `style`, `object` and
  `embed`.
- Native attachments that a user added to an imported record count as stored
  files for the deletion hold.
