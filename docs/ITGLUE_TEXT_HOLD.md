# IT Glue credential text hold

Status: **on**. The importer never reads IT Glue password records, but people
also paste passwords and BitLocker recovery keys into notes, document bodies,
text fields and titles. Imported as they are, those would be readable by
every role that can read the record. `modules/text_hold.py` checks each
record before it is saved, and the importer skips a flagged one. Changing
what is held is a reviewed code change, not a setting.

## What is checked

The exact row about to be saved: name, notes, HTML body, traits, network
interfaces and the raw source attributes. The signals are:

| Signal | Meaning |
| --- | --- |
| `bitlocker_key` | Six to eight groups of six digits |
| `private_key` | A PEM private key header |
| `password` | A value after a password-like label, or in a field named for one |
| `api_key` | A long value after an API key, client secret or token label |
| `pin` | Four to eight digits after a PIN, alarm, door or gate code label |
| `url_credential` | A user and password, or a secret parameter, in a link |
| `title` | A document whose title suggests credentials, such as "BitLocker keys". Only checked once IT Glue files are released |

For `password`, a plain word counts as a value when the text states it as one:
"password is Welcome", "Pass: Welcome", a quoted value, or a cell under or
beside a "Password" or "Username / Password" table heading. Ordinary phrases
such as "password is required" or "see Keeper" do not count.

`title` applies to documents only, because their credential may be in an image
or attachment. While the [file hold](ITGLUE_FILE_HOLD.md) keeps those out, a
title alone does not hold a document: its title and text are still checked for
the other signals. Releasing the file hold turns the title check back on, so
such documents are held again until someone reviews their files.

Software license keys are not held. They are ordinary inventory data, and
anyone who can read the record can read them. Configuration types,
configuration statuses and flexible asset types are not checked. They define
fields and hold no customer text.

## What happens to a flagged record

- No row, relationship, file, search entry or source map is written.
- The migration item is `skipped` with disposition
  `held_for_credential_review`. `held_text_signals` lists the signal names.
- The matched text, record name and field name are never logged or stored.
- A copy saved by an earlier run is left as it was, not updated or deleted.
- The rest of the organization imports as usual.

`docs_migration_status` counts these as `held_for_credentials`. They are also
included in `skipped`.

## Cleaning up

Find the record in IT Glue from the item's `source_id`. Move the credential
to where it belongs, remove it from the text or title, and rotate it if it
was widely readable. The next import picks the record up.

## Limitations

- This is a pattern check. It can hold a harmless record, and it can miss a
  secret that has no label, or a plain word in an unusual sentence. It does
  not replace review.
- Records saved before this hold existed are not checked again until their
  source changes. Even then, the saved copy stays as it was.
- Search separately refuses a full recovery key, whatever the document's
  origin (`modules/indexing_core.py`).
