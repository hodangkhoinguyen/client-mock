# Notes

## What works
- **One client at a time.** The assistant receives only the picked client's files and notes. Every route checks the client name and rejects paths outside its folder.
- **Finder-style browser.** Drag in files or whole folders, move, rename, download, and delete.
- **In-app viewing.** PDF (with form fields), Word, Excel (grid and formula bar), images and text.
- **Cited answers.** Each answer cites the exact part it used. Clicking a citation opens the file with that passage highlighted.
- **General knowledge is labelled.** Country-dependent answers say which country is assumed and why (e.g. "Assuming South Africa, since the documents are South African").
- **Real editing.**
  - Excel recalculates in the app and downloads as a real .xlsx with formulas.
  - Word edits keep headings and bullets.
  - PDF forms can be filled by you, or the assistant fills a copy.
- **The assistant proposes, you Accept.** Previews show every recalculated total, the source of every form value, and why each field was left empty.
- **Kept after restarts:** uploads, edits, chat, proposals and facts you tell it.
- **Version history.** Each edit is logged with before and after values and who made it. Full copies are kept only now and then. You can restore any version from the History panel.
- **Question limits** protect the AI bill: 30 per visitor per hour, 300 per day in total (survives restarts), 3 at once. All configurable.


## What doesn't, or isn't verified
- **Word:** paragraph-level edits only. A replaced paragraph loses mixed formatting inside it. Tables can't be edited.
- **Excel:** no row or column inserts.
- **PDF:** form fields only.
- **The app itself:** answers aren't streamed. Stop cancels the request, but the reply appears all at once. There are no user accounts; `APP_PASSWORD` gives shared sign-in only.
- **Where the app differs from the mock-up on purpose,** because of the meeting note:
  - Notes 13–16 (comments, mentions, Review, Email) aren't built.
  - Note 11's "edit in Google Docs" became editing in the app.
  - Note 6's "images and PDFs" became any file type ("upload anything").

## How I checked it
- **Files:** ran every seed file through the readers and writers, and checked the outputs with separate libraries (openpyxl, pdf-lib).
- **Recalculation chains:** confirmed they work, e.g. changing days outstanding updates the over-90-days SUMIF. `#REF!` is kept.
- **API:** checked path traversal, unknown clients, double-accept, uploads, the password gate, and restarts.
- **Version history:** made 23 mixed edits plus a restore, then rebuilt all 26 versions. All matched exactly. Storage was a 6 KB log plus 3 snapshots.
- **Live questions on Sonnet 5.5:**
  - Payment terms gave both the signed and unsigned terms, and said which applies is unclear.
  - Gross margin was 34.99%, from the Excel file.
  - VAT was labelled as general knowledge, with the assumed country.
  - The delivery-note scan was read.
  - "All clients" was refused.
  - The Seabreeze form left B-BBEE unticked because the certificate expired.
  - "VAT column" came back as live formulas.
  - The injected note was flagged.
  - Corviq's answers stayed within Corviq's folder.
- **Problems found in live testing and fixed:**
  - an empty reply, now retried;
  - a "ready to accept" claim with no proposal, now detected;
  - an off-by-one row citation in test mode, now checked against the cited text;
  - the injection warning repeating in every answer.

## Decisions, riskiest first
1. **Grounding relies on Claude and the prompt.** That covers conflicts, unknown facts, tick boxes and injection. It was checked on the cases above, not exhaustively.
2. **The whole folder goes into every request.** There's no retrieval step. That's fine at this size (about 10K tokens, cached), but large folders would need retrieval.
3. **You can edit a file by hand while one of the assistant's changes is waiting for Accept.** Example: the address is A, the assistant proposes B, you type C, then you click Accept.
   - **Word:** Accept is refused and the proposal is marked out of date. Your C stays. (Its edits point at paragraph numbers, which your change may have shifted.)
   - **Excel:** Accept writes B over your C without warning. C survives only in version history. This is a known gap. The fix is to refuse when a cell the proposal touches no longer holds A.
   - **PDF:** your form keeps C. Accept writes a separate "(filled)" copy with B.
4. **Storage is files on one disk:** a working copy of `data/clients/` plus logs. It's simple and survives restarts.
5. **Facts are saved without Accept.** The user stated them, and they can be deleted under Client notes.

## Next, with another day
- Run the live API checks and compare Sonnet with Opus on the hard cases.
- Stream answers.
- Add row and column inserts and table editing.
- Make the PDF text selectable.
- Add per-user login.
