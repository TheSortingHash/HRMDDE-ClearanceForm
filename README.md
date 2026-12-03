# DAP E-Clearance System (Prototype)

Electronic processing of CS Form No. 7 (Clearance Form) for plantilla personnel under
**MC-2026-014, Electronic Clearance Processing**. Built entirely on Google Workspace and
Google Apps Script, running under the host account **comben@dap.edu.ph** for the prototype.

## How officers act: the Officer Portal

Signatories get a branded email with the employee's details (name, position, office, purpose,
effectivity, due date) and an **Open in E-Clearance Portal** link. The portal is a page of the same
Apps Script web app, deployed as *Execute as: Me (comben@dap.edu.ph)* and *Who has access: Anyone
within DAP*:

- Google identifies the signed-in DAP account (`Session.getActiveUser()`), so no separate login is needed.
- Officers get **no** edit access to the database or the forms. Only the host account writes.
- An officer sees and acts only on rows assigned to their email or their designated alternate.

The portal has three tabs:

| Tab | Who | What |
|---|---|---|
| Pending My Action | every signatory | Their rows that are due, grouped by employee, with the deadline and working days left, and action buttons. Not Cleared, Hold and pending-case actions require at least 25 characters of specific details. |
| Recently Acted | every signatory | Their last 50 actions, with links to the live forms. |
| All Clearances | `HRMDD_ADMINS` | Every clearance sorted alphabetically, with search, progress, and links to the live form, PDF, folders, template and DB. Click a row to see each signatory, and **Reopen** a row with a stated reason. |

Rules enforced on the server:
- A row can only be acted on by its officer or their alternate, once its step is current, and only while every earlier step is done.
- Cleared, No Pending Case and Certify are final. Only an HRMDD admin can reopen them.
- Reopening a row removes its notation, gives it a new 3-working-day deadline, sends later steps that were emailed but not acted on back to waiting, and notifies the officer and employee.
- Notations read `Electronically signed by NAME · 23 Nov 2026, 10:14 AM`, and say "(alternate)" when an alternate signs.

## Access

The web app deployment is *Anyone within DAP* so Google can identify the user. What each person can see is
decided in `Access.gs`, and every page and server call checks it:

| Who | Access |
|---|---|
| Host account (comben@) | Everything: New Clearance Request, All Clearances, admin actions |
| `INTAKE_USERS` (blank = host only) | New Clearance Request |
| `HRMDD_ADMINS` | All Clearances, plus Reopen, Revoke and Generate final PDF |
| `RSP_USERS` (selected RSP staff) | All Clearances (view only) |
| Signatories: anyone in the Officers directory (or their alternate), or a Supervisor or Head on any clearance | Officer Portal, their own rows only |
| Everyone else | "Access restricted" |

## Separation documents

A clearance can only be filed with the employee's **approved Notice of Separation** (always required) and
**CS Form No. 10, Acceptance of Resignation** (required for resignations, optional otherwise). Both are uploaded on
the intake form (PDF, Word, JPG or PNG, up to 10 MB) and filed in `Supporting Documents/<Ref> — <Name>/`,
shared view-only with HRMDD admins and RSP users. The dashboard links to the folder. Because the clearance is
initiated through the approved notice, the employee's signature line on the form reads *"Initiated through approved
Notice of Separation (on file) · date"*.

## Emails

| Email | To | Cc | Thread |
|---|---|---|---|
| Clearance filed, each signature, reopen, all signed | Employee (personal email) | Immediate Supervisor (+ clearance@) | **One "Clearance updates" thread per clearance** |
| Action needed (with portal link) | Signatory, one email listing all their rows | Alternates (+ clearance@) | One per routing step |
| Not Cleared / pending case / investigation | Employee | Officer, Supervisor (+ clearance@) | Own thread, Reply-To = officer |
| Part V Hold | Employee | EVP, HRMDD admins, Supervisor (+ clearance@) | Own thread, Reply-To = HRMDD |

"(+ clearance@)" means clearance@dap.edu.ph is copied only when `TEST_MODE` is off. The update thread is
kept together using the Gmail API (In-Reply-To/References headers), so it shows as one conversation in every inbox.

## Employee directory (autofill)

The **Employees** sheet in the DB holds the full directory from the E-Payment Hub *Payee_Database*:
`HRIS Number`, `Employee Name (HRIS)`, `DAP Email`, plus optional `Position`, `Office` and `Active`.
On the intake form, the employee, supervisor and head name fields suggest **active** employees as you type.
Picking a name fills the HRIS No. (and the position and office if present) for the employee, and the DAP email
for the supervisor and head. Names not in the list can still be typed.

Loading it, either way:
- **`importEmployees()`** (recommended, repeatable): put the E-Payment Hub spreadsheet ID in
  **Settings → EMPLOYEE_SOURCE_ID** (comben@ needs view access) and run the function. It rewrites the sheet,
  keeping any Position or Office typed by HRMDD and any employees added by hand.
- **One-time CSV:** `Employees_import.csv` was generated with the same rules (git-ignored, never committed).
  In the Employees sheet, use File → Import → Upload → *Replace current sheet*.

Rules: an employee is **Active** only with an @dap.edu.ph email. Rows marked "inactive employee", or with a
non-DAP email, are kept but not suggested. HRIS numbers are stored as text. The employee list is never stored
in this repository.

## Agreed workflow

| Stage | Signatories | Buttons | Deemed clearance |
|---|---|---|---|
| Part II | Immediate Supervisor **then** Head of Office. **Starts at filing, in parallel with Part III.** Clearing requires uploading the **turnover report** | Cleared (+ turnover report) / Not Cleared / On OB-Leave | Yes: 3 working days, or 7 if on OB/leave |
| Part III | All 9 office rows **in parallel**, from filing; officers with several rows get one email with buttons per row | Cleared / Not Cleared / On OB-Leave | Yes: 3 working days, or 7 if on OB/leave |
| Part IV | Internal Affairs / Legal | No Pending Case / With Pending Admin Case / With Ongoing Investigation | No |
| Part V | Acting Executive Vice President | Certify / Hold (remarks go to HRMDD **and** the employee) | No |

- **Routing:** Parts II and III start together when the clearance is filed. Part IV starts when every Part II and
  Part III row is cleared, and Part V after Part IV. The dependencies are set in `SIGNATORY_ROWS`
  (`after` / `afterParts`, in Config.gs). The live form highlights every Part in progress in gold.
- **Turnover report:** when the Immediate Supervisor or Head of Office clicks **Cleared**, the portal requires a
  file (PDF, Word, JPG or PNG, up to 10 MB). It is filed in `Supporting Documents/<Ref> — <Name>/`, linked on the
  dashboard, and noted in the employee's update. Deemed clearance (no action) does not require it.
- Working days exclude weekends and the dates in the HRMDD-maintained Holidays sheet.
- Reminders: day 2 for Parts II and III. Parts IV and V get a reminder every 2 working days,
  cc clearance@dap.edu.ph.
- Extra reminder to every signatory still pending or Not Cleared **5 days before the 30-day
  deadline** (30 calendar days from the Date of Effectivity, §III.D.3).
- A recorded Cleared, No Pending Case or Certify is final. Only an HRMDD admin action can reopen it.
- There is no "cleared subject to terminal-pay deduction" status. An unsettled accountability stays Not Cleared.
- On completion, the form is exported to PDF with a QR code that links to a verification page
  showing minimal details and the PDF link.
- Intake is a DAP-branded web app used by HRMDD-RSP. Office of Assignment is free text for now.
  The prototype covers plantilla personnel only.

## Daily checks (Phase 3)

`runDailyChecks` runs every day at 7 AM (Asia/Manila). `setupSystem` installs it, and `installTriggers` re-installs it.

| Check | When | What happens |
|---|---|---|
| Deemed clearance (Parts II–III, §III.E) | Any day, once a row is past its due date (3 working days, or 7 if extended) and still not acted on | The row becomes **Deemed Cleared**, with the notation "Deemed cleared (MC-2026-014 §III.E)" on the form. The officer is emailed (cc alternate + clearance@) with the §III.E.4 note that later-found accountabilities are not waived. The employee is told in the update thread, and routing moves on. Not Cleared rows are never deemed. |
| Day-2 reminder (Parts II–III) | Working days, when 1 working day is left | One reminder per officer, listing all their rows. It is sent again if the deadline was extended. |
| Parts IV–V reminder | Working days, every 2 working days while pending | Reminder email (cc clearance@). These Parts are never deemed cleared. |
| 30-day reminder (§III.D.3) | First working day on or after Date of Effectivity + 25 days, once per clearance | A final reminder to every Part II–IV signatory still pending or Not Cleared, and a note to the employee in the update thread listing what is still open. |

**Rows lock at the deadline (11:59 PM of the due date).** As soon as anyone opens the portal or dashboard after a
deadline, overdue rows are deemed cleared and routing moves on. An officer who tries to act on an expired row is
told it has been deemed cleared. The 7 AM run catches anything not yet swept, and sends the reminders.

**Testing without waiting days** (only while `TEST_MODE` is on; each uses the most recent in-progress clearance):
`testReminders` (makes the current rows due for a reminder), `testDeemedClearance` (makes current Part II–III rows
overdue), `testFinalReminder` (moves the Date of Effectivity 25 days back). Each runs the daily checks immediately.
Reminders only go out on working days, so run them on a weekday.

## Final electronic clearance (Phase 4)

When Part V is certified, `finalizeClearance_` runs automatically:
1. A QR code is placed at the top right of the form. It opens the **verification page**
   (`VERIFY_URL?v=REF&k=CODE`, with an 8-character code derived from the reference number, so other
   clearances cannot be looked up by guessing). If **Settings → VERIFY_URL** is blank, the QR opens the PDF itself.
2. The form (both sheets) is exported to PDF (**Settings → PDF_PAPER_SIZE**: `oficio` = 8.5" × 13" by default,
   or `legal` or `A4`), saved in
   *Completed Clearances* and shared as *anyone with the link can view*. The live form moves to that folder too.
3. The request becomes **COMPLETED**, and the employee gets the PDF **attached** in their update thread (cc Supervisor).

The verification page shows only: the VALID or REVOKED status, Ref No., employee name, Date of Effectivity,
completion date and a *View PDF* button.

**QR code:** generated inside the script by `QrCode.gs`, with no outside service. To keep it easy to scan, it uses the
smallest QR version that fits, keeping error-correction level M (15%) unless level L (7%) gives a smaller code.
It is printed at about 3.4 cm. A verification link (about 140 characters) becomes a 45 × 45 version-7 code, and a
direct PDF link a 33 × 33 version-4 code. The encoder was checked against the reference `qrcode` library (all test
matrices and PNGs identical, versions 1–20, levels L and M) and decoded with zxing-cpp (34/34).
If finalization fails, the request stays **All signed · PDF pending**, and the dashboard shows a
**Generate final PDF** button. Admins can also **Revoke** a completed clearance (with a reason), after which the
verification page shows REVOKED.

**Testing:** file a clearance, run `testFastForwardToEVP` (clears Parts II–IV as TEST), then certify as the EVP
(anchetam@) in the portal.

## Verifiable signatures and the signature ledger

Every signature and decision is sealed in an append-only **signature ledger** (DB sheet **Ledger**, `Ledger.gs`).
This covers Cleared, Not Cleared, the Legal and EVP choices, deemed clearance, demo fast-forward, HRMDD reopen,
final PDF issue and revoke.

Each record holds:
- the office and Part;
- the officer of record;
- the DAP account that actually clicked (from Google sign-in);
- the time, to the second;
- SHA-256 fingerprints of the details and of the turnover report or final PDF.

Each record is then sealed three ways:

1. **Hash chain:** the record's SHA-256 includes the previous record's hash. Changing any old record breaks every
   link after it.
2. **Signature code** (e.g. `KS47-2L3D-ZTZY`): derived from the hash with a secret. It is printed under the
   signature on the form and carried in the QR.
3. **RSA-2048 digital signature** with DAP's signing key (`Crypto.gs`). The key is generated inside Apps Script
   by `setupSystem` / `setupSigningKey`.
   - The private key stays in Script Properties.
   - The public key is in the **SigningKeys** sheet and on every verification page.
   - The page re-checks the signature **in the visitor's own browser**, so it doesn't rely on DAP's server.

**On the form:** each signature has a small QR in the Signature column. For Part II it sits beside the signature
line; for Part V, beside the EVP's certification. The note under the officer's name reads
*Electronically signed · date · Sig. CODE*. Scanning the QR opens `VERIFY_URL?s=<no.>.<code>`, which shows:
- the office signed for and the action;
- the officer of record;
- who executed it, with a **masked email** (e.g. `ma*******r@dap.edu.ph`);
- date and time;
- the clearance;
- the signature code;
- the chain status;
- the key check;
- whether the record is in a fingerprint email yet.

A reopened or replaced signature shows **SUPERSEDED**, and a record that no longer matches its seals shows
**ALTERED**. The final clearance's verification page also lists every signature (each code links to its own
page) and the PDF's SHA-256.

**Nightly ledger fingerprint:** at 11 PM, `sendLedgerFingerprint` emails the hash of the latest record to
**Settings → LEDGER_CUSTODIAN** (default `ad-gse2@dap.edu.ph`), but only on days with new records.
- The whole chain is checked first, and the email warns if anything fails.
- The email's **Check this fingerprint** button (`VERIFY_URL?ledger=N&fp=…`) recomputes the ledger now and shows
  MATCHES or DOES NOT MATCH.
- Because that email sits outside HRMDD's control, even someone with full access to the system could not
  rewrite past signatures without the mismatch showing.
- Sent fingerprints are listed in **LedgerAnchors**.

**Editor functions:**
- `verifyLedger`: checks every record, link, code and RSA signature.
- `sendLedgerFingerprint`: sends now, if there are new records.
- `setupSigningKey`: prints the Key ID and public key.
- `rotateSigningKey`: new key; old signatures stay verifiable under their Key ID.

**System statement (top left of every form, from filing):**
*"Generated through the DAP E-Clearance System. Every e-signature is verified by DAP Google sign-in, time-stamped,
and sealed with SHA-256 hash chaining and an RSA-2048 digital signature (Key ID …). Scan a signature's QR to verify
it. No wet signature needed."*
Under the final QR (top right), a caption reads *"Scan to verify this clearance and view the original file online."*
Both need a template built by release-14 or later, so run `rebuildTemplate` once (`checkConfig` warns if you haven't).
Forms filed on an older template work as before, without the statement.

Signature QRs are about 1.1 cm when printed (41 × 41 modules, about 0.27 mm each). In tests they decoded under
blur and noise with zxing-cpp. They need a reasonably sharp print: hold the phone about 8–10 cm away. The QR link
uses the short `script.google.com/macros/s/…` form of VERIFY_URL to keep the code small.

## Template rework (rebuildTemplate)

The cleanup also:
- trims the grid to A1:O53 (form) and A1:F34 (instructions), so the PDF fills the page width;
- shows the Date of Filing (row 8 was 2 px), makes room for the employee's name and notation (row 17), and
  unhides row 49 for the EVP's signature notation;
- removes the original drawn check boxes in Parts II and IV, which overlapped the ☐/☑ marks;
- puts Ref. No. left of the QR code, and keeps the QR inside the form border.

- enlarges the whole form ×1.7 (`FORM_SCALE` in Config.gs: column widths, row heights, fonts, header image),
  because Google's PDF export only shrinks content to fit and never enlarges it;
- the PDF contains **page 1 only** (the Clearance Form sheet, *fit to page*). The Instructions sheet stays in the
  live form for reference.

After pulling these changes, run **`rebuildTemplate`**, and **deploy a new version of the web app**. Intake runs
inside the web app deployment, so an old deployment fills new clearances with old code. Clearances filed earlier
keep the old layout.

## Demo mode (presentations)

**Before the demo** (in the *DAP E-Clearance DB*):
1. **Demo** sheet: in **Demo Email**, type each participant's **DAP** email next to the office they will play
   (Part III rows, IV-a Legal, V-EVP). Use *Participant / Notes* for their name. Rows left blank go to the real
   officer email in the Officers sheet. Demo emails must be @dap.edu.ph accounts, because the portal requires
   a DAP sign-in.
2. **Settings → DEMO_MODE** = `TRUE`. (While `TEST_MODE` is on in Config.gs, demo mode is always on and
   clearance@ is not copied.)
3. Run **`checkConfig`**. The log lists where each office will be routed.
4. Supervisor and Head of Office are chosen on the intake form. Pick participants from the employee list.

**During the demo:**
- File the clearance as comben@ (Notice of Separation upload). Participants receive "Action needed" emails and
  act in the portal.
- To jump ahead: **All Clearances** → click the clearance → **Demo: skip to Part III / Part IV / Part V (EVP)**.
  Earlier rows are cleared and marked **(DEMO)** on the form, and the next participant is emailed immediately.
- Typo in a demo email? Fix it in the Demo sheet and run **`refreshDemoAssignments`**. Rows not yet acted on move to
  the new email, and the request is re-sent.

**After the demo:** set **DEMO_MODE** = `FALSE`. New clearances go back to the Officers sheet. Demo clearances
stay in the DB and on the dashboard. Revoke or ignore them as needed.

## Build phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Gmail button spike | Done (superseded by the Officer Portal) |
| 1 | Master DB, template cleanup, branded intake web app, live form copy and sharing | Done |
| 2 | Officer Portal and All-Clearances dashboard, routing II → III → IV → V, notations, employee updates, accountability and hold threads, OB extension, admin reopen | Done |
| 3 | Daily checks: reminders, deemed clearance (Parts II–III), 30-day reminder | Done (`release-02`) |
| 4 | Final PDF with QR, verification page, revoke | Done (`release-04`) |
| 5 | Signature ledger: per-signature QR and verification page, RSA signing key, hash chain, nightly fingerprint email; system statement and QR caption | **Ready to test** (`release-14`) |

## Setup (fresh Apps Script project)

All code files sit at the repository root, so each becomes one Apps Script file with the same name.
**Apps Script does not allow two files with the same name** (e.g. `Portal.gs` and `Portal.html`). If it
happens, the GitHub Assistant pull fails with `[github assistant] undefined`. That is why the portal's server
code is `PortalApi.gs`.

Signed in as **comben@dap.edu.ph**:

1. Turn on the **Google Apps Script API** at <https://script.google.com/home/usersettings> (the GitHub Assistant needs it).
2. Create a new project at <https://script.google.com> → New project, and name it e.g. *DAP E-Clearance System*.
3. In the GitHub Assistant bar, pick repository **TheSortingHash/HRMDDE-ClearanceForm**, branch
   the newest **release-NN** branch, then **Pull** (the GitHub Assistant fails when re-pulling a branch it has
   already pulled, so each update is published as a new release branch). You should get these `.gs` files:
   `Access, Clearance, Config, Crypto, Db, Demo, Directory, EmailTemplate, Finalize, Ledger, Notify, PortalApi, QrCode,
   Scheduler, Setup, Template, TestTools, Verify, WebApp, Workflow, WorkingDays`, plus `Intake` and `Portal` (.html) and `appsscript.json`. If the editor still shows the default `Code.gs`, delete it.
4. Project Settings: tick **Show "appsscript.json"**, and check the time zone is *(GMT+08:00) Manila*.
   Under **Services** you should see **Drive API** and **Gmail API**, which are turned on by `appsscript.json`.
5. comben@ must be able to open the original CS Form No. 7 sheet (`18c6WDzKDde3Ja8WZ0KfpvgcF1skEQ_eaEcWg1dc6SBs`).
6. Open `Setup.gs`, select **`setupSystem`**, click Run, and approve the permissions. The log prints the folder, DB and template links.
   - A new project has no saved settings (Script Properties), so this creates a **new DB and template**, starting
     reference numbers at ECL-YYYY-0001. It reuses the existing *DAP E-Clearance System* folder.
     Move any old *DAP E-Clearance DB* and old template copies to the trash to avoid confusion.
   - To keep an old DB instead: before running setup, add Script Properties `DB_ID` (old DB ID),
     `TEMPLATE_ID` (old template ID) and `SEQ_2026` (last reference number used, e.g. `3`).
7. Load the employee directory: either fill **Settings → EMPLOYEE_SOURCE_ID** and run `importEmployees`,
   or import `Employees_import.csv` into the **Employees** sheet (File → Import → Upload → *Replace current sheet*).
8. **Deploy → New deployment → Web app**: Execute as *Me*, Who has access *Anyone within Development Academy
   of the Philippines*. Paste the `/exec` URL into **Settings → WEBAPP_URL**. Then set **INTAKE_USERS**,
   **RSP_USERS** and **HRMDD_ADMINS** (see Access).
9. **Public verification deployment:** Deploy → New deployment → Web app, description *Verify*,
   Execute as *Me*, Who has access **Anyone**. Paste its `/exec` URL into **Settings → VERIFY_URL**.
   (If DAP's admin settings don't offer *Anyone*, leave VERIFY_URL blank and the QR links straight to the PDF.)
   Visitors to this URL who aren't signed in with a DAP account can only see the verification page.
10. Fill in **Holidays** for correct due dates.
11. Check **Triggers** (clock icon) shows `runDailyChecks` (daily at 7–8 AM) and `sendLedgerFingerprint` (daily at 11 PM–midnight).
    The setup log also prints the **signing key ID**: record it in the system's documentation.

Updating an existing project: pull the new release branch, then run `setupSystem` once. It adds any new
DB columns and settings and re-installs the trigger, without touching your data.

### Troubleshooting: signatories see "You need access" (Request access: Viewer / Editor)

Signatories never need access to the script, the DB or the folders. The web app runs as comben@. That page
means the link points to the **/dev test URL**, which only project editors can open, or to a deployment whose access
isn't *Anyone within DAP*.
1. Deploy → Manage deployments → the web app → copy the **Web app URL ending in `/exec`**. Check that *Execute as* is
   **Me** and *Who has access* is **Anyone within Development Academy of the Philippines**.
2. Paste it into **Settings → WEBAPP_URL** (never the `/dev` URL from *Test deployments*).
3. Run **`checkConfig`** (it should print *Configuration OK*), then **`resendActionEmails`** to re-send the
   "Action needed" emails with the corrected link. Due dates are not changed.

Pages: `/exec` (intake for RSP users, portal for everyone else), `/exec?page=officer`, `/exec?page=admin`.

If a pull ever fails again, the quickest check is for duplicate names: no two files may share a name
regardless of extension. Manual fallback: create each file in the editor with the name above and paste its
contents, then `appsscript.json` last.

### Phase 2 test checklist

Use the Phase 1 test clearance, or file a new one. Test officers are Dean and Mariel only:
anchetam@ (III-1a, 2a, 3a, 3b, EVP) and anchetad@ (III-1b, 1c, 2b, 3c, 4a, Legal). Use one of them as
Supervisor and the other as Head of Office.

- [ ] Intake autofill: typing "ANCHETA" suggests both names. Picking one fills the HRIS No., and picking a Supervisor or Head fills their DAP email.
- [ ] Filing starts the **Clearance updates** thread (employee, cc Supervisor) and emails the **Supervisor only** (Action needed, with a portal link). The Head gets nothing yet.
- [ ] Every signature adds a reply to that **same** thread, in both the employee's and the Supervisor's inbox.
- [ ] Officer "Action needed" emails do **not** copy the Supervisor.
- [ ] The portal link opens straight to that clearance, with your DAP account detected and no file access requested.
- [ ] Not Cleared with fewer than 25 characters is blocked. With details, the employee gets the thread, Reply-To is the officer, and A21 shows ☑ not cleared.
- [ ] The Supervisor clears: the name cell on the form shows the notation, the employee gets an update, and the Head is emailed next.
- [ ] Head: "On OB / Leave" extends the due date to 7 working days and can only be used once.
- [ ] The Head clears: Part II turns green, Part III turns gold, and all 9 offices are emailed at once (anchetad@ gets **one** email listing 3 rows).
- [ ] Part III ticks ✔ in the Cleared or Not Cleared column with a notation in the signature column. Clicking again on a cleared row is refused.
- [ ] Legal: Ongoing Investigation ticks ☑ on that line. No Pending Case then unticks it and ticks Cleared.
- [ ] EVP: Hold emails the employee and HRMDD. Certify writes the notation above the EVP name. The employee gets "All signatures complete".
- [ ] All Clearances (as comben@): alphabetical order, search, progress bar, folder links. Reopen a row and confirm the officer and employee are emailed and that Part V waits.
- [ ] Someone who isn't assigned sees nothing in Pending, and a direct action attempt is refused.

Template changes: if you change the cleanup code, run `rebuildTemplate`. Layout tweaks made by hand in
the template are kept by later copies. Just don't delete its named ranges (Data → Named ranges).
