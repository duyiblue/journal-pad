# Journal Pad (日本)

English · [简体中文](docs/zh-CN/README.md)

<img src="build/icon.png" width="112" alt="App icon: a notebook drawn in black outline on white, with a red dot in the middle of the cover">

A writing and journaling editor that runs only on your own computer, encrypts everything, and is organized around **entries**. Think of it as a simplified Word, except that one file doesn’t hold one long document: it holds thousands of independent entries that you can organize by date and by topic.

The Chinese name 日本 is taken from 日记本 (“diary”), the English name is Journal Pad, and the file extension is `.jp`, so the Chinese name, the English name and the extension all happen to line up.

![Main window: categories, tags, stars and entry dates on the left, the entry list in the middle, the editor on the right](docs/images/main.png)

- **Write like in Word**: fonts, font sizes, text color and highlight, bold, italic, underline, strikethrough, bulleted and numbered lists, alignment, horizontal lines, a format painter; undo / redo covers every change, formatting included, and each entry keeps its own complete undo history.
- **Pasting that fits in**: pasted text takes on the look of the place it lands in; one click brings back its original formatting.
- **Images and tables**: paste a screenshot, drop in a photo (iPhone HEIC photos included) or insert a table; align it left, center or right, drag a corner to resize it, and give it a caption that stays with it.
- **Chats**: write a conversation down as speech bubbles, instead of pasting one chat screenshot after another. It can be any length, messages can carry their date and time, and it can be edited, searched and counted. Already have a screenshot? On a Mac, the app reads the messages out of it, on your computer and without a network connection.
- **Fonts that come with the app**: Songti, Heiti, Kaiti and Fangsong (four open-source Chinese fonts) and a monospaced font are built in, so an entry looks the same on every computer. Fonts installed on the computer can be used too.
- **Organized by entries**: each entry has a title, **exactly one category** and any number of **tags**. You create the categories and tags yourself. It can also have one to three **stars**.
- **Three kinds of time**: when an entry was created, every time it was modified (recorded automatically), and an **entry date** you can change yourself, meaning “which day this entry is about”. When catching up on a diary for past days, just set the entry date to that day. The list is sorted by entry date by default.
- **Links**: right-click to insert one, showing its address or words of your own; hold ⌘ and click it to open it in your browser. An address you type or paste stays plain text unless you make it a link.
- **Citations**: cite another entry, or one passage in it, from the entry you’re writing. A citation shows the cited entry’s date or title, in parentheses or in the running text; click it to jump to the source, and jump back again. It works the other way round too: see which entries cite an entry, how many there are for each year, and which entries are cited most.
- **Notes**: when you reread an old entry, write down what you think of it now, about a passage, a single word or the whole entry. Every note is dated, the same passage can be annotated again years later, and the original text is never touched.
- **Search**: exact matching across the titles, text and notes of all entries; find and replace within an entry; filter by category, tag, stars and entry date, with filters that combine.
- **Word count**: how many Chinese characters, punctuation marks, English words and numbers an entry has, and how many paragraphs and sentences; how much was written in each month, on each day, in each category and tag across the whole file.
- **Export**: save one entry, a filtered list or everything as a PDF, encrypted with the file’s own password if you like, or as plain text.
- **Manual saving**: like Word, nothing is written to the file until you press ⌘S / Ctrl+S. Close without saving and the file stays as it was when last saved; you are asked before closing.
- **No lost work**: after a crash, a power cut or a force-quit, reopening the file offers to recover what you hadn’t saved. Every save keeps the previous version, which you can view and restore at any time. Saving is atomic and won’t corrupt the file.
- **Each file encrypted separately**: you set a password when creating a file and can change it later (the old password is required). Without the password, nothing can be learned from the file except its approximate size.
- **Completely offline**: no network access, no updates, no uploads, no analytics.
- **Chinese / English interface**: chosen once per computer on first launch and remembered; switch at any time from View › Language. Both languages are built in, with nothing extra to download.

---

## Quick start

Requires Node.js 22.12 or later. Install the dependencies first:

```bash
npm install
```

(If the project folder contains its own Node.js toolchain in `.toolchain/`, which isn’t part of the repository, run `source scripts/env.sh` first so the current terminal uses it.)

Then:

```bash
npm run dev        # run in development mode (code changes apply immediately)
npm run build      # compile to out/
npm start          # run the compiled build
npm run dist       # package as dist/mac-arm64/日本.app
```

Drag the packaged `日本.app` (the app bundle carries the Chinese name) into Applications; after that, double-clicking a `.jp` file opens it directly.

### Tests

```bash
npm run typecheck      # type checking
npm test               # unit tests (storage, encryption, model, search…)
npm run test:renderer  # interface-logic tests: timing of switching, syncing and saving, including randomized interleavings (about 2 minutes)
npm run test:e2e       # end-to-end tests driving the real app (about 4 minutes; windows pop up and take keyboard focus, so don’t type meanwhile)
npm run test:dist      # smoke test of the packaged app (run npm run dist first)
```

---

## Using Journal Pad

### Interface language

The first time you open the app on a computer, choose the interface language: Chinese or English. The choice is remembered. It is stored in this computer’s application data folder and has nothing to do with your files: the same `.jp` file opens just as well on a computer set to the other language. Change it at any time from View › Language or at the bottom of the welcome page; it takes effect immediately, even in the middle of writing. Date and time input fields are system controls, so they switch to the new language’s format the next time you open the app. Categories, tags and titles are your own content and are never changed by switching languages.

### Files, entries, categories, tags and stars

- A `.jp` file is one “notebook”. When creating a file you choose where it goes and set a password; you enter the password every time you open it.
- A new file has no categories or tags. When you write the first entry, you’ll be asked to create a category first (for example “Diary”).
- Every entry belongs to **exactly one** category; it can have no tags or several. Change them in the bar below the title.
- The look of the title is fixed; it takes no formatting of its own. While the cursor is in it (or in a note you are writing), the whole toolbar is greyed out. Click in the text, or press Enter in the title, to use it again.
- An entry can have one, two or three stars, and a new one has none. Click the first, second or third star below the title; click the same one again to remove them. Like changing the tags, this doesn’t count as modifying the entry.
- Click a category, tag, number of stars, year or month in the sidebar to filter. Hold ⌘ / Ctrl to select several tags, and toggle between “Match all” and “Match any”; or to select several numbers of stars, such as two and three. Filters combine with each other and with search.
- What is highlighted in the sidebar is what you are filtering by; click it again to remove it. With no filters, All Entries is highlighted, and clicking it clears every filter and the search. A month hidden inside a collapsed year highlights its year, and a custom date range highlights the calendar icon next to “Entry Date”.
- Tags, stars and dates only filter entries outside the Trash; opening the Trash clears them.
- Deleted entries go to the Trash first and can be restored; they’re gone for good only after you choose “Delete Permanently” in the Trash (and save).

### Entry date

The field with the calendar icon below the title. It starts out as the creation time; click it to change it to any date and time, or use the one-click “Yesterday / 2 Days Ago / Reset to Creation Time”. It has no time zone: an entry dated December 5 shows December 5 wherever you open it. Changing the entry date doesn’t count as modifying the entry and leaves no modification record.

### Saving, closing and recovery

| What you do | What happens |
| --- | --- |
| Press ⌘S / Ctrl+S | All changes are written to the file; each entry whose content changed keeps its previous version |
| Close the window / close the file / quit with unsaved changes | You’re asked: Save / Don’t Save / Cancel |
| Choose “Don’t Save” | The file stays as it was when last saved; all of this session’s changes are discarded |
| Close the window right after pressing Save, and that save fails (disk full, folder not writable…) | The window doesn’t close and you’re told the file couldn’t be saved; all changes are still in the window, so you can save again or use “Save As” |
| File › Discard Unsaved Changes | Goes straight back to the last saved state without closing the file. If a save is still being written at that moment, it waits for that save to finish first (and if that save fails, nothing is discarded) |
| The app crashes, the power goes out, or it’s force-quit | The next time you open the file, you’re told unsaved changes were found and can recover or discard them. At most the last few seconds of typing are lost |
| Change the content back to exactly how it was at the last save | The “unsaved” marker disappears by itself |
| Create a new entry but write nothing in it | Doesn’t count as a change; when you leave it (open another entry), the blank entry disappears by itself. An entry that has had any text (even if deleted later), a title or stars, or a changed category / tag / date, isn’t blank and stays |

The right end of the status bar always shows whether there are unsaved changes; the ● before the window title means the same.

In rare cases (for example, when a single entry grows beyond the size limit), the latest changes to an entry can’t be synced and so can’t be saved. The status bar then keeps showing a red warning, that entry gets a red dot in the list, and you’re asked before saving and before closing. The content is still in the window, so you can copy it out or split it into several entries.

### Version history

Click the “Modified …” item in the status bar, or use the menu Entry › Version History. It shows when the entry was created, every time it was modified, and the earlier versions whose content is still kept; select one to preview it and choose “Restore This Version”. Restoring is an ordinary change: you can undo it (text and title go back together), and it only reaches the file once you save.

To keep files from growing forever, old versions are thinned out automatically: all of them are kept for 24 hours, one per hour for 30 days, and one per day after that. The record of modification **times** is always complete.

![Version history: every modification on the left, a preview of the selected earlier version on the right](docs/images/history.png)

### Finding

- The search box above the list (⌘⇧F / Ctrl+Shift+F) does an **exact match** across the titles, text and notes of all entries: it finds exactly what you type, without word segmentation or fuzzy matching. Options: “Match case” and “Whole words” (the latter only matters for English words). Opening a result highlights the matches in the text and scrolls to them.
- ⌘F / Ctrl+F: find within the current entry, notes included; click the small arrow on the left to show “Replace / Replace All” (which change only the text, never a note).

![Search: the list marks the matching entries and match counts; opening one highlights the matches in the text](docs/images/search.png)

### Fonts

The font menu has two groups.

**Built-in Fonts** come with the app, so text set in them looks the same on whichever computer the file is opened:

| In the menu | The font used |
| --- | --- |
| Songti | Noto Serif SC (思源宋体) |
| Heiti | Noto Sans SC (思源黑体), a modern sans-serif of the same kind as Microsoft YaHei and PingFang |
| Kaiti | LXGW WenKai (霞鹜文楷) |
| Fangsong | Zhuque Fangsong (朱雀仿宋). It is still a preview release: the 6,763 everyday characters are all there, and a rarer one it lacks is drawn in the computer’s own Fangsong |
| Times New Roman | The Times New Roman installed on the computer; where there is none, Tinos |
| Arial | The Arial installed on the computer; where there is none, Arimo |
| Source Code Pro | Source Code Pro, a monospaced font of the kind used for code |

Times New Roman and Arial are commercial fonts and can’t be shipped with the app. macOS and Windows both come with them; on a computer without them, the built-in stand-ins have exactly the same letter widths, so lines break in the same places. Chinese characters in text set in one of the three Latin fonts are drawn in the built-in Songti or Heiti.

**On This Computer** lists fonts installed on this computer, and “All fonts on this computer” below it lists every one of them. On a computer that doesn’t have such a font, text set in it is shown in another font.

All built-in fonts are open source; see [License](#license).

### Text color and highlight

Select some text and click the **A** in the toolbar: the upper row is the color of the text, the lower row the highlight behind it, and one click applies it. There is one of each typical color: red, orange, yellow, green, blue, purple and gray. The first cell of each row is the default: black text, no highlight. With nothing selected, you choose the color of what you type next. The A on the button always looks like the text at the cursor (or the selected text).

- In dark mode the same color is drawn so that it can be read on a dark page; back in light mode it looks as before.
- The format painter carries color and highlight along, and Clear Formatting removes them.
- Copied into Word or an email, text keeps its colors. When you paste text from elsewhere and choose With Formatting, each color becomes the closest of these.
- A citation always keeps the color of a link. The words of a link can be colored; the line below them stays as it is.

### Pasting

Pasting brings in the words only, just as if you had typed them there: font, size, color and bold follow the cursor, alignment follows the paragraph, and in a list every line becomes an item. If what you copied has formatting of its own, two buttons appear below the cursor:

- **With Formatting** brings back the original look on the spot: fonts, sizes, colors, bold, alignment, lists and tables. **Plain Text** switches back. Each switch is one step of Undo.
- Keep writing, move the cursor or press Esc, and the buttons go away.
- Images, tables, chats, horizontal lines, citations and links copied in this app aren’t formatting: they come along either way.
- A table from a web page or a spreadsheet comes in as lines of text with tabs; With Formatting makes it a table. Pasted into a table, it fills the cells one by one.
- Dragging text to another place keeps its formatting.

### Format painter

The brush in the toolbar copies the look of one piece of text onto another. Put the cursor in the text to copy from (or select it), click the brush, then drag over the text you want to change; the brush is put down again after one use. **Double-click** the brush to keep it in hand and paint several places in a row; press Esc or click the brush again to put it down. While the brush is in hand, the pointer over the text shows a small brush. A format can be carried from one entry to another: pick it up in one, open the other, paint.

- **What is copied.** The text formatting: font, size, text color, highlight, bold, italic, underline, strikethrough. The paragraph’s alignment comes along only when whole paragraphs are involved: with the cursor simply resting in a paragraph, a whole paragraph selected, or words selected in more than one paragraph. Selecting just a few words of a paragraph copies the text formatting alone. The same rule decides where the alignment is applied: painting a few words never changes how their paragraph is aligned.
- **Painted text looks exactly like the source.** Formatting the source doesn’t have is removed, not kept. If the selected source is formatted unevenly, its first character counts.
- **Clicking instead of dragging** paints the word under the pointer (the word a double-click would select); if the alignment was copied, the paragraph takes it too. On an empty line there is nothing to paint, so the line takes the alignment and whatever you type there next takes the text formatting.
- **To paint a whole paragraph**, drag across it or triple-click it. Double-clicking a word paints just that word and leaves the alignment alone.
- **Lists aren’t copied**: bullets and numbering are part of the document’s structure, not of its formatting.
- **From the keyboard**: Format › Copy Formatting and Paste Formatting (⌥⌘C / ⌥⌘V, or Ctrl+Alt+C / Ctrl+Alt+V) work on the same copied format: copy once, paste as many times as you like.
- Each stroke of the brush is one step of Undo.

### Horizontal lines

Type three hyphens `---` on an empty line and press Return, and they become a horizontal line that separates the paragraphs above and below. Or click the line button in the toolbar (Insert › Horizontal Line), which puts one at the cursor.

- **Removing it.** Put the cursor at the start of the line of text below and press Backspace. Or click the horizontal line, which highlights it, and press Backspace.
- **Moving it.** Just drag it. You can also select it and cut or copy it, then paste it elsewhere.
- If you did want three hyphens, undo once and they are back. Hyphens typed in a list or a table stay hyphens.

### Images, tables and chats

An image, a table or a chat always stands on a line of its own, with text above and below it. Everything else follows from that, and works the same for all of them.

![An entry with a photo and a table, each with its caption](docs/images/figures.png)

- **Inserting an image.** Click the image button in the toolbar (or Insert › Image…) and pick one or more images, paste a screenshot or a copied image, or drag image files into the text. The image goes where the cursor is: in the middle of a paragraph, the paragraph is split there. JPEG, PNG, GIF, WebP, AVIF and HEIC (iPhone photos) all work, and the file always keeps the originals, byte for byte: nothing is compressed or converted. Images are stored inside the `.jp` file, encrypted like everything else; the same image used twice is stored once.
- **Inserting a table.** Click the table button in the toolbar and choose a size on the grid (Insert › Table gives 3 × 3). **Tab** moves to the next cell, **⇧Tab** to the previous one; Tab in the last cell adds a row. While the cursor is in a table, the same button (or a right-click) offers inserting and deleting rows and columns, merging and splitting cells, the header row, and deleting the table. New rows and columns take the alignment of the ones next to them. Drag the line between two columns to change their widths; the table keeps its overall width. A table from a web page or another application becomes a table too, if you choose **With Formatting** after pasting it.
- **Inserting a chat.** Click the speech-bubble button in the toolbar and lay out how many messages there are and who said each one: click a bubble to switch its speaker, and add messages with the two buttons below (Insert › Chat gives one message each). Then type the other person’s name and press **Return** to go to the first message, and again after each message to go to the next; after the last one, Return adds another by the same speaker, and **Tab** switches the speaker. **⇧Return** starts a new line within a message. When you are done, press Return once more in the empty message to continue writing below. While the cursor is in a chat, the same button (or a right-click) offers inserting messages above and below, switching the speaker, deleting messages, and deleting the chat. Several messages copied together become a new chat when pasted into the text, and lines that start with who said them when pasted into another application.
- **The date and time of a message.** Any message can say when it was sent, centered above it as in a chat app. Put the cursor in the message and choose **Add Date and Time…** from the same button (or a right-click). The date is already filled in: the same day as the last one above it, or else the entry’s date. So usually you only type the time and press Return. Click a date and time to change it, or to remove it with the ×; Backspace at the start of the message removes it too.

  ![An entry with a chat: the other person’s name at the top, their messages on the left, mine on the right, the date and time above two of them, and a caption](docs/images/chat.png)

- **A chat from a screenshot (Mac only).** Click **From Screenshot…** at the bottom of the same panel (or Insert › Chat from Screenshot…), then choose, paste or drop a screenshot of the conversation. Screens captured one after another, long screenshots and whole windows all work; messages that two of them share are kept once. The app works out the messages, who sent each one and the times above them, and puts them next to the screenshot for you to check. Correct the words, switch the speaker or remove what isn’t a message. The message you are on is outlined in the screenshot, and clicking one in the screenshot takes you to it. “Yesterday” and “Wednesday” are worked out from the day the screenshot was taken, which you can change. Then insert the chat: from there on it is like one you typed.

  The text is read by macOS itself, on your computer and without a network connection, and the screenshot isn’t stored in your file. No reading is perfect, so whatever needs a closer look is marked: messages with an emoji, which can’t be read; messages cut off at the edge of the screen; and what may be a quote, a voice message or a link card. Only chats between two people are supported.

  ![A chat read from a screenshot: the screenshot on the left with one message outlined, and on the right the messages that were read, ready to be corrected](docs/images/chat-shot.png)

- **Selecting.** Click an image to select it; to select a table or a chat, click the small square at its top left corner (or press an arrow key until it is selected). A selected object can be deleted, cut, copied or dragged elsewhere, always together with its caption.
- **Alignment and size.** The alignment buttons in the toolbar align a selected object left, center or right; its caption follows. Drag any of the four corner handles to make it smaller or larger (an image keeps its proportions); double-click a handle to return to the automatic size, which is the image’s own size, the full width of the text for a table, and about the width of a phone screen for a chat. Nothing is ever wider than the text column, whatever the window size or zoom.
- **Captions.** While an object is selected, or the cursor is in a table or a chat, “Add a caption” appears under it: click it and type. The caption stays with its object and is ordinary text: it can be formatted, searched for and counted. An empty caption isn’t shown at all. Press Return in a caption to continue writing below.
- **Saving an image out.** Right-click an image and choose **Save Image As…** to get the original back as a file.
- **Size.** A file can hold as many images as you like; a single one can be at most 50 MB. However many there are, saving takes no longer, because only what changed is written. The exception is a disk that isn’t in Apple’s APFS format, such as most USB sticks: there every save has to copy the whole file, which takes a while once it holds several gigabytes of photos.

### Links

Right-click in the text and choose **Insert Link…** (it is in the Insert menu too), type or paste the address, and press Return. The link goes in at the cursor, as part of the sentence, and you just write on.

- **What it shows.** Fill in “Text to display” to give the link a name, like `[name](address)` in Markdown. Leave it empty, and the link shows the address itself. Select some words before you right-click, and they become the link.
- **Opening it.** Hold ⌘ (Ctrl on Windows and Linux) and click: the page opens in your browser, an email address in your mail app. A plain click only puts the cursor there, as anywhere else in the text. Rest the pointer on a link to see where it leads.
- **Changing it.** Right-click a link to open it, copy its address, edit it, or remove the link and keep the words. With several links selected, Remove Link removes them all.
- **Nothing turns into a link by itself.** An address you type or paste is plain text, and a link on a web page comes in as its words only. A link copied in this app stays a link.
- **It is text like any other**: make it bold, change its font, copy it, undo it. What you type right before or after it isn’t part of it. Clearing the formatting and the format painter leave links alone.

### Citations

An entry can cite another entry, or one passage in it, much as a paper cites its sources. Everything in the file is written by you, so a citation doesn’t name an author: it shows the cited entry’s **date**, its **title**, or both.

To make one:

1. Open the entry you want to cite. Select the passage you mean, or select nothing to cite the entry as a whole.
2. Click the quotation mark near the right end of the toolbar and choose **Copy as Citation** (⇧⌘K / Ctrl+Shift+K).
3. Go to the entry you’re writing, put the cursor where the citation belongs, and choose **Paste Citation** from the same menu (⌘K / Ctrl+K). The same citation can be pasted as often as you like, in any entry.

![A citation in the text, and the menu for making one and choosing how it looks](docs/images/citation.png)

- **How it looks.** The same menu decides what a citation shows (Date, Title, or Title and date) and whether it stands in parentheses or directly in the running text: `(Dec 5, 2026)`, `“A Weekend by the Sea”`, `“A Weekend by the Sea” (Dec 5, 2026)` and so on. With the cursor next to a citation, or with several selected, the choice changes those; otherwise it sets how new citations will look. The last choice is remembered.
- **It stays up to date.** A citation always shows the cited entry’s current title and entry date: rename that entry or change its date, and every citation of it follows. An entry without a title is shown by its date. If the cited entry is deleted permanently, its citations say that it no longer exists.
- **Click a citation to go to the source.** The cited entry opens, with the cited passage marked and scrolled into view. A **Back** strip appears above the text (also ⌘[ / Ctrl+[, or Entry › Back to Citation): it takes you back to the entry you came from, with the cursor right after the citation. After a chain of jumps, each Back goes one step back.
- **The cited entry isn’t touched.** Citing doesn’t change it in any way, and it may even be in the Trash. The passage is found again by its wording, so if you later rewrite that sentence, the citation still leads to the entry but can no longer point at the sentence.
- **A citation behaves like a character in the text**: it takes the font and size around it, and can be made bold, copied, deleted and undone. The words it shows belong to the other entry, so they aren’t counted in the word count and can’t be found by search.
- **Copying text that contains a citation** copies the words the citation shows, nothing more: the cited passage is never put on the clipboard, so it can’t travel unseen into another application. Pasted back in the same window, the citation is complete again; pasted in another window, or after the app was restarted, it refers to the entry as a whole.

![After clicking a citation: the cited passage is marked, and Back leads to where you came from](docs/images/cited.png)

You can also look at it from the other end, and see what cites an entry:

- **“Cited by 3” below the title** means that three entries cite this one. Click it for a chart of how many there are for each year, and below it every place where the entry is cited, with the words around it. Click a bar to see only that year. Click a place to go there; **Back** then returns to this list, at the row you left it from. If nothing cites the entry, nothing is shown.
- **Entry › Most Cited…** (also in the quotation-mark menu) ranks the entries that have been cited, the most cited first. Click one to see what cites it.
- **It counts entries, not citations.** An entry that cites this one several times counts once, and an entry citing itself doesn’t count. The year is that of the citing entry’s date.
- **Entries in the Trash don’t count**, just as they are left out of the numbers in the sidebar and the word count; once restored, they count again. Before you permanently delete an entry that is still cited, you are told how many entries cite it.

![What cites an entry: a bar for each year, and below it every place where the entry is cited](docs/images/cited-by.png)

### Notes

Read an old entry again and you may see it differently. A note keeps that: what you think of a passage now, and when you thought it. It isn’t a review comment with a change to accept or reject. The original text stays exactly as it was written, and when you come back to the same passage years later, you add another note below the first.

![An entry with notes: below a passage, two notes written two years apart; at the end, a note on the entry as a whole](docs/images/notes.png)

- **Writing one.** Select a passage, a single word or an image and click the note button at the right end of the toolbar (⌥⌘M / Ctrl+Alt+M, or a right-click). With nothing selected, the note is on the entry as a whole. There is nothing to submit: just click somewhere else when you’re done (or press Esc).
- **Where it appears.** Right below the paragraph the passage is in; the passage itself is underlined in red. Notes on the whole entry come after the text. Notes on the same passage stand one below the other, oldest first. Each shows the date and time it was written and how long that was after the entry’s own date, for example “3 years, 3 months later”.
- **Adding, editing, deleting.** Point at a note: the buttons on its right add another note to the same passage, edit this one, or delete it. If you edit a note on a later day, that day is shown too. Notes have no version history, so you’re always asked before one is deleted.
- **Only the original.** Click the number of notes below the title (or View › Show / Hide Notes) to hide all notes, and click again to bring them back.
- **A note isn’t a change to the entry.** The entry’s modification time, its earlier versions and its word count stay as they are, copying the text never includes notes, and neither Undo in the text nor restoring an earlier version affects them. Like everything else, notes are written to the file when you save, and are recovered after a crash.
- **When you edit the text later**, a note stays with its passage, or with whatever is left of it, and follows it if you cut the passage and paste it elsewhere in the entry. If the passage is deleted or replaced altogether, the note moves to the end of the entry and quotes what it was about. Editing the text never loses a note.
- **Finding them again.** Both kinds of search cover notes. In the entry list, a small pen with a number marks the entries that have notes, and **With Notes** in the sidebar lists just those entries.

### Word count

Click the word count in the status bar (or use Entry › Word Count). It has two pages.

**This Entry** shows what the word count is made of: Chinese characters, punctuation and symbols, English words, numbers. It also gives the count without punctuation, the number of characters with and without spaces, and the number of paragraphs and sentences. If some text is selected, the selection gets a column of its own.

**Whole File** shows how many entries and words there are in all, how much was written in each month and on each day of a year, how much there is in each category and tag, and which entries are the longest (click one to open it). The year can be shown in two ways:

- **By Entry Date**: how many words the entries of each day have. An entry written later for an earlier day counts for that earlier day.
- **By Day Written**: how many words you actually wrote each day, that is, what was written in an entry that day minus what was deleted from it. This is worked out from the earlier versions, so there is nothing to switch on beforehand. Pasted text counts too, and so do the notes you wrote that day.

![Word count of the whole file: totals, a bar for each month above a calendar of the year, categories and tags, the longest entries](docs/images/stats.png)

Word counts appear in other places as well:

- At the bottom of the entry list is the total for the entries listed, which follows your filters and search. Click it to see the statistics of just those entries.
- Each month’s heading in the list has the number of entries and words of that month. The list can be sorted by word count.
- In the version history, every version has its word count and how much longer or shorter it is than the version before.

**What counts as a word.** Each English word and each number counts as one word, with the punctuation attached to it left out. In Chinese text each character and each punctuation mark counts as one (…… and —— are two characters each, so they count as two). The title, the numbers of a numbered list and the words a citation shows aren’t counted. Notes aren’t part of an entry’s word count either; **This Entry** gives their number and length on a line of their own. Looking at the statistics never changes an entry.

### Exporting

**File › Export…** saves entries as a PDF or as a plain-text (TXT) file.

- **Which entries.** The one you have open, all of them, or the current list: filter by category, tag, stars, date or search first, and exactly the entries in the list are exported. The order is always that of the list; to have the oldest first, turn the order around with the button above the list. Entries in the Trash are left out, unless the Trash is what you are looking at.
- **What is in it.** The title, entry date, category, tags and stars, then the text with its notes. The version history and who cites the entry aren’t exported.
- **A PDF looks like the entry does in the app**, with its fonts, colors, images, tables and chats. The titles become the PDF’s table of contents, and links can be clicked.
- **Plain text is words only.** An image is just `[Image]`, the address of a link follows its words, and a note stands below the passage it is about, with a `>` in front of every line, as in Markdown.
- **Encryption.** A PDF can be encrypted, and is unless you uncheck it: opening it then takes the same password as this file. Plain text can’t be. Anyone who gets hold of an unencrypted file can read it, so you are told so, and nothing is exported until you have entered this file’s password.

### Keyboard shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Save / Save As | ⌘S / ⇧⌘S (Ctrl+S also works) | Ctrl+S / Ctrl+Shift+S |
| Undo / Redo | ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y also work) | Ctrl+Z / Ctrl+Y |
| Bold / Italic / Underline | ⌘B / ⌘I / ⌘U | Ctrl+B / Ctrl+I / Ctrl+U |
| Bulleted / Numbered list | ⇧⌘8 / ⇧⌘7 | Ctrl+Shift+8 / Ctrl+Shift+7 |
| Indent / Outdent in a list | Tab / ⇧Tab | Same |
| Copy / Paste formatting | ⌥⌘C / ⌥⌘V | Ctrl+Alt+C / Ctrl+Alt+V |
| Copy as citation / Paste citation / Back to citation | ⇧⌘K / ⌘K / ⌘[ | Ctrl+Shift+K / Ctrl+K / Ctrl+[ |
| Open a link | ⌘-click | Ctrl+click |
| Note on the selected passage, or on the whole entry | ⌥⌘M | Ctrl+Alt+M |
| Next / previous table cell | Tab / ⇧Tab | Same |
| In a chat: next message / switch speaker / new line | Return / Tab / ⇧Return | Enter / Tab / Shift+Enter |
| New entry | ⌘N | Ctrl+N |
| Find in entry / Search all entries | ⌘F / ⇧⌘F | Ctrl+F / Ctrl+Shift+F |
| New file / Open file / Close file | ⇧⌘N / ⌘O / ⌘W | Ctrl+Shift+N / Ctrl+O / Ctrl+W |
| Zoom in / Zoom out / Actual size | ⌘= / ⌘- / ⌘0 | Ctrl+= / Ctrl+- / Ctrl+0 |

“Close File” returns to the welcome page (the window stays open); press ⌘W / Ctrl+W again on the welcome page to close the window.

Typing `- ` or `1. ` at the start of a line starts a list, and `---` on an empty line followed by Return makes a horizontal line. At the bottom of the font menu you can set the default font and size for body text (a display preference on this computer only; the content of entries isn’t changed).

To change the width of the sidebar or the entry list, drag the line on its right edge: the column follows the pointer as you drag. Double-click the line to return that column to its default width. Every column keeps a minimum width, so the two lines never cross and no column can be squeezed out of the window; in a narrow window the editor gives way first, then the entry list, then the sidebar, and they go back to the widths you chose when the window gets wider. When a column is too narrow for something, it is shown more compactly rather than cut off: New Entry shrinks to a plus sign, hints inside the search and find boxes get shorter, and long category and tag names wrap or end in an ellipsis. Zooming the page in works in a narrow window too: the paper’s side margins give way before the text column does. The widths are also a display preference on this computer only.

The interface follows the system’s light / dark appearance:

![Dark appearance](docs/images/dark.png)

---

## Data security

**Encryption.** Each file is encrypted with its own password. The password goes through scrypt (N = 2¹⁸, about 256 MiB of memory and half a second) to derive the key, and everything (entries, titles, categories, tags, times, the number of entries) is encrypted and authenticated as a single unit with AES-256-GCM, with the file padded to a multiple of 64 KiB. Any modification or damage is detected when the file is opened. All algorithms come from the cryptography library built into Node/Electron; no cryptographic algorithm is implemented by hand.

**Passwords can’t be recovered.** There’s no back door and no “forgot password”. Longer passwords are better; the app requires at least 6 characters, and 12 or more, or a short phrase of several words, is recommended.

**Open format.** The file format is fully documented in [docs/FILE_FORMAT.md](docs/FILE_FORMAT.md). [tools/decrypt.py](tools/decrypt.py) is a standalone Python decryption tool: even if this app someday disappears, you can still get all your text and images out as long as you remember the password.

```bash
python3 tools/decrypt.py journal.jp --list            # list all entries
python3 tools/decrypt.py journal.jp --text exported/  # export each entry as a .txt file (unencrypted!)
python3 tools/decrypt.py journal.jp --images photos/  # export the images (unencrypted!)
```

**What else is on your computer besides the file.** The application data folder (on macOS: `~/Library/Application Support/日本/`) contains:

| Item | Encrypted? | Notes |
| --- | --- | --- |
| `recovery/` crash-recovery data | Yes (same password) | Exists only while there are unsaved changes (images you inserted but haven’t saved are kept here too, each encrypted); deleted after you save or choose not to save |
| `backups/` automatic backups | Yes (same password) | Before the first save each day, the old file is kept; the latest 7 are kept. On the same disk as the original they take up almost no extra space, even with many photos (from another disk each one is a full copy, so fewer are kept when they are large). You can open this folder from About Journal Pad in the menu. Removed when you change the password |
| `config.json` | No | Interface language, the **paths** of recently opened files, interface preferences (fonts, zoom, window size). No entry content |
| `logs/` | No | Diagnostic records when something goes wrong: only time, component, error type and call stack; no entry content, titles or paths |

Recovery data and automatic backups belong to “**a particular file at a particular location**”:

- Copying a file (or using “Save As”) gives you two unrelated files, each with its own recovery data and backups.
- After a file is moved or renamed, unsaved changes can still be recovered, but automatic backups made at the old location don’t follow it: they stay in the backups folder, and changing the password later doesn’t remove them, so they still open with the password from that time.
- To use a backup, first **copy it to another folder**, then open the copy with the password from that time. The app won’t open files directly inside the backups folder, because they’re cleaned up regularly.
- Deleting a `.jp` file doesn’t delete its automatic backups. To remove them completely, delete them by hand in the backups folder.

**Offline.** The app never makes a network connection: all of Chromium’s background networking is turned off, host name resolution is blocked entirely, and the page’s Content Security Policy forbids any connection. The tests actually verify this. When you open a link, its address is handed to your browser: it is the browser that goes online, not this app.

One thing to be aware of: macOS automatically adds a few of **its own** features to every app’s Edit menu (Writing Tools, AutoFill, Dictation, Emoji & Symbols). They aren’t part of this app, and the app itself still never goes online; but if Apple Intelligence is turned on, using Writing Tools on selected text hands that text to the system (according to Apple, some requests go through its servers). If you don’t want diary content to leave this computer, don’t use that item, or turn it off in System Settings › Apple Intelligence & Siri. These items aren’t in the right-click menu.

Images you save out with “Save Image As…” are ordinary, unencrypted image files, wherever you put them. So is what you export as plain text, or as a PDF without encryption. An encrypted PDF is protected by the same password, but less strongly: the PDF format works out its key much faster than a `.jp` file does, so passwords can be tried much faster, and a short one doesn’t last long.

**What it can’t protect against.** Malware that already controls your computer (key loggers, memory readers); the system’s hibernation image and swap files; passwords that are too simple; and disk failure. Automatic backups usually sit on the same drive as the original file and share its data, so **copy your `.jp` files somewhere else regularly** (they’re encrypted, so they’re safe anywhere).

---

## Project structure

```
src/shared/     types and pure functions shared by both processes (text statistics, search, entry dates, interface strings)
src/main/       main process: encrypted storage, document model, windows and menus, IPC
src/preload/    the narrow bridge between the page and the main process
src/renderer/   interface: editor, sidebar, entry list, dialogs
tests/          unit tests, interface-logic tests, end-to-end tests
tools/          decrypt.py (standalone decryption), make_icon.py (icon)
docs/           FILE_FORMAT.md (file format), ARCHITECTURE.md (internals and design rationale); zh-CN/ has the Chinese version of this README
```

To change the code, start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Not done yet

- Audio, video and other kinds of objects (the existing kinds share one design, so more can join them); text flowing around an image; images inside table cells; cropping and rotating images; numbered captions.
- Group chats, and pictures or avatars in a chat; turning text copied from a chat application into separate messages; reading chat screenshots on Windows and Linux.
- Heading styles, headers and footers, pagination, printing.
- Bulk import from Word documents; export to Word (for now you can copy and paste from Word directly, and With Formatting keeps the common formatting).
- Editing the same file on several computers at the same time.
- Formatting and images in notes; a page that lists the notes of all entries by the day they were written.
- Picking the entry to cite from within the entry you’re writing (for now you copy the citation from the cited entry).

## License

MIT. Open-source components used: Electron, ProseMirror / TipTap, React, zustand, lucide icons.

The built-in fonts (Noto Serif SC, Noto Sans SC, LXGW WenKai, Zhuque Fangsong, Tinos, Arimo, Source Code Pro) are licensed under the SIL Open Font License 1.1. Their copyright notices and the full license are in [build/FONT-LICENSES.txt](build/FONT-LICENSES.txt), which is packaged into the app (`Contents/Resources/FONT-LICENSES.txt` on macOS). The font files are not in this repository: `npm install` fetches them as npm packages at the versions recorded in `package-lock.json`, and the build puts them inside the app. The app never downloads anything when it runs.
