# The Notes, Finally

*You wrote it down. We’ll find it.*

A notebook app: notebooks → sections → pages (with subpages), and freeform pages where you
click anywhere to type, move and resize boxes, and paste or drop images. Local-first: everything is stored
on the device (IndexedDB) and works offline. It installs as an app (PWA) on Windows and on phones.

![A page with text, to-dos with due dates, a diagram and a hand-drawn map](docs/screenshots/page.png)

| | |
| --- | --- |
| ![Equations beside an ink sketch, in the dark theme](docs/screenshots/ink-dark.png)<br>Equations and ink, in the dark theme | ![Search results from several notebooks](docs/screenshots/search.png)<br>Search across every notebook |
| ![The Tagged notes panel, listing tags and to-dos](docs/screenshots/tagged.png)<br>Tags and to-dos, collected in one list | ![A graph of pages joined by their links](docs/screenshots/graph.png)<br>A graph of how pages link to each other |

## Use it in the browser

**https://simply-random.github.io/the-notes-finally/** runs without installing anything, and installs as an app.
Notes stay in that browser, on that device: nothing is sent anywhere, and there is no sync, no page history and no
reminder while the app is closed. Export a backup now and then (clearing the site's data deletes the notes). To have
your notes on several devices, run your own server, as below. **Export** and **Import** move notes between the two.

## Run

You need [Node.js](https://nodejs.org) 24 or newer.

```
npm install
npm start          # http://localhost:8443
```

That's all: there is no account to make and no database to set up. On Windows you can double-click
`start-server.cmd` instead. To install it as an app, open it in Edge or Chrome and use **Install app** in the
address bar.

**There is no sign-in.** Everyone who can open the app sees and can change the same notes, so by default the
server only answers the computer it runs on. To use it from your phone or other computers, see
[server/README.md](server/README.md), and only do that on a network where you trust everyone.

To work on the code:

```
npm start          # keep it running: sync goes through it
npm run dev        # http://localhost:5173, reloads as you edit
npm run build      # production build in dist/ (includes the offline service worker)
npm run build:pages  # the version without a server, in dist-pages/ (GitHub publishes it on every push to main)
```

## Using it

- Click empty space on a page to start a text box. An empty box disappears when you leave it.
- Drag a box by the bar on its top edge, and resize it by dragging its right edge. The × on the bar deletes it.
- **Ctrl+Z** outside a text box undoes box moves, adds, deletes and ink strokes. Inside a box it undoes typing.
- Paste (Ctrl+V) or drop images: they go under the box you are editing, or where you last clicked.
- Paste or drop any other file (up to 10 MB) to attach it: it shows as a card with **Open** and **Save**.
  Attached files are stored in the page, so they sync and work offline like the rest of it.

Right-click menus (long-press on a touch screen, except on text, where a long press selects it):

- **On text** in a box: a row of formatting buttons (bold, italic, underline, highlight, bullets, numbering,
  to-do, clear formatting), then Cut, Copy, Paste, **Paste as plain text**, **Tag ▸**, Link…, Copy link to
  page, Select all in the box, and **Box ▸** (cut, copy, order or delete the whole box).
- **On a picture**: Cut, Copy picture, **Save picture as…**, **Copy text from picture** (the text read from
  it), **Alt text…** (a description for screen readers), **Set picture as background** (it goes under
  everything, and clicks on it write on it, like a printout; **Unset background** undoes it), **Bring to
  front**, **Send to back** and Delete. **On a file**: Open and Save a copy… as well.
- **On the page**: Paste (at that spot), Text box here, Picture…, File…, PDF printout…, **Select everything on
  the page**, Copy link to page, Print and Page history.
- **On what the lasso selected**: Cut, Copy, Handwriting to text and Delete.
- Boxes, pictures and ink that are cut or copied paste as they were, on the same page or another one; their
  text also goes to the system clipboard for other apps. **Ctrl+C** / **Ctrl+X** work on a lasso selection
  and on a picture or file that has focus, and **Ctrl+V** on the page (outside a box) pastes them; text
  pasted on the page itself becomes a new box.
- **Shift+right-click** shows the browser's own menu instead (for spelling suggestions, say).

Quick notes and finding pages:

- **＋ Note** (top right) or **Ctrl+Alt+N** opens a new page in the quick notes section (marked ✎ in the
  notebook list; any section's ⋯ menu → **Use for quick notes** changes it).
- On the installed app's icon, long-press (phone) or right-click (Windows) → **New quick note**. On Android,
  the installed app appears in other apps' **Share** menu: shared text and links become a quick note.
- **Ctrl+O** (or a click in the search box) lists pinned and recent pages; type to search titles and text,
  use the arrow keys and Enter, or pick **＋ New page** to create one with that title. Search also finds
  words in pictures and printouts, and handwriting (read on the device, a few seconds after a change).
- Filters can be mixed with words: `tag:todo` (or important, question, idea, remember, critical),
  `due:today` / `due:overdue` / `due:week`, `in:"Section or notebook"`, `updated:7d`, `created:30d`,
  `is:pinned`, `is:subpage`, `has:link` / `has:todo` / `has:due`, `-word` to leave a word out and
  `"exact words"`. **☆ Save search** keeps the search under **Saved searches** in the notebook list, where a
  click runs it again (⋯ to rename, change or delete it).
- **Pin to top** in the ⋯ menu of a page, section or notebook keeps it under **Pinned** at the top of the
  notebook list.
- **Today** (top right) or **Ctrl+Alt+D** opens today's daily note, making it if needed, in the section
  marked for daily notes (⋯ → **Use for daily notes**; quick notes otherwise). The ▾ next to it picks the
  template new daily notes start from.
- **Quick capture from Windows**: the settings (the sync dot, top right) › **Quick notes from anywhere in Windows** copies a command; run it
  once in PowerShell. It adds a Start-menu shortcut, opened with **Ctrl+Alt+Q** from anywhere, to a small
  window: type a note (the first line is its title) and press **Ctrl+Enter** to save it to quick notes.

Typing in a box:

- **/** at the start of a line or after a space opens a menu of blocks and commands (headings, lists,
  to-dos, due date, table, equation, picture, file, link, date, tags…). Type to filter, Enter to pick.
- **[[** followed by part of a page's title links to that page.
- Markdown as you type: `# ` `## ` `### ` headings, `- ` bullets, `1. ` numbers, `[] ` to-do, `> ` quote,
  ```` ``` ```` code block, `---` line, `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==highlight==`.
- Equations (LaTeX, drawn with KaTeX): type `$$x^2$$` for one in the line, `$$$x^2$$$` for one on its own
  line, or use Insert › **∑ Equation**. Click an equation to edit it.
- **Toggles** (/toggle or Insert › Toggle): a line with a ▸ that shows or hides what is under it.
  **Headings** fold too: the ▸ to the left of a heading hides everything under it, up to the next heading of
  the same or a higher level.
- **Diagrams** (/diagram or Insert › Diagram): flowcharts, sequence diagrams, timelines, Gantt charts and
  more, written in Mermaid, with examples and a live preview. Click a diagram to change it.

The toolbar has three tabs:

- **Home**: bold, italic, underline, strikethrough, highlighter and font colour, headings, lists, to-do
  lists, quote, code, tags, due date and links. The ▾ next to the bullet and numbered list buttons picks the
  marker: dot, circle, square, dash, arrow, diamond, star or tick; or 1. 1) 01. a. A. i. I. Each level of a
  nested list keeps its own style. The "/" menu also has Dash, Arrow, Tick, Lettered and Roman numeral lists.
- **Insert**: tables (when the cursor is in a table, buttons appear to add or remove rows and columns),
  pictures and files, links, equations, date and time, a horizontal line, toggles, diagrams and **PDF**:
  a PDF is attached and its pages (up to 60) are laid on the page as printouts to write and draw on. Dropping
  a PDF on a page asks whether to make a printout or just attach it.
- **Draw**: pen, highlighter and eraser, with colours (▾ for more, and any colour) and thicknesses. The pen
  has six styles: fountain pen (thicker when you press harder), ballpoint (even), brush (tapered ends),
  pencil (grainy), dashed and dotted. Ink is drawn over the boxes; highlighter strokes go under the text.
  **Lasso**: draw around ink, text boxes, pictures and files (or tap one) to select them, then drag to move
  them together, or press **Delete** (or the Delete button) to remove them. A box is picked when its middle
  is inside the loop. Ctrl+Z undoes a move or delete. **To text** turns the selected handwriting into a text
  box (and removes the ink, or keeps it). **Esc** lets go of the selection, then goes back to typing, as does
  the Home tab.
  **Shapes**: draw a line, triangle, rectangle or ellipse and hold the pen still at the end for a moment; it
  snaps to a clean shape.

Tags and to-dos:

- **Ctrl+1** makes a to-do list. **Ctrl+2** Important, **Ctrl+3** Question, **Ctrl+4** Idea,
  **Ctrl+5** Remember for later, **Ctrl+6** Critical, **Ctrl+0** removes the tag. In a normal browser tab
  Ctrl+1…6 may switch browser tabs instead; they work in the installed app, and the 🏷 button always works.
- **Tagged** (top right) lists every tagged line and open to-do from all notebooks, with a filter by tag.
- **Due dates**: put the cursor in a to-do and use **📅** (Home tab) or type **/due**. The date shows after
  the to-do, orange when due today and red when overdue. **Tagged › 📅 Due** lists them as Overdue, Today,
  Next 7 days and Later, and the red number on **Tagged** counts the ones due today or overdue.
- **Reminders**: tick **Remind me on this device** at the top of **Tagged › 📅 Due** and pick a time. Once a
  day, from that time on, a notification lists the to-dos due that day or overdue;
  clicking it opens the Due list. It is per device. Where the browser supports push (Edge, Chrome, Firefox,
  Android, and iPhone/iPad with the app installed on the home screen), the server sends it, so it arrives
  even when the app is closed; **Send a test** checks that. Elsewhere the app has to be open or running in
  the background. The installed app's icon also shows the number of to-dos due (where supported).

Links:

- **Ctrl+K** links the selected text (or new text) to a web address, or to another page: start typing the
  page's title and pick it. Clicking a page link opens that page.
- **Linked from**, under a page's title, lists the pages that link to it.
- **Graph** (bottom of the notebook list) shows pages as dots and links as lines; drag to move around, scroll
  to zoom, click a dot to open the page.
- **Copy link to page** in a page's ⋯ menu copies a link you can paste into a note or open in the browser.

Other shortcuts: **Alt+Shift+D** inserts the date, **Alt+Shift+T** the time, **Alt+Shift+F** both.

Notebooks, sections and pages:

- Double-click to rename, or use the ⋯ menu / right-click to reorder, make subpages, **Move** a page to
  another section (its subpages go with it) or a section to another notebook, and delete.
  **Tab** / **Shift+Tab** on a page in the list indents or outdents it. **New subpage** in a page's ⋯ menu
  adds one under it; the ▸ next to a page with subpages folds them away.
- **Outline**, under a page's title, lists the page's headings at the side; click one to go to it.
- **Open elsewhere**: when a page is open on another device too, its initials show at the top right, the box
  being typed in is outlined in its colour, and its text cursor shows.
- **Locked sections**: **Password protect…** in a section's ⋯ menu encrypts its pages (AES-GCM; the
  key is made from the password on the device and never sent). A locked section asks for the password to open
  its pages, and locks again after 10 minutes without use, or with **Lock now**. Things to know: there is no
  way to get the pages back without the password; page titles stay readable; locked pages are left out of
  search, Tagged, history and printing; their earlier versions are deleted from the history when the section
  is protected (the server's own daily backups of the last 14 days still have them until they age out).
  **Change password…** and **Remove password…** are in the same menu.
- To change a notebook's or section's colour, click its colour mark, or use **Colour…** in its ⋯ menu. Pick
  one of 16 colours, or **Other colour…** for any colour.
- **Templates**: the ▾ next to **+ Page** starts a page from a template: Meeting notes, Daily log, To-do
  list, Project plan or Cornell notes (three boxes: questions, notes, summary). **Save as template…** in a
  page's ⋯ menu adds a copy of that page to the list (marked ★, up to 3 MB); **Delete a saved template…**
  at the bottom of the list removes one. Saved templates sync like the notebooks.
- **History**: the **History** button under a page's title (or **Page history…** in its ⋯ menu) shows
  earlier versions of the page. Pick one to see it, and **Restore this version** to bring it back; the page as
  it was is kept in the history too. A version is kept whenever the page has been left alone for 5 minutes
  after a change (and every 30 minutes during long edits). All versions from the last 2 days are kept,
  then one an hour for 2 weeks, then one a day, for 90 days. The history is on the server, so it needs a
  connection to it.
- **Print or save as PDF**: the **Print** button under a page's title (or **Ctrl+P**, or **Print or save as
  PDF…** in a page's or section's ⋯ menu) shows the page, or every page of the section, as it will print:
  each page on its own sheet with its title and date, text, pictures and ink, scaled to fit. **Print…** opens
  the printer dialog; choose **Save as PDF** there for a PDF.
- Deleted items go to the **Bin** (bottom of the notebook list) for 30 days, where they can be restored.
- **Export** downloads a backup of everything. **Import** merges a backup in (safe to repeat).

## How it is built

- React + TypeScript + Vite; TipTap (ProseMirror) for text; Yjs for every document.
- `src/store/docs.ts`: storage model. One *library* Y.Doc holds the tree (with each page's search text and
  tagged lines, so search and the Tagged view work without opening pages). Each page is its own Y.Doc with
  `blocks` (positioned boxes), `strokes` (ink) and one XmlFragment per text box. Both persist to IndexedDB.
- `src/editor/extensions.ts`: the TipTap setup (note tags in `tags.ts`, the "/" and "[[" pickers in
  `suggest.ts` and `slash.ts`, due dates in `due.ts`).
- Page history: `server/storage.mjs` (`openHistory`) keeps versions in the server's database; `src/store/history.ts` lists, previews and restores them (a restore copies the old content into
  the page as a normal edit). Templates: `src/store/templates.ts`. Reminders: `src/store/reminders.ts` and,
  for push, `server/push.mjs`. Printing: `src/components/PrintView.tsx`.
- Right-click menus: `src/components/ContentMenu.tsx` (on the shared `Menu`, with submenus). Copying and
  pasting boxes and ink: `src/store/clip.ts`.
- Search filters and saved searches: `src/store/searches.ts`. Reading pictures and handwriting:
  `src/store/ocr.ts` (Tesseract.js, all on the device; its files are served from `/ocr/` and cached on first
  use, about 7 MB; handwriting uses the browser's handwriting recognition where there is one). The text read
  is kept in the page doc's `ocr` map and added to the page's search text.
- PDF printouts: `src/store/pdf.ts` (pdf.js). Shapes: `src/store/shapes.ts`. Diagrams: `src/editor/diagram.ts`
  (Mermaid, loaded when first needed). Folding headings: `src/editor/fold.ts`. Daily notes: `src/store/daily.ts`.
- Presence: the sync connection's awareness (`src/store/presence.ts`); nothing is stored.
- Locked sections: `src/store/lock.ts`. A locked page's doc holds only `sealed` (an encrypted Yjs update);
  while open it is decrypted into a doc in memory and saved back encrypted. Removing the old versions uses
  `POST /api/history/<page>/purge` on the server.
- Attached files are data URLs in the page doc's `files` map, keyed by box id, apart from `blocks` so that
  moving a file box doesn't rewrite the file.
- Because everything is Yjs, adding sync across devices means attaching a provider to the same docs.
  The data model stays as it is.

## Sync server

`server/` holds the sync server (Hocuspocus, storing to one SQLite file). It serves the app and `/sync` on one
port. Notes are also kept in the browser, so the app opens and works while the server is off, and catches up
later. In the app, the dot in the toolbar shows the sync state and opens the settings. Using it from other
devices, backups and running it at start-up: [server/README.md](server/README.md).

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE), SPDX identifier `LicenseRef-MITNC-1.1`. You may use, change, share
and sell this software, except if you are an "Excluded Party" as the license defines it (certain AI companies).
"NC" means "No Capture", not "NonCommercial". It is a source-available license, not an OSI-approved open source one.

It covers this project's own code, not the third-party software below.

## Third-party software

The built app in `dist/` includes open-source libraries, fonts (KaTeX) and text-recognition data (Tesseract)
under their own licenses, listed in [public/third-party-notices.txt](public/third-party-notices.txt).
`npm run build` regenerates that file and copies it into `dist/`.

Product names mentioned here belong to their owners. This project is not affiliated with any of them.
