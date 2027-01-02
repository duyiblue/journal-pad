# Known limitations and things not yet verified

Updated 2027-01-02.

The 16 issues recorded here from the 2026-12-08 code review (“editor ↔ main-process syncing, switching entries, the close flow”) **have all been fixed**.
Two more independent reviews followed (2026-12-09, archived locally in `.review-repros/round3` and `round4`, not in the repository), and the issues they found were fixed as well; each one is guarded by automated tests.
(At the time of those reviews the app was still called “文匣”; it was renamed 日本 that same day and started from scratch, with no compatibility with files from before the rename.)
Some of the archived reproduction tests assert the buggy behavior from before the fixes, and some rest on assumptions that are now outdated (explained in section 3 below); they’re for reference only.
Section 1 below lists what was fixed and where the tests are; sections 2 and 3 cover the limitations that still apply.

## 1. Fixed (for the record)

| The problem at the time | Behavior now | Tests |
| --- | --- | --- |
| With the version history dialog open you could still switch entries, and “restore” would write into a different entry | Dialogs are truly modal (background `inert`, focus trapped in the dialog); before restoring, the entry on screen is checked to be the right one | `guards.e2e.ts`, `history-find.test.ts` |
| Dialogs didn’t block the keyboard, so typing went into the entry behind them | Same as above | `guards.e2e.ts` |
| The recovery dialog could be pushed aside by other dialogs, leaving a locked workspace | While there is content to recover, it stays up | `guards.e2e.ts` |
| Text typed into a blank draft at the instant of switching entries was wiped out along with the draft | The main process decides whether it’s a blank draft, and cleanup waits for syncing to finish | `switching.test.ts`, randomized interleaving |
| In a quick A → B → A round trip, text typed in between was lost | When the target is already the entry on screen, the editor isn’t rebuilt | `switching.test.ts`, randomized interleaving |
| After a sync failure, pressing Save still showed “Saved”, and switching away and back silently replaced the content | The status bar keeps flagging it; saving asks first; closing warns first; the content stays in the editor and keeps retrying | `saving.test.ts`, `guards.e2e.ts` |
| Read-only entries (Trash, degraded read-only) could still be changed by menu commands and shortcuts | Every command that changes the text checks whether editing is allowed | `readonly.test.ts`, `guards.e2e.ts` |
| A new entry with only its date or tags changed was deleted as a blank draft when you left it | Touching any piece of metadata makes it no longer a blank draft | `vault.test.ts`, `switching.test.ts` |
| “Replace” looped in place when the new text also matched the search term | After replacing, the search continues after the new text | `history-find.test.ts`, `guards.e2e.ts` |
| After closing the find bar, returning to a searched entry brought the highlights back | The stashed editing state doesn’t keep find highlights | Same as above |
| Pressing ⌘F again with the find bar open cleared the search term | It only moves focus back to the find box | Same as above |
| Permanently deleting one entry cleared the undo history of every other entry | Only that entry’s history is dropped | `switching.test.ts` |
| On macOS, Ctrl+N / Ctrl+F were treated as “New Entry” / “Find” | On macOS only ⌘ counts | `guards.e2e.ts` |
| Enter, Esc and the arrow keys during IME candidate selection were treated as shortcuts | Every key handler first checks whether composition is in progress | `guards.e2e.ts` |
| The title field shared one undo stack with everything else | Every input has its own undo history, cleared when switching entries | `guards.e2e.ts` |
| Pressing Esc halfway through renaming a category still saved the name | Esc really cancels | `guards.e2e.ts` |
| A title typed right after creating a new entry was dropped | See item 1 in section 2 below | `switching.test.ts` |

Also fixed in the same batch (a few items that review found by reading the code): the “Reload” button on the error page being blocked;
a latent problem when quitting while “save changes?” was still open; when opening two files at once, the second pushing aside the first one’s password dialog;
the interface process being able to choose its own paths for creating or opening files; save results covering only some of the entries.

Found and fixed by the 2026-12-09 review and the randomized interleaving tests:

| The problem at the time | Behavior now | Tests |
| --- | --- | --- |
| Choosing “Discard Unsaved Changes” while a save was still being written: the file had the new content, but memory went back to the old content marked “changed”; pressing Save again overwrote what had just been saved with the old content | Discarding waits in the same queue as saving, until the save has been written; if that save fails, nothing is discarded | `fileSession.test.ts`, `save-race.test.ts` |
| While a discard was waiting for the main process, clicking the entry in the list brought back the content from before the revert; one more keystroke sent the discarded content back to the main process | After confirming, the whole page is locked (showing “Discarding unsaved changes…”), and the content is fetched again from the main process when it’s done | `save-race.test.ts`, `guards.e2e.ts` |
| Undo after restoring a version: the text came back but the title stayed from the old version (if the original title had never been saved, it was lost) | The title follows that undo / redo step | `history-find.test.ts` |
| Write a passage in a new entry, delete it all, switch to another entry and back: the entry and its undo history were gone | An entry that has had content or a title is no longer a “blank draft” | `vault.test.ts`, `vault-model.test.ts`, `switching.test.ts` |
| When an entry with a sync failure wasn’t on screen, the status bar showed “Saved” and the list had no marker | The status bar and the list keep flagging it; clicking the status bar returns to that entry | `saving.test.ts`, `guards.e2e.ts` |
| Text typed at the very instant of deleting a blank new entry disappeared along with the entry | The entry is frozen from the moment Delete is pressed | `switching.test.ts`, randomized interleaving |
| Sync results arriving after an entry had been permanently deleted caused an extra “couldn’t be synced” warning on every later save and close | Late results are ignored | `saving.test.ts`, randomized interleaving |
| Text typed after pressing “New Entry” but before the new entry appeared went into the previous entry | See item 1 in section 2 | `guards.e2e.ts` |
| When the “save changes?” prompt was dismissed other than by the user (the return value matched no button), it was treated as “Don’t Save” | Always treated as Cancel; the file is written only on an explicit “Save”, and changes are discarded only on an explicit “Don’t Save” | `guards.e2e.ts` |
| Pressing Save again while a save was being written, then “Discard Unsaved Changes”: what was written between the two saves was silently lost | Discarding first waits for every save started by the interface to finish | `save-race.test.ts` (interface logic) |
| When a discard was refused because a save had failed (“Nothing was discarded”), the window-only content and the undo history were gone anyway | If the save fails, unlock as is; the screen is untouched | Same as above |
| Clicking “Restore” and then immediately “Empty Trash”: the restored entry was permanently deleted | Permanent deletion removes only entries actually in the Trash at that moment | `vault.test.ts`, `switching.test.ts` |
| Closing with “Don’t Save” while a save was half written, and that save then failing: what the user had pressed Save for couldn’t be found anywhere | Closing waits for the save’s result before asking; if it still ends up queued behind a failed save, the recovery journal is kept | `save-race.test.ts` (unit), `guards.e2e.ts` |
| After one sync was rejected, the title in the main process was reverted to an earlier one | Retries send the current title | `saving.test.ts`, randomized interleaving |
| A crash within a second or two after a discard offered, on the next launch, to recover the discarded changes | The recovery journal is deleted on the spot after discarding | `fileSession.test.ts` |
| Pressing “Move to Trash” and clicking another entry before the deletion finished: you ended up on the neighboring entry | You stay on the entry you clicked | `switching.test.ts` |
| After restoring a version with the same text but a different title, undoing some other operation brought that title back | The title change is recorded as a step in the undo history, instead of being identified by comparing the text | `history-find.test.ts`, `history.e2e.ts` |
| After an entry was purged from the Trash, its version history dialog stayed “open”: invisible, but blocking the whole page | When the entry / category a dialog points at is gone, the dialog closes | `switching.test.ts` |
| With a prompt open, menu commands (and their shortcuts) still ran behind it | Menu commands don’t run during that time | `guards.e2e.ts` |
| When closing a window before the interface had handed over its last changes (no reply within 2.5 seconds), it was treated as “everything handed over” | First ask “The interface didn’t respond in time” (Go Back / Close Anyway) | `guards.e2e.ts` |
| Closing a window while a save was still being written: “save changes?” was asked during “Saving…”; if that save then failed, it was unpredictable whether “The file couldn’t be saved” or “save changes?” appeared first | Wait for the save’s result: if it succeeded, close directly; if not, this close is abandoned and only “The file couldn’t be saved” is reported | `guards.e2e.ts` |
| Pressing Quit while an interface prompt (discard changes, delete permanently…) was open stacked a “save changes?” behind it | This close / quit is abandoned | `guards.e2e.ts` |
| After opening Version History from the title field and restoring, undo did nothing (focus went back to the title field, so undo applied to the field’s own typing) | After restoring, the cursor goes into the body | `history.e2e.ts`, hands-on walkthrough of the packaged app |
| A new entry entering the Trash while the “Empty Trash” confirmation was open got purged too (the count in the confirmation didn’t include it) | Only the entries listed when asking are purged | `switching.test.ts` |
| When creating a new entry failed (the main process reported an error), focus was nowhere, so typing had no effect | Focus returns to the body of the previous entry | `guards.e2e.ts` |
| (Latent; no existing prompt triggered it) An interface prompt that didn’t specify a “Cancel” button would count as clicking the first button when taken away by the system | The type requires specifying it; the main process falls back to the last button | `guards.e2e.ts` |

Found and fixed by an outside review on 2027-01-01 (it listed 36 items; the ones left as they are, and why, are in section 2) and by checking it:

| The problem at the time | Behavior now | Tests |
| --- | --- | --- |
| Right after typing, the status bar still said “Saved” and the Save button was disabled for up to 1.2 seconds, until the main process had the change; the notices after an interface crash promised that nothing was lost | A change that is waiting to be sent, or sent and not yet answered, already counts as unsaved; the notices say that the last second or two of typing may be missing | `saving.test.ts`, `guards.e2e.ts`, randomized interleaving |
| Between the main process’s last look for changes and the file actually being closed (longer on a slow disk) the page could still be typed in, and those words were lost without a question | The page is locked first and the interface asked once more; whatever turns up is asked about as usual, with the cursor back where it was | `saving.test.ts`, `guards.e2e.ts` |
| Closing while an image was still being stored or measured closed without asking, and the image was gone; two insertions on the same empty line ended up in the order their images were ready | Closing waits for images being placed, which then count as unsaved changes; insertions are carried out in the order they were started | `figures.test.ts`, `figures.e2e.ts` |
| Pressing Save while a Save As was still being written was noted but never carried out | It saves once more, into the new file, when the Save As has succeeded; “Discard Unsaved Changes” waits for both | `save-race.test.ts` (interface logic) |
| Typing during a slow save: one undo went back past what had just been saved | The undo step is cut when the text is handed over for saving, not when the write has finished | `save-race.test.ts` (interface logic) |
| A new entry whose text was pasted and deleted again within a third of a second was removed as blank on leaving it, undo history included | The first content of an empty text is handed over at once, so the main process knows the entry has had content | `switching.test.ts` |
| Looking at 120 other entries dropped the undo history of an entry with unsaved edits | Editing states without undo history are dropped first | `switching.test.ts` |
| Ticking a second tag before the answer to the first had arrived overwrote the first | Tag changes are applied one at a time, each to the tags the entry has by then | `tags.test.ts`, `organize.e2e.ts` |
| A recovery journal that was there but couldn’t be read when the file was opened (no permission, a disk error) was taken for “none”: the next journal write overwrote it, and a normal close deleted it with the unsaved images beside it | Only a missing or undecryptable journal counts as none. An unreadable one is set aside with its images, the user is told, and it is found again the next time the file is opened | `fileSession.test.ts`, `images.test.ts`, `images-model.test.ts`, `recovery.e2e.ts` |
| After changing only the case of a file’s name, or with more than 64 journals in the recovery folder, the unsaved changes from a crash weren’t offered; a copy opened while the original was away claimed the original’s changes without saying so | The real path is compared and the limit is gone; the recovery dialog names the file the changes were written in when it isn’t the one being opened | `fileSession.test.ts`, `recovery.e2e.ts` |
| A recovery journal that couldn’t be written wasn’t tried again until the next change | It is retried every 15 seconds with the content as it is by then | `fileSession.test.ts` |
| Changing the password said the old backups had been removed even when they couldn’t be | The password is changed all the same, and the app says that the old one still opens the backups left, with the backups folder one click away | `fileSession.test.ts`, `security.e2e.ts` |
| An image not saved yet whose file couldn’t be read for a moment was left out of the save as if the disk had a bad spot, and its file was then deleted | An ordinary save fails and nothing is given up; only an image inside the `.jp` file can be a bad spot | `images.test.ts`, `figures.e2e.ts` |
| Pasting several lines while an input method was composing, with the cursor in a chat message, a caption or a chat’s name, lost what stood after the cursor and all but the first pasted line (in the name, the rest of it became a message; in a caption, the text left the caption); content copied in the app was inserted by the browser with its formatting, with the same result | While composing, the plain text is first fitted to where it lands (`fitPasted`): lines of a message or caption are joined by newline characters, which are read as line breaks, a name gets a single line; what was copied in the app is pasted as plain text too | `chat.e2e.ts`, `paste.e2e.ts` |
| With a selection dragged from the text (a caption, another table) into a table cell, pasting cells or a web table filled the table cell by cell from there: neighbouring cells that weren’t selected were overwritten, and the selected words stayed | Cells are filled cell by cell only when both ends of the selection are in the same table (`inOneTable`); otherwise the selection is replaced like any other, with or without formatting | `figures.test.ts` |
| A table from a web page or an e-mail with a table or a list inside a cell, or with a `<caption>`: “With Formatting” and dropping from another application took it apart (extra tables, following text turned into a caption, an empty table around the real one), and on the way into a message, a caption or a name some words were lost while the plain-text paste was complete | The HTML is made to fit before it is parsed (`fitTables`): a caption becomes a paragraph before its table, a one-cell table around another table is replaced by its content, tables and lists inside cells become paragraphs of the cell; text that arrives without a paragraph around it is kept (`paragraphsIn`) | `paste.e2e.ts` (also with randomly built pages), `figures.test.ts` |
| Pasted into a cell, a table followed by more text split the table in two around it. A table whose bottom-right corner is a cell merged from above (Excel) made `prosemirror-tables` throw, and the browser pasted it by itself, with its formatting, into extra columns. Text and a horizontal line dragged from a web page onto a chat message split the chat | What doesn’t fill cells one by one goes in as text, or, with its formatting, beside the object; nothing is left to the browser | `paste.e2e.ts` (also with randomly built pages) |
| Pasting or redoing an image copied from an entry that had since been deleted permanently and saved showed the image from the page’s cache; the file no longer had it, and it became “Image missing” only after reopening. Images whose bytes were lost at a save stayed on screen the same way | After every save the interface asks the main process which of the images it holds are gone, lets go of them, and turns the ones on screen into “Image missing” at once, including one pasted while that save was being written | `figures.test.ts`, `figures.e2e.ts`, `images.test.ts` |
| With the same words twice in a text, cutting the annotated ones and pasting them after the others, then undoing (or undoing anything typed afterwards), put the note on the wrong ones: a remembered place was recognized by the document alone. Text put back by an undo could also re-attach a note whose passage was already gone | A remembered place also records how many steps could be undone; places on steps that were undone and then replaced by a new edit are dropped; text restored on the way to a remembered document doesn’t bring a passage back | `notes.test.ts`, `notes.e2e.ts` |
| Search across entries silently used only the first 500 characters of a query while Find in the entry used all of it; a query of tens of thousands of characters in the find box couldn’t be compiled, the previous matches stayed, and Replace All replaced those | Both inputs accept at most 500 characters (never half an emoji); a longer query finds nothing in either place; Find searches before it shows the new query | `shared.test.ts`, `history-find.test.ts`, `search.e2e.ts` |
| After closing the find bar the cursor was nowhere: what was typed next went nowhere | It goes to the match that was found, in the text. Closing the bar with its × while writing in the text or the title leaves the cursor where it is | `search.e2e.ts` |
| Changing the sort order with the entry list scrolled down showed an empty list for a frame, which also made `scale.e2e.ts` fail now and then | The list and the remembered scroll position go back to the top together, before the frame is painted | `scale.e2e.ts` |
| Restoring an earlier version that contained content this version of the app doesn’t recognize dropped that content silently and reported success | Such a version isn’t restored, and the message says why | `history-find.test.ts` |
| Quitting, or closing the window, while the system’s save panel was open counted as pressing its Save button: with Save As…, whose panel starts at the file itself, unsaved changes were written into it without a question; an export or a saved image could replace a file of the same name | A panel that is taken away by closing counts as cancelled | `dialogs.test.ts`; on 2027-01-02 also tried with the real panel |
| Two windows saving under the same new name at the same moment both reported success; the one that finished first was overwritten while its window went on saying “Saved” | Save As takes the location the way opening and creating do; the second window is told the file is being opened or saved, and keeps its unsaved changes | `misc.e2e.ts` |
| “Save Image As…” or Export onto a file that is open (chosen in the panel, “Replace” confirmed) replaced the journal with the image or the export | New File, Save As, Save Image As and Export all refuse a file that a window has open | `export.e2e.ts` |
| A version that another program put in place while a save was being written (sync software, a large file on a slow disk) was overwritten without asking | The file on disk is checked again just before the new version takes its place; the usual “changed by another program” question follows | `save-race.test.ts` (unit), `images.test.ts` |
| Every save of a file without images gave it a new creation date and dropped its Finder tags and comments | Every save starts from a clone of the file, with or without images (see item 38 in section 2 for disks that can’t clone) | `fileSession.test.ts` |
| A file whose name had 238 characters or more could be opened but never saved | Temporary files have names of a fixed length | `fileSession.test.ts` |
| After an external disk dropped out and came back, everything that was reading at that moment opened the file again, and only the last handle was ever closed | One handle is kept and the others are closed on the spot, also when the file is closed meanwhile | `disk.test.ts` |
| The hour that an autumn clock change makes the clock show twice counted as one when old versions were thinned | Hours are counted as they pass, not read off the clock | `vault.test.ts` |

## 2. Design trade-offs (not bugs, but worth knowing)

1. **Switching entries waits for the main process to send the content back**, usually just a few milliseconds, longer when the main process is busy (for example, while saving a very large file).
   During that time the screen still shows the whole previous entry. The rule is: input belongs to whichever entry is on screen (it’s visible, never lost, and never goes into an entry that isn’t displayed).
   The only exception is “New Entry”: keystrokes after pressing it are meant for the new entry, so for that short moment focus is taken away from the previous entry,
   and those few early keystrokes are not accepted rather than landing in the previous entry. There’s no “buffer the keystrokes and replay them once the new entry appears”:
   IME composition can’t be buffered like that, and doing it halfway would be worse than not doing it.
2. **After pressing “Delete”, the entry is frozen immediately** until the deletion finishes; keystrokes at that instant aren’t accepted (they won’t land in an entry that is disappearing).
   “Discard Unsaved Changes” goes further: after confirming, the whole page is locked until the main process has reverted, and then it’s shown again. Usually this takes an instant;
   if a save happens to be still being written, it waits for it to finish (the middle of the screen shows “Discarding unsaved changes…”).
   If that save fails, the discard isn’t carried out and you’re told “Nothing was discarded: the last save didn’t succeed”;
   even if you then choose “Save Anyway” in the save prompt and it succeeds, you need to click “Discard Unsaved Changes” again.
   The extra round from “pressing Save again during a save” counts too: it saves everything written before “Discard” was pressed, so there’s nothing left to discard
   (you’re told that all changes are already saved in the file). Better that than losing content the user pressed Save for.
3. **Menus don’t respond while a prompt is open.** For example, while “save changes?” is unanswered, menu commands and their shortcuts don’t run
   (the prompt’s own buttons and the system’s copy and paste are unaffected); closing the window or quitting doesn’t proceed either: answer the prompt in front of you first. Afterwards everything works as usual.
   Likewise, if you press Save and immediately close the window, and that save fails, the window doesn’t close: you’re only told “The file couldn’t be saved”, and you need to close it again.
4. **Restoring a version identical to the current one does nothing**, and takes no undo step.
5. **New entries with text in them don’t disappear by themselves.** Only a new entry that has “never had any text, never had a title, and never had its category / tags / stars / date changed” is a blank draft
   and is removed when you leave it. One whose text was written and then deleted stays (as an empty entry); delete it yourself if you don’t want it. This is deliberate: it carries undo history,
   and the user may just want to rewrite it.
6. **Thinning of old versions depends on the system clock.** If the clock is wrong, old versions may be thinned too much or too little (the record of modification times isn’t affected). Decided not to address this for now.
7. **A few items in the Edit menu are added by macOS itself** (Writing Tools, AutoFill, Start Dictation, Emoji & Symbols).
   They are system features: this app makes no network requests itself, but when Apple Intelligence is enabled, Writing Tools hands the selected text to the system
   (possibly through Apple’s servers). Dictation and Emoji have public switches to hide them (`NSDisabledDictationMenuItem`,
   `NSDisabledCharacterPaletteMenuItem`); no reliable way has been found to remove Writing Tools and AutoFill from the menu bar
   (Electron only controls the right-click menu, and this app’s right-click menu doesn’t contain them anyway). For now this is explained in the README.
8. **When switching the interface language, a few things don’t follow, or follow later.** Switching takes effect immediately, but toasts already showing and system prompts already open
   stay in the old language (toasts disappear within seconds, and a prompt shown again comes up in the new language); date and time inputs are Chromium controls, shown in the language at startup
   (the `--lang` switch), so they change after reopening the app (the calendar that pops up from them is the app’s own and changes at once); the items macOS adds to menus on its own (those in item 7 above, and “Services”) and the system Open / Save panels
   follow the macOS system language; and the app name at the far left of the menu bar is always “日本” (the app bundle’s name, which is also what Finder and the Dock show).
   All of these could be done, but would mean touching the bundle’s localization resources or the system preferences (`AppleLanguages`); not done yet.
9. **The format painter keeps to Word’s rules, with lists left out.** Text formatting is always carried; the paragraph’s alignment only when whole paragraphs are involved
   (no selection, a whole paragraph selected, or text selected in more than one paragraph: the stand-in for Word’s “the selection includes the paragraph mark”); a click paints the word under the cursor.
   The rule was kept on purpose (2026-12-30): it is consistent in itself, even though pasting with formatting treats a fragment like its whole paragraph.
   One difference: a paragraph that the selection only reaches into, with nothing in it selected, doesn’t count, even if its line break is inside the selection, because nothing on the screen shows that.
   The alignment buttons and Clear Formatting go by the same rule. The list commands (bullets, numbering, indenting, also with Tab and ⇧Tab) don’t, and that was kept on purpose (2026-12-30):
   they are the editor library’s own and go by where the two ends of the selection are. So after ⇧↓ over one paragraph the next one becomes a list item too, and a selection that reaches out of a list or across levels changes more than what is selected.
   Nothing is lost and one undo takes it back; laying our rule over the library’s was judged not worth the extra code. The one thing that did lose words is fixed: Tab in a list only indents, and no longer types a tab character over a selection the list can’t indent.
   Bullets and numbering are not carried: here a list is document structure, not a paragraph property.
   Another difference: a double or triple click with the brush is one stroke and paints what it selects (a word, without the alignment; a whole paragraph, with it).
   That holds for a one-shot brush too, which Word uses up on the first click.
10. **A citation finds its passage again by the passage’s text.** Citing leaves no mark in the cited entry (that would count as changing it), so if the cited sentence is later rewritten,
    following the citation still opens the entry but can’t point at the sentence, and says so. A selection longer than 1000 characters is cited by its first 1000.
    A citation can only be made by copying from the cited entry (there is no entry picker in the citing one).
11. **What a citation displays is not this entry’s text.** The date or title shown belongs to the cited entry: it isn’t counted in the word count, isn’t found by search
    (neither in the entry list’s search nor by Find in the entry), and leaves a gap in the list excerpt. Copied to another application it becomes plain words;
    exported with `tools/decrypt.py --text` it is written out as a bracketed note with the cited title, date and passage.
12. **“Copy as Citation” doesn’t use the system clipboard.** The copied citation lives in the window’s memory until the file is closed (or its changes are discarded), so it can’t be pasted into another window.
    A citation that is itself part of copied text does travel through the clipboard, as the words it shows plus the cited entry’s id; the cited passage does not
    (it is another entry’s text, and would otherwise be carried invisibly into other applications). The window that copied it gives the passage back on paste;
    pasted in another window, after the file was closed (or its changes discarded), or after restarting the app, the citation refers to the entry as a whole.
    Pasted into a *different* file it points at an entry that isn’t there and is shown as “cited entry no longer exists”; it brings none of the first file’s text with it.
13. **Clicking a citation follows it, also in an entry you are editing.** To put the cursor next to one, click beside it or use the arrow keys (it is skipped like one character);
    a modifier-click is left to the editor as a selection gesture. A second click within half a second on the same spot is the editor’s double-click and isn’t followed again.
14. **“By day written” knows only what was saved, and when it was last edited.** It’s derived from the version history, so text written before midnight and first saved after more editing the next day
    counts for the next day; changes made and taken back between two saves leave no trace; pasted text counts as written; and days are those of the computer’s current time zone.
    Entries that were permanently deleted are gone from it, and so is anything in the Trash unless the list is showing the Trash.
15. **Some counts are conventions or estimates.** Sentences are found by the built-in segmentation rules, which split “Dr. Smith” in two. An emoji joined from several (a family, say) counts as several words.
    Whether “ ” ‘ ’ — … · count on their own depends on whether their line has Chinese characters, so selecting just a few words of a line can give a count that differs from the whole line’s by one or two.
16. **“The same on every computer” has edges.** Times New Roman and Arial can’t be shipped, so the letters come from the computer’s copy (macOS and Windows have one; the versions differ slightly)
    or from the bundled stand-in with the same letter widths. Zhuque Fangsong is a preview release with 12,882 characters and a single weight: a character it lacks is drawn in the computer’s own Fangsong,
    and its bold is the regular weight thickened by Chromium. Kaiti’s bold is LXGW WenKai Medium, lighter than the bold of the other fonts.
    Text copied into another program carries only font names, so there it is drawn in a built-in font only if that font happens to be installed on the computer.
    The fonts add about 30 MB to the app.

17. **Images, tables and chats stand on their own.** They always take a line of their own at the top level of the text: no text flows around them, and none can go inside a list,
    a table cell or a message. Inserting one inside a list splits the list there; nested items that end up below it without their outer item get an empty one, so that they keep their level.
    Table cells and messages hold text only. There is no cropping, rotating, borders, shading or caption numbering.
    Typing with an input method doesn’t replace a selected image, or several selected cells, as a letter key does: over an image the text goes into the caption, over cells it replaces only the last one.
    An entry that is nothing but an image, without even an empty line below it, has no place where a composition could start: after Select All a letter key or Backspace works there, an input method doesn’t.
    A selection that runs from one empty caption to another can’t be typed over; with an input method, the first letters of the pinyin may stay behind there.
18. **Copying images elsewhere.** Copying an object to another application gives its caption (and a table’s text, a tab between cells, or a chat’s messages, a line each), not the picture: “Save Image As…” is the way out.
    An image copied in one window and pasted in another, or after its file was closed or the app restarted, is left out and its caption becomes a line of text.
    Images inside HTML from other applications (a web page, Word) are left out as well, since the app fetches nothing; image files pasted or dropped on their own are inserted.
19. **Saving is only fast where files can be cloned.** On a Mac’s own disk (APFS) a save takes the same few hundredths of a second however many images a file holds. On a disk that isn’t APFS (most USB sticks: exFAT)
    every save copies the whole file, as does saving to a different disk with Save As; with gigabytes of photos that takes seconds or, on a slow stick, minutes. The disk also needs that much free space for the moment.
    Writing into the existing file would avoid the copy, but then a power failure at the wrong moment could damage the only copy; that trade was not made.
    An image stays in the file as long as a kept old version uses it, even after it was removed from the text; it goes once those versions are thinned or the entry is permanently deleted.
    The space of images that are gone is given back once it exceeds a quarter of the images still in use (and the disk has room for a second copy of those for a moment); until then the file doesn’t shrink. That save copies the images that stay, so it takes longer.
    While a file with images is open, the disk it is on can’t be ejected (macOS says it is in use): close the file first.
20. **Every image is kept byte for byte, metadata included.** A photo’s capture date and location stay in it, and travel with it when it is saved out. A HEIC photo (iPhone) is displayed through a JPEG copy up to 2560 pixels wide,
    stored next to it, so it can look slightly soft beyond about 185 % zoom; the copy can only be made on macOS, so HEIC photos can’t be added elsewhere (they can be viewed). A single image can be at most 50 MiB.
21. **Images are not held in memory, so each is in one place only:** the `.jp` file, or, before the first save, a file of its own next to the recovery journal. If that place is gone (the disk was unplugged for good, a cleanup app deleted the file),
    Save As still saves the text and every image that can be read, and the app says that some couldn’t be found; the automatic backups may have them. Adding such an image again puts it back wherever it was used.
    An image copied from an entry that is then deleted permanently and saved is gone with it, and pastes as “Image missing”.
22. **Backups share their data with the original.** On APFS a backup is a clone and takes almost no space, but the two also share the same blocks on disk: if one of those goes bad, the image it belongs to is damaged in every copy.
    Backups protect against mistakes and against a file that was overwritten, not against a failing disk; for that, a copy on another disk is needed. (An image that is damaged is noticed when it is displayed or exported, not when the file is opened.)
    A backup of a file on another disk is a full copy, and then fewer than 7 may be kept (10 GiB in total, the latest one always).
    Changing the password removes only the backups made at the file’s current location. Older ones from before it was moved stay, and still open with the old password: nothing in their names tells whose they are.
23. **A chat is two people and their words.** No group chats, pictures, voice messages or avatars. Messages copied from a chat application are pasted as ordinary text,
    all into the message the cursor is in; they aren’t sorted into bubbles, and the times that come with them stay text. Deleting a selection that runs from one person’s message into the other’s
    leaves what remains of the last message in the first one’s bubble, under the first one’s time, as deleting across two paragraphs does.
    The date and time of a message are always both shown, in full, and are only a note of the user’s: nothing checks that they are in order. They can’t be searched for.
    Reading a chat from a screenshot exists only on macOS, and only for messages in bubbles. Emoji come out missing or as a stray character (the message is marked), a time shown inside each bubble (WhatsApp) or beside it (LINE) is dropped rather than kept as the time of the message,
    and pictures, stickers and emoji without a bubble leave no trace. A group chat is read as if everyone on the left were one person. Two screenshots that share no more than a one-character message are joined without removing it, as it may really have been sent twice.
24. **Notes are plain text, and have no history.** No formatting, images or citations in a note, and at most 20,000 characters. Undo in the text doesn’t touch notes, and ⌘Z while writing one undoes only the typing in that input.
    Once deleting a note has been confirmed, the only way back is to close without saving. Notes on an entry in the Trash can be read but not written, like the rest of the entry.
    While notes are hidden, Find in the entry doesn’t see them; the search across all entries does, and opening such a result shows them again.
25. **A note would rather move to the end of the entry than sit on the wrong words.** When its passage is replaced as a whole (selected and typed over, or changed by Replace), the note doesn’t stay on the replacement.
    It follows a passage that is cut and pasted, or dragged, elsewhere in the entry. It doesn’t follow one that is copied, pasted and then deleted in the old place, nor one that is typed anew somewhere else: identical words that didn’t come from the passage are never taken for it.
    The same goes for a passage that was cut and is pasted back only after the file was closed, unless it is long or lands in its old surroundings. In all these cases the note goes to the end and quotes its passage; undoing the edit puts it back, but it can’t be attached to another passage by hand.
    Text cut from one entry and pasted into another leaves its notes behind.
26. **“By day written” counts the notes that exist now, each on the day it was first written.** A note that was deleted is gone from the chart, and one that was made longer later counts in full for its first day.
27. **Pasted text is whatever the source calls its plain text.** Browsers leave out the numbers of a numbered list; Word and TextEdit write numbers and bullets as characters, which then stand in the text even inside a list of this app;
    some applications put Markdown there (`**bold**`), and an image on a web page can leave its alternative text behind. “With Formatting” uses the other version.
    That choice is there until the next edit or cursor movement; afterwards, undo and paste again. The two buttons can only be clicked: there is no shortcut for them.
    A paste while an input method is composing is always plain text, also of what was copied in the app (an object comes as its words). If it has several lines, the composition usually ends there:
    the letters typed so far stay as they are, and the word chosen afterwards goes behind the pasted lines; nothing is lost. Pasted twice during one composition at the end of a list item, the lines can come out in a different order.
28. **Apart from entry dates and chat times, times are shown in the computer’s current time zone, not the one they happened in.** The file stores them as instants, without the time zone.
    After moving to another one, an entry’s creation time may show a different day than its entry date: the date field then looks changed, “Reset to Creation Time” would set that other day,
    a note written the same day no longer says so, and “By day written” and the month headings (when sorted by creation or modification) shift.
    Versions older than 30 days are thinned to one per day by the days of the current time zone, so the first save after moving may drop a few more of them for good.
29. **“Cited by” goes by the texts as they are now.** It counts entries, not citations, and leaves out entries in the Trash, an entry’s citations of itself, and citations that are only in earlier versions.
    When a citation was put in isn’t recorded anywhere, so it counts for the year of the citing entry’s date: adding a citation today to an entry of 2023 raises the bar of 2023.
30. **Links are only made by hand.** An address that is typed or pasted stays plain text (select it and choose Insert Link… to make it a link), and so do the links on a web page, even with With Formatting: the user decided against recognizing them.
    There is no shortcut for inserting one, since ⌘K already pastes a citation. Only web pages and email addresses can be linked to.
    Search finds the words a link shows, not an address behind them. Copied into an application that takes plain text only, a link is just its words.
    Replacing the last few characters of a link’s words puts the new ones outside it, like typing after it: use Edit Link…, or type in the middle.
31. **⌘↑ does nothing in a text that begins with an image, and neither does ⌘↓ in one that ends with an image.** The browser carries out these keys itself. ↑ and ↓ do get there.
    On 2026-12-29 ⌘↑ and ⌘← also seemed to get lost when pressed within 0.16 s of the last character; on 2026-12-31 that couldn’t be reproduced in 408 tries, with pauses from 0 to 0.4 s.
32. **There are seven colors, and a color from elsewhere becomes the closest of them.** That happens when text is pasted with its formatting: pink becomes red, turquoise becomes blue, and Word’s “orange”, which is really a golden yellow, becomes yellow.
    Very dark text and very pale backgrounds are taken for ordinary black on white. The background of a paragraph or a table cell on a web page becomes a highlight behind its words.
    What a citation shows keeps the color of a link, whatever color the text around it has.
33. **An encrypted PDF is easier to break into than the `.jp` file it came from.** Both take the same password, but the PDF standard allows only a quick way of working out the key (see section 8 of `ARCHITECTURE.md`).
    With a long password that makes no difference; a short one can be found by trying. Preview can’t open a PDF whose password contains emoji or very rare characters (outside the Basic Multilingual Plane); Chrome can.
34. **An export has few options.** The paper is always A4, entries follow each other without starting a new page, notes are always included, and the order is that of the list, so newest first unless the list is sorted differently.
    Images wider than 1600 pixels are made smaller. Links work in the PDF, citations are only words. Plain text has no formatting; a table is one line per row, with tabs between the cells.
35. **Backspace on a list that is selected from end to end removes the list, too**, and the cursor goes to whatever comes next. That is how the editor library does it, like the other list commands (item 9). Typing over such a selection keeps the first item and puts the text there.
36. **Replacing a great many places at once has a limit.** Up to 50,000 it takes a second or two. Beyond about 70,000 in an entry of a million characters the interface runs out of memory and has to be reloaded; the entry is then as it was before the replacement.
37. **New File over a name that turned up after the place was chosen replaces that file.** The panel asks “Replace?” only about a file that is there at that moment; one that appears while the password is being typed (sync software) is replaced without a question.
    A copy is kept first, in the new file’s backups.
38. **On a disk that can’t clone files (not APFS), every save gives the file a new creation date and drops its Finder tags and comments.** The new version is a new file that takes the old one’s place. On a Mac’s own disk it starts as a clone and keeps them.
39. **A crash in the instant a save completes can bring back a mixture.** Some ten milliseconds pass between the new file taking its place and the recovery journal being rewritten to match it.
    If something was undone (or an entry deleted permanently) while that save was being written, and the app dies in just that moment, recovering gives the version just saved together with the other changes made meanwhile (a note, say).
    No words are lost: the earlier text is in the version history.
40. **Recovery data can outlive a decision.** If the recovery folder can’t be written to when a file is closed with “Don’t Save”, the next opening offers the discarded changes once more. Save As over a copy of the same file, with “Replace” confirmed, also discards what a crash had left unsaved in that copy.
41. **A list pasted with its formatting into the middle of a sentence joins it at both ends**: the first item continues the words before the cursor, the last one is followed by the words after it. That is how the editor library joins pasted pieces; no words are lost. Paste it on an empty line to keep it whole.
42. **A table pasted into a table fills it cell by cell, and an e-mail is often one big table.** Its rows then take the place of the cells below and to the right of the cursor. There is no telling a layout table from one with data; undo, or paste outside the table.
43. **Closing in the second or two while chosen images are still being read leaves them out.** That is after the Insert Image panel has closed and before they appear (HEIC photos take longest). Images that are pasted or dropped are waited for.
44. **The packaged app is meant for the Mac it was built on.** It is signed ad hoc, without an Apple Developer ID, and isn’t notarized. Sent to someone else, macOS refuses to open it until they allow it in System Settings › Privacy & Security.
    Giving it to others properly takes a paid Apple Developer account, then signing and notarization in `electron-builder.yml`.

## 3. Not yet verified

- **A change of time zone while the app is open** was tested on macOS with a simulated change, not by changing the system’s setting, and not on Windows or Linux.
- **Images and tables** were tested with images the tests generate (PNG, and HEIC files made with `sips`, one of them with an orientation flag), not with photos straight from an iPhone.
  In the tests, dragging files in from Finder and pasting are synthetic events in the page. On 2026-12-31 real pastes were checked too, of what Finder (one photo, several, a photo with a PDF), a screenshot, Preview and Notes put on the clipboard; a small tool put it there, not those applications.
  The native right-click menu is recorded instead of shown in test mode, so the menu itself has only been seen in the packaged app.
  Pasting tables is tested with plain HTML tables, not with what Word, Excel or Numbers actually put on the clipboard.
- **Pasting from other applications** was checked with what Chromium itself puts on the clipboard for a web page, with RTF that macOS writes the way TextEdit does, and with HTML written by hand in the manner of Word, Excel, Gmail, Google Docs, VS Code and WeChat articles;
  nothing was copied in Word, Excel, Notes or a chat application themselves.
- **Chats** were typed with keystrokes and input-method composition sent through the debugging interface, not with a real Chinese input method,
  and pasted into with plain text and the app’s own copies, not with what a chat application actually puts on the clipboard.
- **Reading chats from screenshots** was tested with screenshots drawn to look like WeChat, QQ, LINE, iMessage and WhatsApp, not with real ones: phones of several sizes, a large font, screens taken one after another with messages cut off at both ends, the keyboard open, whole windows,
  light and dark, compressed, with a background picture, up to 42,000 pixels tall. In tests pasting is a synthetic event; a real ⌘V of an image was checked on 2026-12-29, also with text selected behind the dialog.

- **Links** were typed around with input-method composition sent through the debugging interface, not with a real Chinese input method. In tests an address is recorded instead of handed to the browser.
  In the packaged app a ⌘-click was checked on 2026-12-29 with a page served on the same computer: Chrome opened exactly the link’s address, Chinese characters and spaces included.
  Other browsers and `mailto:` links haven’t been tried, nor what Word or Mail make of a copied link.
- **Exported PDFs** were opened with macOS’s PDFKit (which Preview uses) and with Chrome’s viewer, encrypted ones as well, not with Acrobat. Nothing was printed on paper.
  The system’s save panel does open for an export, but its Save button hasn’t been pressed by hand there: the tests answer in its place.
- **Colors** copied out of the app were checked with macOS’s own HTML converter (`textutil`), which reads both the text color and the highlight correctly, not by pasting into Word or Mail.
  Colors coming in were tested with HTML written by hand in the manner of Word and web pages.
- **Notes** were typed with keystrokes and input-method composition sent through the debugging interface, not with a real Chinese input method.

- **Shortcuts on a real keyboard.** The end-to-end tests send keystrokes through the debugging interface, and those never reach the menus. So on 2026-12-31 every shortcut in the menus was sent once as a native key event,
  made inside the app’s own process and passed on the way macOS does it: first to the window, where the page gets it, then to the menu. That includes ⌥⌘C, ⌥⌘V, ⌥⌘M and `⌘\`, which only the menu handles. Each took effect exactly once.
  The keyboard layout was U.S.; on layouts where `[` needs a modifier, ⌘[ may not be reachable, and the Back strip or the Entry menu has to be used instead.
- **Built and tested only on macOS (arm64).** The Windows and Linux packaging configurations have never been run;
  the platform-specific branches in the code (shortcuts, menus, behavior when the last window closes) are written for those two platforms only from the documentation.
  The built-in fonts have likewise been looked at only on a Mac with a high-resolution display: how they render on a low-resolution Windows screen,
  and Tinos / Arimo taking the place of Times New Roman / Arial on a computer without those two, haven’t been seen
  (the tests accept either the computer’s copy or the stand-in, and this Mac has the computer’s copy).
- The project’s own randomized interleaving test (`tests/renderer/fuzz.test.ts`) covers: typing, changing formatting, the format painter, links, citations (copy, paste, restyle, follow, go to one from the list of what cites an entry, back), notes, objects (images, tables, chats), horizontal lines, title changes, switching, creating, deleting, restoring, changing the entry date and the stars,
  undo / redo, saving (with fast and slow writes), and, in the chaos rhythm, rejected syncs, failed saves, discards, permanent deletion, emptying the Trash, restoring versions, and find and replace.
  Adding / deleting / renaming categories and tags, Save As, changing the password and closing the file aren’t included (each has dedicated tests).
  The extended versions written during the reviews add those too, plus reloading the interface, recovering from the journal after a crash, doing other things while a native confirmation is open, and failed writes;
  they’re archived in `.review-repros/round3/` and `round4/` (`t10-fuzz-extended.test.ts`; see `fuzzlib.ts` in the same folder).
  They aren’t part of the regular tests and contain hard-coded local paths, so they stay only on the development machine and aren’t in the repository:
  `R4_SEEDS=120 R4_STEPS=100 npx vitest run --config .review-repros/round4/vitest.config.mts t10`.
  Two things to note. The round3 version calls the interface logic directly and ignores whether the page is locked, so it does things the real interface can’t (such as reordering categories while the page is locked),
  and an “the interface reported an error” from it in such cases isn’t a bug. And both archives contain a few individual cases (round3’s t01, t03, t04, t05 and t11,
  round4’s t07) that assume behavior from before the fixes, or different from the final approach (for example “restoring an identical version also counts as an undo step”,
  or t11’s model following the old rule that “a new entry that was written in and then emptied is still a blank draft”), so their “failures” are now expected.
  The round3 extended version also doesn’t know the two truthful messages added later (“Nothing was discarded: the last save didn’t succeed” and “Not deleted: this entry is no longer in the Trash”), and reports them as “the interface reported an error”.
- **Behavior with a real system prompt open** has been checked by hand on the packaged app in only two cases (with the “Discard Unsaved Changes” prompt open):
  clicking “New Entry” in the menu did nothing (the list, title and text didn’t change); choosing “Quit” made the system take the prompt away (treated as “Cancel”,
  nothing discarded), the quit was abandoned too, and quitting again asked “save changes?” as usual.
  In the first case it’s unclear whether the system or the app’s own layer blocked it: in the automated tests prompts are simulated, so what’s tested is the app’s own layer
  (see item 3 in section 2 above). If the system blocks it anyway, this layer of protection is merely redundant and does no harm.
- **The English interface wording** was written during development and hasn’t yet been read through by a native English speaker.
  The position and label of the View › Language menu on Windows and Linux are likewise only inferred from the code and haven’t been seen on those systems.
- **End-to-end tests pop up windows and take keyboard focus.** If you happen to be typing elsewhere while they run, keystrokes land in the test window
  and make some test fail for no apparent reason (this happened once: an extra letter in the “confirm password” field when creating a file). Such failures pass on a rerun;
  it’s best not to touch the keyboard during the few minutes of the end-to-end tests and `test:dist`.
