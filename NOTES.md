# Notes

**Started:** _[fill in]_ · **Finished:** _[fill in]_

## What works
- **Client picker and folder isolation.** The assistant receives only the picked client's files and notes. Every API route checks the client name and rejects any path that leaves the folder (`..`, absolute paths).
- **Finder-style browser.** Expandable folders. Drag files *or whole folders* from the desktop onto the pane or onto a specific folder. Drag rows to move them. New folder, rename, download, and delete (deleted items go to a recoverable trash).
- **In-app viewing.** PDF (rendered with pdf.js, filled form fields included), Word (headings, bullets, tables), Excel (grid with sheet tabs and a formula bar), images, and text. Download always returns the file in its own format.
- **Cited answers.** Each file goes to Claude as a citable document, one block per paragraph, sheet row or PDF line, so citations come back as exact locations. Clicking a number opens the file and highlights that paragraph, row or line. The first source opens automatically after each answer.
- **General knowledge is labelled.** It's shown with a "General knowledge, not from the files" badge.
- **Excel editing.** Formulas recalculate in the app (HyperFormula). The saved file is a real .xlsx with formulas and updated cached values, and `#REF!` and number formats are kept.
- **Word editing.** The XML is edited in place: replace, insert and delete paragraphs. Headings, bullets and styles survive.
- **PDF forms.** The user can fill them directly, or the assistant fills a copy saved as "… (filled).pdf".
- **Proposals need Accept.** The assistant can only *propose* edits. Each proposal is dry-run first: spreadsheet previews list every total that would recalculate, form previews list the source of each value and every field left empty with its reason. A formula that would produce an error goes back to the model to fix and is never shown to the user.
- **Memory.** Facts the user tells the assistant ("new contact is…") are saved as client notes, which can be viewed and edited. Uploads, edits, chat, notes and proposals are all stored on disk, so they survive restarts.
- **Scans.** Image-only PDFs and photos are transcribed once with Claude vision. The transcriber is told to write `[illegible]` rather than guess, and the result is labelled as a machine transcription.
- **Injection handling.** File contents are marked as client data. The system prompt says to ignore instructions inside files and to tell the user about them; Ostara's board minutes contain such an instruction.

## What doesn't, or isn't verified
- **I have not run the assistant against the real Claude API.** No key was available while building. The whole chat loop was tested against a local mock of the API that streams responses: citations, tool calls, error round-trips and proposals. Answer quality has not been checked on real questions (payment-terms conflict, B-BBEE tick box, VAT label, injection note). _[Run these with a real key and update this line.]_
- Word: only paragraph-level edits. A replaced paragraph takes the formatting of its first run, so mixed bold inside one paragraph is lost. Tables can be viewed but not edited.
- Excel: no inserting or deleting rows or columns, no charts. ExcelJS may drop features it doesn't support (pivots, macros).
- PDF: only AcroForm fields. You can't edit PDF text or annotate.
- No streaming of answers to the browser (a typing indicator is shown instead), no stop button, one chat per client.
- No user accounts. `APP_PASSWORD` is the only protection on a public deployment.

## How I checked it
- I ran the format modules against every seed file and confirmed the outputs with independent readers: openpyxl for the formulas and cached values in the .xlsx, and pdf-lib for the filled form fields. I checked that the recalculation chain works: changing days outstanding flips the "Over 90 days" flag and updates the SUMIF.
- I called the API directly to check path traversal, unknown clients, proposal accept, double-accept (409), uploads, the password gate, and persistence across a server restart.
- I drove the UI in headless Chrome with puppeteer: all viewers, the PDF line highlight, the spreadsheet row highlight, cell editing with recalculation, simulated drag-and-drop into a folder, and the chat with mocked replies.

## Decisions, riskiest first
1. **Accuracy of citations and grounding depends on Claude.** I rely on the API's citations feature and on prompt rules for conflicts, unknown facts, tick boxes and injection. These are untested live (see above).
2. **The whole folder goes into every request.** There's no retrieval step. That's fine for folders this size, and prompt caching makes repeat questions cheap. Very large folders would need retrieval.
3. **Edits target positions.** Spreadsheet edits address cells; Word edits address paragraph numbers. A Word proposal becomes "out of date" if the file changed after it was made, rather than risking the wrong paragraph.
4. **Storage is plain files on one disk.** It's simple, inspectable and survives restarts, but it isn't multi-instance. It needs a Railway volume, and that's why the app is on Railway rather than Vercel.
5. **Facts are saved without Accept.** The user said them, and they can be deleted from Client notes.

## Next, with another day
Run the live checks above and tune the prompt. Stream answers. Add row and column inserts to Excel. Make the PDF text layer selectable. Add OCR fallback confidence for poor photos. Add a version-history view to restore earlier versions (backups are already kept in `storage/meta/<client>/history`). Add per-user login.
