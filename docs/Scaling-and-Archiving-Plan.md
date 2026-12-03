# Scaling and archiving plan (parked)

Status: **parked** (discussed 3 December 2026, not implemented). Pick this up before the pilot ends, or
earlier if the portal starts to feel slow.

## Expected volume

Planning figure: about 1,000 clearances over 2 years, roughly 2 per working day.

| DB sheet | Rows per clearance | Rows after 1,000 clearances |
|---|---|---|
| Requests | 1 | ~1,000 |
| Signatories | 13 | ~13,000 |
| Ledger | ~15 (13 signatures plus Not Cleared, reopen, deemed, issue, revoke) | ~15,000 |
| AuditLog | ~30–40 | ~35,000 |
| LedgerAnchors | 1 per night with new records | ~500 |

These limits are not a concern at this volume:
- **Sheets:** the 10 million cell limit.
- **Gmail:** the Workspace sending quota (about 30 emails per clearance).
- **Drive:** about 1,000 live forms, PDFs and supporting files.

The concern is **execution speed**, because of how the code reads data.

## Why it would slow down

The timings below are estimates, not measurements.

- **`readObjects_` reads a whole sheet on every call** (`getDataRange().getValues()`). Nothing is cached within an execution.
- **One action re-reads the same tables several times.** A single `applyAction_` (an officer clicks Cleared) calls:
  - `getRequest_`, which reads all of Requests;
  - `getSignatories_`, which reads all of Signatories;
  - `advance_`, which reads both again;
  - the notifications, which read Settings repeatedly through `setting_`;
  - and possibly `applyDeemedClearance_`.

  At ~13,000 signatory rows, each full read is on the order of a second or more.
- **Every portal or dashboard load runs `sweepOverdue_`.** It reads all in-progress Requests and all Signatories.
- **The script lock serializes actions** (`withLock_`, 30 s wait). Slower actions mean officers queue behind each other.
- **`adminData()` sends every clearance plus every signatory row to the browser.** At 1,000 clearances that's megabytes of JSON, and the dashboard table renders slowly.
- **Ledger reads:**
  - `signaturePage_` (every QR scan) reads the whole Ledger and LedgerAnchors to find one record.
  - `ledgerCheckPage_` and `sendLedgerFingerprint` recompute the whole chain through `checkLedgerChain_`.
- **A near-bug in the chain check.** For each record, `checkLedgerChain_` calls:
  - `publicKeyFor_`, which calls `signingKey_`: 3 Script Property reads, and a SigningKeys sheet read when the key isn't the current one;
  - `ledgerCode_`, which calls `verifySecret_`: 1 Script Property read.

  At 15,000 records that's tens of thousands of property reads, which could approach the 6-minute Apps Script limit. The nightly job also RSA-verifies every record every night.

Rough expectations at ~1,000 clearances if nothing changes:

| Operation | Now | At ~1,000 clearances |
|---|---|---|
| Opening the portal | ~1–2 s | ~3–6 s |
| One action | a couple of seconds | ~5–15 s |
| Dashboard | — | noticeably sluggish |
| Ledger check | — | risk of timeout |

## Agreed approach (in order of payoff)

1. **Per-execution table cache.**
   - Memoize `readObjects_` by sheet name in a module-level object.
   - Invalidate (or patch) the cached entry in `appendObjects_` and `updateRow_`.
   - Small change; removes most repeated full-table reads within one click.
2. **Cache secrets, keys and Settings once per execution.**
   - Read `VERIFY_SECRET`, the signing key and SigningKeys once, and reuse them inside `checkLedgerChain_`, `recordChecks_`, `ledgerCode_` and `publicKeyFor_`.
   - Read the Settings sheet once into a map (optionally CacheService for a few minutes).
   - This fixes the ledger-check near-bug.
3. **Direct ledger lookups by row.**
   - Ledger record #N always sits on sheet row N+1: records are append-only, Seq is sequential and starts at 1.
   - `signaturePage_` reads only rows N, N+1 and N+2 (the record and its neighbours), plus the later records for the same Ref/Row that are needed for the SUPERSEDED check.
   - Keep a fallback: if row N+1's Seq isn't N, search the column, so manual edits or inserted rows don't break lookups.
   - For SUPERSEDED, keep it cheap: either a small "latest Seq per Ref+Row" lookup from Signatories (`Signature Seq`), or a TextFinder search on the Ref No column.
4. **Archive finished clearances** (the main long-term fix).
   - **What moves:** when a clearance is COMPLETED (PDF issued) or REVOKED, move its Signatories rows to an archive sheet, `Signatories_Archive` (or one archive spreadsheet per year, e.g. "DAP E-Clearance Archive 2027"). Requests rows stay but are marked archived; optionally they move too.
   - **When:** a scheduled job, e.g. inside `runDailyChecks` or a weekly trigger, moves clearances finished more than N days ago (e.g. 30 days, after the 30-day settlement window). It doesn't happen at the moment of completion, so recent ones stay handy.
   - **Result:** the live Requests and Signatories tables hold only in-progress and recently finished clearances, a few dozen at a time, so every read is small regardless of history.
   - **Code paths to update:**
     - `getRequest_` and `getSignatories_` fall back to the archive when a Ref isn't in the live tables (verification page, reopen and revoke on old items).
     - `adminData` lists active clearances by default, and searches the archive only on demand (a search box or an "Include archived" toggle).
     - `revokeClearance_` must work on archived clearances, since revocation can happen long after completion.
   - **The ledger is NOT archived or split.** It must stay one continuous chain for the fingerprint checks. Item 3 already makes its reads cheap, and records are found by number, so QR links keep working.
   - Live forms and PDFs stay where they are in Drive (Completed Clearances folder). Only the DB rows move.
5. **Lighter dashboard.**
   - `adminData` returns a summary list only: employee, ref, office, stage, progress count, effectivity, links.
   - Signatory details for a clearance are fetched when its row is clicked, through a new `adminDetails(ref)` call.
   - Optionally, page the list (e.g. 50 at a time) and search on the server.
6. **Faster nightly ledger job.**
   - Recompute the hash chain fully each night. SHA-256 over ~15,000 records is fast once item 2 is in.
   - RSA-verify only the records added since the last fingerprint (`LEDGER_ANCHOR_SEQ`), plus a full RSA sweep weekly or monthly.
   - Optional: anchor-to-anchor checking for the one-click page. It may verify from the previous emailed fingerprint forward, but a full recompute stays the default for audits.
7. **Roll the AuditLog over yearly.** Move rows older than the current year to `AuditLog_YYYY` sheets, or to the yearly archive spreadsheet.

## Recommendation recorded

- **Items 1–3:** small; do them first. Item 2 fixes the near-bug.
- **Item 4 (archiving):** before the pilot ends.
- **Items 5–7:** as volume grows, or if extended to Contract of Service personnel, which would multiply volume.

## Things to keep true when implementing

- **Never rewrite or reorder Ledger rows.** Seq maps to row number, and the chain depends on order.
- **Archived clearances must stay verifiable:**
  - the clearance QR (`?v=`) and signature QRs (`?s=`) must resolve;
  - REVOKED must still show for revoked clearances.
- **Keep the DB upgrade automatic:** bump `SCHEMA_VERSION` for new sheets such as the archive or yearly audit sheets.
- **Test at volume:** before release, run the Node simulation harness with a synthetic 1,000-clearance dataset, and time `portalData`, `applyAction_`, `adminData`, `signaturePage_`, `ledgerCheckPage_` and `sendLedgerFingerprint`, with an instrumented `SpreadsheetApp` mock that counts and times sheet reads.
