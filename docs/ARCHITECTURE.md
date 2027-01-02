# Journal Pad (日本): internals

This document is for whoever changes the code next (including my future self). It explains *why* things are designed the way they are; for the details, see the comments in the code.

## 1. Technology choices

| Layer | Choice | Why |
| --- | --- | --- |
| Desktop shell | Electron | Cross-platform; Chromium has the most mature support for Chinese input methods and rich-text editing; Playwright can drive the real app for end-to-end tests |
| Rich-text editing | TipTap 3 (built on ProseMirror) | The document is a tree with a schema, and undo/redo covers every change (formatting included); tables come from `prosemirror-tables`, which ships with TipTap |
| Interface | React + zustand + hand-written CSS | Few dependencies, simple state |
| Encryption | Node’s built-in `crypto` (scrypt, AES-256-GCM, HMAC-SHA-256) | No cryptographic algorithm implemented by hand, no native modules |
| Build / test | electron-vite, vitest, Playwright, electron-builder | |

At runtime there are **no third-party native modules at all**; besides Electron, the main process uses only Node’s built-in modules.

## 2. Processes and responsibilities

```
┌──────────────────────────── Main process (Node) ────────────────────────────┐
│  FileSession  path + key + disk I/O (save / recovery journal / backups)     │
│     ├─ Vault  every entry in memory: saved (the version on disk)            │
│     │         + working (the version on screen)                             │
│     └─ ImageStore  where the bytes of each image are on disk                │
│  windows.ts   windows, the “save changes?” flow on close, recovery after    │
│               an interface crash                                            │
│  ipc.ts       everything the interface can call                             │
└──────────────────────────────────▲──────────────────────────────────────────┘
                                   │ IPC (preload exposes only invoke / on / flushDone)
┌──────────────────────────────────┴──────────────────────────────────────────┐
│  Renderer process (sandboxed, no Node, CSP forbids any network access)      │
│  store.ts / actions.ts   interface state and operation flows                │
│  editor/controller.ts    the single editor instance: switching entries,     │
│                          syncing content, undo history                      │
│  fieldHistory.ts         separate undo / redo for each native input         │
│                          (title field, search box…)                         │
│  components/*            sidebar, entry list, editor pane, dialogs          │
└─────────────────────────────────────────────────────────────────────────────┘
```

**Core principle: the “real” content of an entry lives in the main process.** The interface is only a view of it.
There are three reasons: keys and disk operations stay out of the sandbox; if the interface process crashes or hangs, no content is lost (just reload the interface and carry on); and heavy work such as saving and searching doesn’t block typing.

## 3. Two states: saved and working

`Vault` (`src/main/vault.ts`) holds two states at once:

- **saved**: the version on disk, i.e. how things were at the last ⌘S;
- **working**: what the user sees.

Entry records are immutable objects, and the two states share the records that haven’t changed. So:

- “which entries have unsaved changes” = those whose objects differ between the two;
- when content is **changed back to how it was** (including undoing back to the save point), the record is swapped back to the very object in saved, and the “unsaved” marker disappears by itself;
- **close without saving** = throw away working;
- **discard unsaved changes** = replace working with saved (`Vault.revert()`). It waits in the same queue as saving (`FileSession.revert()`):
  if a discard arrives while a save is half written, it waits for that save to finish first, because “how it was when last saved” means how it is after that save completes;
  if that save fails, nothing is discarded (when the user pressed Save, they believed that content was being saved into the file).
  After discarding, the recovery journal is deleted on the spot instead of waiting for the timer (otherwise a crash within a second or two would offer to “recover” what was just discarded);
- closing with “Don’t Save” (`close('discard')`) also waits behind saves; if a save queued ahead of it fails, the file is closed anyway
  but the recovery journal is kept, so the next time the file is opened, the content the user “thought was saved” can be recovered;
- **delete permanently** removes only entries that are actually in the Trash at that moment (`Vault.purgeTrashed`): the interface decided which ones to delete before the user confirmed,
  and an entry may have been restored since;
- **save** = `prepareSave()` takes a snapshot of what to write → the write succeeds → `commit()` turns working into the new saved. If the write fails, there’s no commit: the in-memory state is untouched and the changes stay marked as unsaved;
- writing to disk is asynchronous, and it’s fine for the user to keep typing meanwhile: `commit()` compares again, and changes made in between stay “unsaved”.
- “Can always be saved” takes priority over “state must be perfect”: if `prepareSave()` finds entries that refer to categories or tags that don’t exist (every modification path validates this, so it shouldn’t happen), it doesn’t refuse to save; instead it moves those entries into a “Recovered Entries” category, drops the invalid tags, and saves as usual.

The history (modification times, restorable earlier versions) belongs only to the saved side and grows only when saving; the retention policy is in `storage/retention.ts`.

**The main process has to be told to look at the time zone again.** An entry date and the time of a chat message are wall-clock times without a time zone; everything else is an instant, turned into a local date when one is needed (`src/shared/time.ts`).
When the computer’s time zone changes while the app is open, Chromium passes that on to the interface, but `Date` in the main process stays in the zone the app was started in (electron/electron#33723; still so in 45.4.1).
A new entry gets its date from the main process, so after a flight it could be dated a day off. Hence everything in the main process that works out a local date calls `refreshTimeZone()` (`src/main/timeZone.ts`) first:
creating an entry, “By day written”, thinning old versions, and naming the daily backup.

**Notes belong to the entry, not to its text.** The notes on an entry (section 6) are a field of its record like the title and the tags, so everything above holds for them: a new note is an unsaved change, it goes into the recovery journal, and discarding takes it back.
But writing one is not modifying the entry. Only the title and the text decide about that (`sameText`): `editedAt` moves when they change and goes back to the saved time when they are what was last saved again
(a stray character, typed and undone), whatever else is different; and a save that finds only other differences records no modification time and keeps no version.
Versions don’t contain notes either, so restoring one leaves the notes as they are.

**Blank drafts.** Pressing “New Entry” adds a record to working, but at that moment the user hasn’t written anything.
An entry created during the current session that has **never had** a title, text or a note, and whose category / tags / stars / entry date have never been touched, is a “blank draft”:
it doesn’t count as an unsaved change (no ● in the title bar, no prompt on close), doesn’t go into the recovery journal, and isn’t written to the file when saving;
when the user leaves it (switches to another entry), the interface asks the main process to remove it. **Whether it’s blank is decided by the main process** (`Vault.isBlankDraft` /
`discardBlankDrafts`): the word count in the interface may be stale and mustn’t be used to delete anything. Once it has a single character, a title,
or any changed metadata, it’s an ordinary new entry, **and stays one even if all the text is deleted later**: it has undo history,
the user most likely just wants to rewrite it, and it mustn’t be wiped out together with its undo history while they glance at another entry.
For that the main process has to have seen the content, so the interface hands over the first content of an empty text at once instead of after the usual pause
(`markDocPending`): a passage pasted and deleted again within a third of a second used to go by unseen, and the entry was removed as blank.
(Content consisting only of spaces, empty lines or empty lists doesn’t count as “having had content”.
A citation, a horizontal line or an object (an image, a table, a chat) does: an entry holding nothing else has no words, but it is not blank; `hasContent` in `src/shared/text.ts`, used by both processes.)

## 4. From keystroke to disk

```
Keystroke
 │  ProseMirror transaction (undoable)
 ▼
EditorController ──(350 ms pause, or 1.2 s of continuous typing)──▶ IPC updateArticle ──▶ Vault.working
                                                                                              │
        (800 ms after the last change, or 3 s of continuous changes; at once on window blur)  ▼
                                                     recovery journal (encrypted, application data folder)
⌘S ──▶ first hand over whatever the editor hasn’t synced yet ──▶ FileSession.save()
          1. check that no other program has touched the file on disk (compare the header)
          2. first save of the day: back up the old file first
          3. Vault.prepareSave(): a snapshot of what to write
          4. temporary file = a clone of the current file, with its images (see “An image is encrypted once” in section 6)
          5. encrypt the text and the index; self-check: decrypt and parse the bytes about to be written, right there
          6. append the new images and write the text block → fsync → read back and check what was written
             → check the file on disk once more (writing a large file to a slow disk takes a while)
             → atomic rename → fsync the folder
          7. commit(), delete the recovery journal
```

So in the worst case (power loss, `kill -9`), only the last few seconds of typing are lost.

**Until the main process has a change, the status bar doesn’t say “Saved”.** Whether there are unsaved changes is for the main process to say, and it learns of typing a moment later.
So the editor’s snapshot has `pending`: something is waiting to be sent, or was sent and not yet answered. `saveStatus` (`derive.ts`) counts that as unsaved, and the Save button works at once
(saving hands the text over first). The answer is merged into the interface before `pending` is dropped, so the status doesn’t flicker back to “Saved” in between.
The ● in the window title is the main process’s own and follows within a second or so.

**Invariant: the document on screen == the content of that entry in the main process** (lagging by at most one sync).
The notes on the entry are part of this. They are sent in the same call as the text whenever they differ from what the main process has, which an edit of the text can cause too: each note records where its passage is, and that is only right together with the text it was measured in.

**A save is of the text as it was handed over.** Undo grouping is cut at that moment (`handOverToSave` in `actions.ts`), not when the write has finished:
what is typed while the file is being written starts a new undo step, so one undo never goes back past what was just saved.
Pressing Save during a save, or during a Save As, saves once more when that one is done (into the new file); not after a Save As that was cancelled or failed.

### Switching entries

Switching requires fetching content from the main process, which takes one (sometimes several) asynchronous round trips, and the user’s hands don’t stop. There is only one rule:

> **At any moment, the entry highlighted in the list, the one in the title field and the one in the editor are the same entry** (`store.currentId === controller.articleId`).

How it’s done (`EditorController.open(id, onShow)` and `actions.selectArticle`):

- While the content is still on its way, the screen **stays entirely on the previous entry**: whatever is typed, or changed in the title, meanwhile belongs to that entry and syncs as usual.
  (“New Entry” is the exception: keystrokes after pressing it are meant for the new entry, so for that short moment focus is taken away from the previous entry, and early keystrokes are not accepted.)
- When the content arrives, the editor, `currentId` and the title field are all switched over in the same synchronous block (the `onShow` callback).
- Each `open` invalidates any earlier `open` that hasn’t completed (`openToken`); if the target is already the entry on screen, it returns immediately
  and **does not** rebuild the editor from a possibly stale reply (otherwise, in a quick “A → B → A”, what was typed in between would be wiped out).
- Returning to an entry that was open before reuses its editing state (cursor, full undo history), but first checks that it matches the content in the main process, text and notes separately;
  if it doesn’t, the main process wins. The stashed state doesn’t keep find highlights (`stripFind`),
  nor the passage that was marked after following a citation (`stripPassage`).
  States are kept for the 120 entries opened last. Beyond that, the ones without undo history go first (`stashCurrent`):
  leafing through many entries must not cost an unsaved one its undo history, which may hold words that are nowhere else.
- If fetching the content fails: report the error; the screen still shows the previous entry and nothing changes.

### Sync failures

The main process may reject a sync (for example, when a single entry exceeds the size limit). The content is still in the editor at that point, and we can’t pretend nothing happened:

- `EditorController` records the entry in `unsynced`: after switching away and back, the screen still shows what the user wrote and keeps retrying,
  and the stash won’t evict it.
- As long as there are changes that couldn’t be handed over, the interface never shows “Saved”, **whether or not that entry is on screen right now**: the status bar keeps flagging it
  (`saveStatus` in `derive.ts`; when the entry is on screen, clicking it retries; when it isn’t, clicking it goes back to that entry), and its row in the list has a red dot.
  Toasts disappear after a few seconds, so they can’t be relied on alone.
- Pressing Save first asks whether to go ahead without them; before closing a window / file, the interface reports truthfully in `flushDone`, and the main process warns first and then goes through the usual save prompt.
- Syncing is asynchronous and results can arrive late: any result that arrives after the entry has been permanently deleted, or after the whole session has been replaced (discarding changes, closing the file), is ignored
  (`forgotten` / `epoch`); otherwise an entry that no longer exists would be marked “not synced”.
- A retry after a failure sends the **current** text and title, not the ones from the failed attempt: the user may have changed them since,
  and a newer title may already have gone out with a later sync (sending the old one again would overwrite it).

### Operations that invalidate what’s on screen

Some operations invalidate the content of the entry on screen: deleting it, discarding all unsaved changes, or closing the file. Between sending the request and getting the result,
there must not be an editor the user can still type into: those keystrokes would either land in an entry that is disappearing, or write the old content back to the main process after the revert.
So:

- Deleting freezes the entry from the moment the button is pressed (it’s unfrozen if the deletion fails).
- Discarding changes **locks the whole page** from the moment it’s confirmed (`store.busy`: the page is `inert`, shortcuts and menu commands don’t respond,
  `selectArticle` / `newArticle` return immediately, and the middle of the screen shows “Discarding unsaved changes…”). Then it proceeds in two stages:
  1. **First wait for every save started by the interface to finish** (`saveInFlight`, including the extra round queued when Save is pressed again during a save).
     What the user pressed Save for must land in the file first; otherwise what was written before the second Save would be queued behind the discard and silently lost.
     If a save fails, show “Nothing was discarded” and unlock as is: the screen isn’t cleared, and the undo history and any window-only (unsynced) content are still there.
  2. Clear the screen, then ask the main process to revert; once it replies, clear the editor again, fetch the content anew from the main process, and only then unlock.
     Clearing the screen without locking the page isn’t enough: during that round trip the user could click the entry in the list again and get content from “before the revert”;
     it would stay on screen, and one more keystroke would sync the discarded content back to the main process.
- Closing a file or a window (quitting included) **locks the page the same way** once there is nothing left to ask (`confirmCloseSession` in `windows.ts`):
  the main process sends `closing`, asks for the last changes once more, and closes only if there still are none. Between its last look and the session being gone there is a gap
  (the recovery data is cleared, which takes a while on a slow disk), and what was typed in it used to vanish without a word.
  If that last round does bring changes, or isn’t answered, it sends `closing` with `false`: the page is unlocked, the cursor goes back where it was, and the usual questions follow. “Don’t Save” locks the page too.
  A discard and a close can overlap; the page stays locked until both are over (`lockPage` in `actions.ts`).

### Read-only

Entries in the Trash, and entries opened “read-only in degraded mode” because they contain content this version doesn’t recognize, can’t be edited.
An earlier version with such content can be looked at but not restored, even when the entry as it is now can be edited: restoring would drop that content without a word.
The toolbar is already greyed out, but menus and shortcuts don’t look at the toolbar, so every command in `EditorController` that changes content checks `canEdit` first,
and document changes made while editing isn’t allowed are not synced out.

## 5. Closing and crashes

| Situation | Behavior |
| --- | --- |
| Close a window / close a file / quit with no unsaved changes (blank drafts don’t count) | Lock the page (“Closing…”, section 4), ask the interface once more for what was typed in the meantime, and close. If that does bring changes: unlock, and proceed as in the rows below |
| Same, but the interface holds changes it couldn’t hand to the main process | First warn that closing will lose them (Go Back / Close Anyway), then proceed as in the rows below |
| Same, with unsaved changes | Ask: Save / Don’t Save / Cancel. “Don’t Save” → throw away working, delete the recovery journal; the file stays as it was when last saved |
| Saving fails (disk full, no permission…) | Explain why; the window stays open and the changes are still there |
| The interface process crashes or hangs | What the main process has is intact; the last second or two of typing may not have been handed over, and the notice says so. After it, reload the interface and go straight back to the file, without entering the password again. An interface that hangs doesn’t react to a reload either, so its process is ended first (`restarting` in `windows.ts`) |
| The interface itself fails (a React rendering error) | The “Reload” button on the error page reloads the same page and likewise returns to the file |
| A close / quit is requested while the window is asking something else (“save changes?”, or an interface prompt such as “delete permanently?”) | This close is abandoned, and the quit is cancelled with it: no “save changes?” is stacked behind a question that hasn’t been answered |
| A menu command is clicked, or its shortcut pressed, while a prompt is open (waiting for an answer) | It isn’t executed. The main process tracks whether each window is asking (`isAsking` in `dialogs.ts`), and during that time no menu command is passed to the interface (macOS itself blocks most of them, but this layer doesn’t rely on that) |
| A save is still being written when closing | Wait for its result before checking for unsaved changes: if it succeeded, close without asking; if it failed, this close is abandoned and only “The file couldn’t be saved” is reported, because the user pressed Save before closing and needs to learn first that it didn’t work (`FileSession.failedSaves`). The window can be typed in during that time, so the interface is asked for its last changes once more before looking for unsaved ones |
| An image is still being placed (stored, measured) when closing | The interface hands over what it has, waits until the image is in the text and hands that over too: the image is an unsaved change, so the prompt above appears. If it takes longer than 2.5 seconds, the next row applies |
| On close, the interface is slow to hand over its last changes (busy syncing a very large entry, or stuck) | After 2.5 seconds, first ask “The interface didn’t respond in time” (Go Back / Close Anyway) instead of assuming everything was handed over |
| A prompt is dismissed other than by the user (for example, taken away by the system on quit) | Always treated as “Cancel”: neither save nor discard. The file is written only if “Save” was explicitly clicked. Prompts started by the interface (delete permanently, discard changes…) work the same way: every prompt must specify which button is “Cancel” (`ConfirmOptions.cancelId`); if it’s missing or wrong, the main process counts it as the last button and never as the first. A save panel taken away like that is reported by Electron as confirmed, with the name that was in it, so `savePanel` (`dialogs.ts`) checks whether the window was being closed |
| The whole app crashes, the power goes out, or it’s force-quit | After the file is next opened and the password entered, the recovery journal is found → ask whether to recover. Recovered content is still “unsaved changes” |
| An uncaught exception in the main process | Log it, bring the recovery journal up to date immediately, and prompt the user to save and restart; don’t exit outright |

The recovery journal records which save it’s based on (`rev`), and “which session wrote it, and at which modification step”. If the changes in the journal are actually all in the file already (the power went out after a successful save but before the journal was deleted), you won’t be asked needlessly: either the journal’s content matches the file exactly, or the journal and the file come from the same session and the journal isn’t newer than that save.

**A location belongs to one window at a time, and only that window’s saves write there.** A file that is open in one window isn’t opened in a second one, and New File, Save As, Save Image As and Export
refuse a target that another window has open, the last two also the window’s own file (`assertNotOpen` in `ipc.ts`): the panel’s “Replace?” is not enough, because that window would go on believing the file is its own.
While a file is being opened, created or saved under a new name, its location is taken (`withOpening`). Two windows saving under the same new name at the same moment used to succeed both,
and the one that finished first was overwritten while its window said “Saved”.

Recovery journals and automatic backups both belong to “a particular file at a particular location” (their names are derived from the file’s identity plus its real path): copying a file or saving it under another name gives two unrelated files. If a file is moved or renamed after a crash, the next time it’s opened it reclaims the journal filed under the old path (but never one that belongs to a file that is open right now: a file can also be renamed while it is open, and then opened again from its new place). Details in sections 5 and 6 of [`FILE_FORMAT.md`](FILE_FORMAT.md).
A copy opened while the original is out of reach (its disk isn’t connected) looks exactly like a file that was moved, so the recovery dialog names the place the changes were written in whenever it isn’t where the file is now (`RecoveryInfo.elsewhere`), and the user decides.

**A journal that is there but can’t be read is not “no journal”.** Only a missing file or one that can’t be decrypted counts as none. When the file’s own journal exists and reading it fails (no permission, a disk error), treating it as absent would let this session overwrite it with its own journal, or delete it on a normal close, together with the images beside it.
So `loadRecovery` renames it and those images to a name no file owns (`setAside`; a rename doesn’t need to read them), tells the user, and carries on as if there were none. The next time the file is opened, `findMovedJournal` finds it like the journal of a moved file
(at once, if the failure was a passing one). If even the rename fails, the folder most likely can’t be written to at all, and then nothing in it can be overwritten or deleted either; the file still opens.

**A journal that couldn’t be written is tried again** every 15 seconds (`flushJournal`), with whatever the content is by then, until it works, the file is saved or it is closed: otherwise the next attempt would only come with the next change, and a crash before that would lose more than the last few seconds.

## 6. Rules for the interface

These were all learned the hard way; please keep them when changing the interface:

- **Dialogs are truly modal.** While any dialog is open, the whole interface behind it is `inert` (it can’t be clicked, tabbed into or typed into);
  `Modal` moves focus into the dialog and traps Tab inside it, and when the last dialog closes, focus goes back to where it was.
  Clicking outside a dialog closes it if closing loses nothing (`closeOnOutsideClick` in `Modal`): the dialogs that merely show things (word count, version history, what cites an entry, About, the user guide)
  and those whose changes take effect at once (default font and size, managing categories and tags). While a category or tag is being renamed, the click only finishes the rename,
  because the reason a name was refused is shown in its row. Dialogs that are filled in and then submitted, or that ask for a decision, stay: a stray click must not throw away what was typed.
  While there is content to recover, the recovery dialog stays up, and no other dialog or menu command can push it aside.
  When a dialog appears or goes away, something else is suddenly under the pointer, and the second click of a double-click would land on it: from a row of one list on a row of the next, or on the entry list behind.
  So `Modal` swallows it (`ignoreSecondClick`), and so does the calendar of the date fields.
- **Check the target before acting.** Whenever a dialog or menu command “does something to a particular entry” (restoring a version, deleting…),
  check at execution time that the entry on screen is exactly that one (`restoreVersion` is an example); never assume the user touched nothing after the dialog opened.
- **Each undo history minds its own business.** Undo in the body text is ProseMirror’s, one history per entry; the title field, search box, find box and the inputs in dialogs
  each have their own (`fieldHistory.ts`). Chromium’s built-in undo isn’t used: it’s a single stack for the whole page and would undo from the title field all the way into other inputs.
  When the entry changes, the title field’s undo history is cleared.
- **Input methods come first.** Enter, Esc and the arrow keys during IME composition / candidate selection belong to the input method; every `keydown` handler goes through `imeKey()` first.
- **Shortcuts are per platform.** On macOS only ⌘ is the “command key”: Ctrl+N, Ctrl+F and so on move the cursor in text fields and aren’t intercepted.
  Ctrl+S / Ctrl+Z / Ctrl+Y are also accepted on macOS (they have no other use in text fields).
- **No arrow key leads from the title to the text, or back.** The two are separate fields: ↑ ↓ ← → move the cursor within the one it is in and stop at either end, also with ⇧, ⌥ or ⌘ held.
  ↓ in the title used to go to the text, while nothing in the text went back; the user found that odd and asked for the two to be kept apart. Enter in the title still goes to the text.
- **Nothing done while the cursor is in the title changes the text; the same goes for a note being written.** Neither has any formatting to change, and what is selected in the text doesn’t show while the cursor is elsewhere.
  So the whole toolbar is greyed out then, as if no entry were open (`aside` in `Toolbar.tsx`, `inTitleOrNote` in `fieldHistory.ts`), and the Insert menu only says to click in the text first; the Format menu does nothing in any input.
  The toolbar used to act on the text all the same: whatever had last been selected there changed, the cursor went along, and the next character typed replaced those words.
  *Greying out isn’t enough by itself.* A click on a disabled button takes the focus out of the title too; the toolbar would be live again, and a second click would change the text. The browser sends no `mousedown` there that could prevent it, but it does send `pointerdown`.
  *What still works.* A brush in hand can be put down. Citing the whole entry and writing a note on it don’t change the text, so the menu and the shortcuts for them work from the title as well.
  *A popover closes when the cursor goes to an input outside it* (⌘N puts it in the new title, ⌘F in the find box). Otherwise its items would still act on the text.
- **Hand over focus immediately.** Pressing Enter in the title field moves focus into the body synchronously; it can’t wait until the next frame, or the keys typed right afterwards would end up in the title.
- **A title replaced by the app follows that undo step.** “Restore this version” replaces both the text and the title, as one step in the body’s undo history;
  undoing / redoing that step takes the title back and forth with it. Otherwise, after an undo the text would be the current one while the title stayed from the old version,
  and the replaced title may never have been saved and couldn’t be found anywhere else. This is done by giving the replacing transaction an extra step that doesn’t change the document
  (`TitleStep` in `EditorController`): the undo history remembers it like any other step, puts its inverse into the transaction on undo / redo,
  and `followTitle` switches the title when it sees it. “Which step” is decided by the undo history itself: matching by comparing the text was tried once,
  and it picked the wrong step when versions had the same text but different titles.
  Titles the user changes in the title field don’t count: they belong to the title field’s own undo; if the user changes the title after restoring, undoing in the body leaves it alone.
  Restoring a version identical to the current one does nothing and takes no undo step.
  After restoring, the cursor goes into the body: that step lives in the body’s undo history, so the next undo undoes it
  (if focus went back to the title field, undo would only undo the title field’s own typing, which looks like “undo doesn’t work”).
- **When what a dialog points at is gone, the dialog closes too.** A version-history or “cited by” dialog for an entry, or a delete-category dialog for a category, can’t draw anything
  once that entry / category no longer exists, yet would still block the whole page (`pruneDialog` in `store.ts`). The dialog for a link has nowhere to write then, and closes too, as it does when another entry comes on screen.
- **The three columns always fit in the window, and the two splitters never cross.** The sidebar and the entry list each have a *wanted* width
  (a preference: set by dragging the splitter on the column’s right edge; double-clicking the splitter restores the default), and the editor takes what is left.
  What is shown is the wanted widths passed through “it has to fit”: no column goes below its minimum width, and when space runs out the editor gives way first,
  then the entry list, and only then the sidebar. So whatever the preferences hold and however narrow the window gets, both splitters stay inside the window in order
  and no column disappears; the wanted widths are left alone, and the columns return to them when the window widens.
  The rule exists only in the style sheet (`.workspace` in `app.css`), so it holds on every layout pass without any script having to run; the numbers in it come from `src/shared/layout.ts`
  (`Workspace` hands them over). `tests/e2e/layout.e2e.ts` checks it in the running app, across window widths and random drags.
  The window’s minimum width (`WINDOW_MIN_WIDTH`) must leave room for the three minimum widths and for the default widths (`tests/unit/layout.test.ts`).
  While a splitter is dragged, `Splitter` only writes the width the pointer asks for into the CSS variable on the workspace element, so the column follows the pointer without React re-rendering anything.
  On release it measures how wide the column really is and stores that, so what is stored is what was on screen.
  The drag starts from the width actually shown (which may be less than the wanted one in a narrow window), or the line would jump.
  A press that turns into a drag is not a double-click: Chromium still fires `dblclick` when the second press of a quick pair ends far from where it began,
  so the splitter ignores a `dblclick` whose press moved more than a few pixels.
- **Too narrow means compact, never clipped.** The entry list can be dragged down to its minimum width and the editor shrinks with the window,
  so controls have to cope with less room than their full text needs. How much room that is depends on the language and on the system’s fonts,
  so it is measured on the spot and never hard-coded (`renderer/src/fit.ts`). `useTightWhenOverflowing` lays a row out in full, checks whether it overflows,
  and if so marks it `data-tight`, all before the frame is painted; the style sheet decides what “tight” looks like
  (above the list: “New Entry” / “Empty Trash” become square icon-only buttons, and as a last resort the sort menu gives up some width).
  It measures again when the row is resized and when what it shows changes (a language switch, entering or leaving the Trash, another sort key).
  `useFittingPlaceholder` swaps an input’s placeholder for a shorter one when the full one doesn’t fit (the search box, the find box).
  Anything that shows a user-written name must survive a long name in a narrow column: filter chips wrap onto two lines and then end in an ellipsis;
  in each row of the list the tags give way first (they get whatever the date and the category name leave over, and are hidden altogether
  once that is too little to show more than a sliver; a container query on `.row-tags`), and only then is the category name shortened.
  In the line above it, the stars give way once the title is down to three characters (`.row-stars`): all of them at once, because a row with one star cut off would show the wrong number.
  A word count that doesn’t fit is left out whole, never cut short: in the month headings, and in the total below the list.
  That total never takes a second line either, because it is as high as the status bar (`--foot-h` in `app.css`): the lines above the two must meet.
  The find bar never extends beyond the editor: its two inputs share one grid column, which narrows with the editor.
  A popover (`Popover.tsx`: entry date, tags, font, size) is aligned with its button, which in a narrow editor would push it past the editor’s edge;
  when it opens, and whenever the area around it or the popover itself changes size, it is moved back just far enough to fit
  inside the nearest ancestor that would clip it. Two details there are deliberate. A popover that sticks out for an instant lets an auto-focused field
  scroll the page sideways, so the horizontal scroll position from before it opened is put back first. And the area is watched by its border box,
  not its content box: a popover that sticks out makes a scroll bar appear and disappear again once it has been moved,
  which would count as a change of size caused by the observer itself (Chromium reports that as a “ResizeObserver loop” error).
  Zooming the page must not squeeze its text column away either. The page is scaled with CSS `zoom`, which would scale the paper’s side margins too:
  at 300% in a narrow editor the margins alone were wider than the page, leaving a text column of zero width
  (no visible title, one character per line, and the date under the title wrapping out of its pill).
  So the margins give way first (`.page` in `app.css`): they keep their usual 64 px, scaled, only while the text column still gets at least 204 px, scaled
  (what it has at 100% in the narrowest editor, so nothing changes without zoom), and shrink to no less than 16 px on screen before the text column narrows.
  In that formula percentages are the room the editor has for the page and don’t scale with the zoom, while `px` do.
  The row under the title cancels the zoom and stays at interface size; each of its items (category, entry date, each tag) is a single line
  that moves to the next row as a whole and, if even a whole row is too little for a long name, is shortened with an ellipsis.

- **What is lit in the sidebar is what the list is narrowed by.** Which pile to look at (a category, With Notes, the Trash), the tags, the stars and the entry date are independent conditions: they combine with each other and with search,
  each lights its own item, and clicking a lit item removes just that one. “All Entries” is lit only when nothing narrows the list (`isNarrowed` in `actions.ts`; the word count goes by the same rule when it offers “Current List”),
  and clicking it removes everything, the search included (`showWhole`); with nothing but a search, no item is lit. It used to stand for “any category”: it stayed lit next to a year or a tag, over a list that didn’t have all entries, and clicking it did nothing.
  A date condition always has exactly one place that is lit, even when its own row can’t be seen (`litTime` in `derive.ts`): a month inside a collapsed year, or one that no longer has any entries, lights its year;
  a custom range, or a year that no longer has any entries, lights the calendar button. A year that stands in for its month goes out when clicked, like anything else that is lit.
  Tags, stars and dates only filter what is outside the Trash: entering the Trash clears them, and choosing one there leaves it. With a tag carried in, a Trash full of entries said it was empty.
  `setNav`, `toggleTagFilter`, `toggleStarFilter` and `setTimeSel` see to that rather than the buttons, so a custom range leaves the Trash when it is applied, not when its dialog opens. A search does work inside the Trash;
  “Empty Trash” therefore goes by what is in the Trash, not by what is listed.
  “Clear All” above the list removes what that row shows: category, tags, stars, date and search. With Notes and the Trash aren’t shown there, and stay.

- **A tag is ticked against the tags the entry has by then, one change at a time.** The main process is given an entry’s whole list of tags, so `setTag` (`actions.ts`) queues the changes:
  the second of two quick clicks waits for the answer to the first and starts from it, instead of from what the screen still showed, which would undo the first.
- **Stars are metadata like the tags, except that they are a judgement.** An entry has none to three (`ArticleMeta.stars`; the control is `StarPicker` in `Stars.tsx`, in the row under the title), and giving some doesn’t count as modifying it.
  A new entry always starts without any, even when the list is filtered by three stars; that filter is dropped instead, so that the new entry can be seen. (With a tag filter it is the other way round: the new entry gets the tag.)
  Several numbers selected in the sidebar mean any of them, since an entry has only one; there is nothing to switch between as there is for tags.
  Clicking the star that is already the last one lit removes them all. The second click of a double-click doesn’t count, or the stars just given would be gone again,
  and pressing the mouse button there doesn’t take the focus out of the text.
  A star looks the same everywhere (`Star` in `Stars.tsx`): a regular one with straight edges and sharp points, as in Lightroom Classic, instead of the plump, rounded one of the icon set.
  One that is lit is pure black, in the dark interface pure white; one that isn’t is the same shape in the same color, only faint. Its horizontal edge lies on a whole pixel, or it would be blurred.

- **With no selection, formatting changes only what is typed next; a formatting command that changes nothing leaves no trace.**
  Bold / italic / underline / strikethrough and font / size at the cursor only change the format of the text typed next
  (ProseMirror’s stored marks, which is also what the toolbar shows): the document isn’t touched, so there is no undo step and nothing to sync.
  Clear Formatting at the cursor empties that format and puts the paragraph back to the default alignment; only the latter can change the document.
  With a selection, a command that wouldn’t change anything (the alignment the paragraphs already have, “default” size on text that has no size)
  adds no step either; otherwise the next Undo would appear to do nothing.
  Three of TipTap’s own commands don’t keep to this, and `editor/extensions.ts` replaces them; the toolbar, the menu and the editor’s own shortcuts (⌘B…) all end up there.
  `unsetMark` at a cursor inside text that has the mark puts an empty step into the transaction, which also drops whatever else was waiting to be typed
  (an italic just switched on, a size just chosen): `CursorMarks`. `setTextAlign` rewrites every paragraph even when its alignment stays the same:
  `AlignExtension`, which also carries the waiting format across the change, as Word does. `setMark` on `textStyle` looks at the neighbouring text
  for the other attribute, and leaves marks with nothing in them when a value is set back to default: `setFont`.
  A `textStyle` mark always carries a font or a size. `setFont` removes the mark when both are back to default, and a pasted `<span>` counts
  only if it really has a font family or an absolute font size (not when it has only letter spacing, say).

- **Plugins that edit after an edit must not work against each other, nor change anything behind an undo.** `appendTransaction` lets a plugin follow up on a change, and ProseMirror keeps asking all of them until none has anything to add.
  TipTap’s `clearDocument` plugin uses it so that selecting all the text and deleting it leaves an ordinary empty paragraph, not an empty bullet. But it only looks at “all the text was selected before, and there is no text now”,
  which also holds when two empty paragraphs are centered or made into a list: it undid that on the spot. Worse, it took away the alignment, `alignPlugin` put one back, and the two never stopped, which froze the page.
  It also holds when an undo leads back to an empty list. The history records what a plugin adds after an undo only for redo, so the older steps no longer fitted the document, and the next undo threw an error.
  `ClearOnDelete` (`editor/extensions.ts`) leaves the plugin only real deletions: changes after which just a cursor is left, and which aren’t an undo or redo.
  TipTap’s `delete` extension is turned off: it only announces deletions, which nothing here listens to, and compares every change with every other for that. Undoing a replacement in twenty thousand places froze the app.
  `undo.test.ts` checks at random that undo and redo lead back to exactly what was there, and in the interface tests a hundred follow-ups in a row are an error (`headless-tiptap.ts`).

- **Enter over a selection that spans several blocks leaves what remains on either side where it was.** The selected text goes; what is left of the first block and of the last one keep their own level and alignment (and a bulleted and a numbered list stay two lists),
  with the cursor at the start of the latter. Chats already treated a selection across two people’s messages this way. If nothing is left after the selection, a new line, in a list a new item, starts after what is left before it;
  if nothing is left before it either and these are list items, one empty item stays in their place, at its level. An item whose parent was selected away keeps its level under an empty item, as when an object is put into a list.
  With everything selected, Enter leaves one empty line, like deleting. That has two forms: Select All selects the document; dragging over it all selects its text from first to last. Text that begins inside an object doesn’t count: selecting from the caption of an image at the very top doesn’t select the image, so it must stay.
  TipTap’s `splitBlock` deletes the selection, which joins the two ends into one paragraph, and then splits that paragraph. In a list it doesn’t split the item, so the second half had no bullet of its own;
  when whole items were selected, the deletion took the paragraph and the item away with the text, and Enter did nothing, threw an error, or split the list around it in two (a numbered one started again from 1); after Select All there is nowhere to split.
  `EnterOverBlocks` (`editor/extensions.ts`) therefore never joins what is left of the two: it deletes up to the last block and, separately, the selected start of that block. Enter at a cursor, or with a selection inside one paragraph, is still TipTap’s, or that of the object it is in.
  Lifting such an orphaned item instead of giving it an empty parent isn’t an option there: `liftListItem` maps a position through every step already in the transaction, so after another edit in the same one it can join the wrong items.

- **Tab in a list only indents; it never types a tab character there.** Outside lists Tab types one, so that the focus doesn’t leave the text (`ExtraKeys` in `editor/extensions.ts`).
  That handler comes last, after the list’s own, which declines whenever it can’t indent: in the first item, when the selection reaches out of the list (⇧↓ over the last item ends in the paragraph below), or when the selected items are on different levels.
  The tab character was then typed over whatever was selected, and those words were gone. So when either end of the selection is in a list item, the handler does nothing, and still counts the key as handled. Nor does it when an object or a horizontal line is selected: a tab character took the place of the image.
  Which items the list commands act on is left to TipTap (see the format painter below, and item 9 of `docs/OPEN_ISSUES.md`): this only keeps our own fallback out of lists.
  `format.test.ts` covers it for every such kind of selection, `editing.e2e.ts` with the real keys.

- **Select All always selects the text, unless the focus is in an input or a dialog is open; and the editor does the selecting, not the browser.** ⌘A, the Edit menu and the right-click menu all come to `selectAll` in `actions.ts`.
  In an input or a dialog it runs the browser’s own command, which knows how to select a whole date field, or the old version in the history preview. Otherwise the editor selects the entry and takes the focus, wherever that was, so that typing and Backspace act on what is highlighted.
  The menu items used to be Electron’s `selectAll` role. Then the browser selects and the editor has to find out what, from what the page is told, and that is wrong at objects: with an image first or last in the text everything looked selected, but `getSelection()` gave a mere cursor,
  so Backspace did nothing; with a table or a chat first the selection began inside it, and deleting left an empty one behind. With the focus outside the text the browser selected the whole window, down to the labels of the inputs, or nothing at all.
  The role had one thing that must not get lost: the system’s Open and Save panels are not windows of the app, but ⌘A in them comes from the app’s menu too. So when no window of the app is in front, `menu.ts` passes the standard action (`selectAll:`) on to whatever is.
  In a read-only entry the editor can’t take the focus, and then it doesn’t mark its selection on the page either; `controller.selectAll` does that for it (for the mouse, see the next item). The focus stays where it was, so after copying an entry the arrow keys still go through the list.
  *Copy, cut and paste* are sent by the browser to the place on the page where the selection begins. When there is an image at both ends it can’t name one and sends them to `<body>`, so nothing happened and the clipboard kept its old content. `ClipboardFromBody` (`editor/extensions.ts`) passes them on to the editor.
  *Typing with an input method over it.* A letter key replaces the selection through the editor, but a composition is written into the page by the browser, and the browser can’t replace objects: they stayed, with the new text next to them and sometimes the pinyin as well.
  So when a composition starts with everything selected and there is an object in the text, `ComposeOverAll` (`editor/extensions.ts`) first clears it down to its first paragraph, whose formatting the typed text then has. Without objects the browser’s replacing comes to the same and is left alone.
  A selection over several paragraphs or list items is cleared before the composition as well, down to the paragraph it begins in, which is what a letter key does. ProseMirror clears it too, but with the command behind Backspace: that removes a list which is selected from end to end,
  and the composition then went into whatever came next: a table cell, a caption, or the place of a horizontal line.

- **The browser may change the page by itself only within one paragraph.** Most input goes through the editor’s own key handling. The emoji panel, dictation, Writing Tools and ⌃K don’t: the browser edits the page, and ProseMirror reads the result back.
  The browser knows nothing about the structure of an object. When the selection reached from a table cell, a message or a caption into the next block, it tore the object in two, or left something that isn’t a valid document, so that the entry opened read-only the next time.
  `NativeEdits` (`editor/extensions.ts`) looks at the range each `beforeinput` is about to change. If it is within one paragraph, the browser goes ahead; otherwise the editor does the same edit itself. Input methods can’t be stopped like that, which is why `ComposeOverAll` clears the selection beforehand.
  *Dragging text out of the entry, into the title or a search field, copies it.* The browser would delete it from the text (`deleteByDrag`), although nothing done in those fields may change the text. Dragging within the text is ProseMirror’s own business and doesn’t come this way.

- **Dragging from text that is already selected selects anew; only after a short hold does it move that text.** The browser decides which of the two it is: if the button was held for 0.15 s before the pointer moved (macOS), it starts dragging and sends `dragstart`.
  ProseMirror (1.43) expects to drag whenever the button goes down on selected text, and doesn’t note where that was. When it turns out to be the other case, all it does is put a cursor under the pointer, so nothing was selected in the end.
  `DragFromSelected` (`editor/extensions.ts`) therefore comes after it and extends the selection from the place that was pressed. It lets the first movement pass, because the browser decides right after it, and goes by whether the pressed place is selected:
  after a hold and a quick flick it would drag away the few characters just selected. With ⇧ held ProseMirror does know the anchor, and a press on an image always drags the image; neither is touched.
  *A double-click where there is no word*, on an image or in the blank space beside it, made ProseMirror select one anyway: a cursor that isn’t in any text. The image was no longer selected, and Backspace or the next character went into the paragraph above.
  `figurePlugin` refuses such a selection (`filterTransaction`). That happens when the button goes down, so the frame and the handles of the image don’t even flicker.
  *In read-only text* (an entry in the Trash, the history preview) ProseMirror doesn’t let the browser select with the mouse either, but it marks its own selection on the page only if the page’s selection is already in the text. So nothing was highlighted, and a right-click on the selected words lost the selection.
  After a press, `SelectReadOnly` (`editor/extensions.ts`) puts the page’s selection into the text and has ProseMirror mark its own. It waits until ProseMirror is done with the press, because ProseMirror looks at the page’s selection to tell whether the press is on selected text, which may then be dragged away.
  *Upgrading `prosemirror-view`* from 1.43.0 was tried on 2026-12-30 and put off. 1.44.3 deals with all three (1.43.1 only with dragging in read-only text), although it selects from where the pointer has moved 8 pixels away, not from where it was pressed.
  But in 1.44.3 and still in 1.46.0, what is typed with an input method right before a citation ends up after it, and Select All and copy in a read-only entry leaves out an image at the beginning; from 1.44.4 on, it also needs a newer `prosemirror-transform`, which can bring a newer `prosemirror-model` along.
  `citation.e2e.ts`, `figures.e2e.ts` and `editing.e2e.ts` fail on these. After an upgrade, check whether the app still needs its own three.

- **Seven fonts come with the app; every other font is whatever the computer has.** A document stores a `font-family` value (a list of font names, tried in order), never a font,
  so text set in a font the computer lacks is drawn in the next name on the list, and the same entry looks different from one computer to the next.
  The app can’t fetch a font when one is needed (no network), so the only way to make an entry look the same everywhere is to carry the fonts.
  The fonts under Built-in Fonts in the font menu (`BUNDLED_FONTS` in `editor/fonts.ts`) have their font files inside the app: Songti is Noto Serif SC, Heiti is Noto Sans SC,
  Kaiti is LXGW WenKai, Fangsong is Zhuque Fangsong, and there is Source Code Pro. The Chinese ones are called by the kind of typeface, as in Word, not by the fonts’ own names
  (About and the README say which fonts they are). The fonts the computer has are the other group (`LOCAL_FONTS`, shown only when installed, and “all fonts on this computer” from `queryLocalFonts()`).
  Times New Roman and Arial may not be redistributed, so those two items name the computer’s own copy first and a bundled font with the same letter widths second
  (Tinos, Arimo: lines break in the same places). None of the three Latin fonts has Chinese characters; their values name the bundled Songti or Heiti next,
  so the Chinese in such text is the same everywhere as well.
  The files come from npm packages (devDependencies with locked versions, imported in `styles/fonts.ts`); nothing is fetched at run time, and the font files are not in the repository.
  Chromium loads them as web fonts from the app’s own files, and only the pieces in use: the large Chinese fonts are cut into about a hundred slices each.
  `bundledFontStyles` in `electron.vite.config.mts` rewrites the packages’ style sheets on the way in: the family is the font’s real name (that is what documents store,
  not the “… Variable” the package calls it), nothing else stands in while a font is being read (`font-display: block`), and only the woff2 copy is taken.
  All seven are under the SIL Open Font License, which requires the copyright notices and the license text to travel with every copy:
  `build/FONT-LICENSES.txt`, packaged into the app’s resources. `tests/renderer/fonts.test.ts` checks the menu, the imported packages and that file against each other.
- **A color is a name, and there are only seven.** The color of the text and the highlight behind it are two marks (`editor/color.ts`), each with the name of one color; without the mark it is the default, black or none.
  There is one of each typical color, no shades and no color picker, so the whole menu is two short rows behind one toolbar button, whose A is drawn like the text at the cursor.
  *Why a name.* No single value is readable on both white and dark paper, so what is drawn is worked out in the style sheet, by one rule for all colors (`.jp-color`, `.jp-highlight` in `app.css`):
  in dark mode the text keeps its hue and becomes lighter, and a highlight is always some of the color mixed into the color of the page. They are marks of their own instead of attributes of `textStyle`, because an older version opens an entry
  with a mark it doesn’t know read-only, but drops an attribute it doesn’t know without a word (section 4 of `FILE_FORMAT.md`).
  *Where they go.* Outside bold, underline and strikethrough, so that the lines have the color of the text; inside `textStyle`, so that a highlight is as high as the text is large.
  *Drawing a highlight.* The background of an inline element is as high as its font says. With some fonts that is less than a line, and a highlight over several lines gets white stripes; with others it is more, and each line cuts off the descenders of the one above.
  So the highlight is a band slightly higher than a line whatever the font (exactly a line isn’t enough: a font that sits higher or lower than the default one makes the lines a little further apart),
  and the text in it is positioned, which draws all of it above all the bands. `.jp-doc` is a stacking context of its own (`isolation`) so that this order stays inside the text.
  *Copying.* The element also states the color as it is on white paper, for Word and the like. In the other direction, when pasting with formatting, a color becomes the closest of the seven (`nearestColor`).
  Near-black text and near-white backgrounds don’t count as colors, nor the reverse: copied from a browser, every piece of text states both, whether anybody chose them or not.
  A link on a web page comes in as words only, so its color, which is just what links look like, is left out as well: blue words that can’t be opened would be misleading.
  *Citations* keep the color of a link in colored text too, or nobody could tell that they can be clicked. The words of a link do take a color; the line below them keeps the link’s.
- **The format painter is a mode, and it never paints something the user didn’t select with it.** The rules for what is picked up and what is painted
  are at the top of `editor/painter.ts`; they follow Word (text formatting always, the paragraph’s alignment only when whole paragraphs are involved,
  a click paints the word under the cursor), except that lists are not carried: here a list is document structure, not a paragraph property.
  A paragraph in which nothing is selected doesn’t count, even with one end of the selection in it (`selectedBlocks` in `editor/blocks.ts`): after ⇧↓, or a drag to the start of the next line,
  the selection ends in the next paragraph, while what the user sees selected is the one before it. A paragraph counts as selected whole when all of its text is,
  even if a manual line break at its end isn’t. The alignment buttons and Clear Formatting ask the same function which paragraphs are selected (`alignTargets` in `extensions.ts`,
  which also decides which button is lit), so the three can’t disagree; when nothing but the break between two paragraphs is selected, the buttons act on the paragraph before it.
  The list commands (bullets, numbering, indenting) don’t: they are TipTap’s own and go by where the two ends of the selection are. That was kept on purpose (2026-12-30):
  following this rule there would mean narrowing the selection before handing it to the library and putting it back afterwards, a layer of our own that depends on how its commands call one another, for results that are only laid out differently.
  The picked-up format and “the brush is in hand” live in `EditorController`, not in the editor state: editor states are stashed per entry,
  so a brush kept there would come back in hand whenever an old entry was reopened. Kept in the controller, the brush just stays in hand across entries
  (that is how a format is carried from one entry to another) and is dropped when the session is replaced (`reset`).
  Painting is an ordinary edit: it goes through `canEdit`, is an undo step of its own, and when nothing would change, no transaction is dispatched at all
  (no undo step, no sync, no “unsaved” marker).
  The mouse gesture is a press in the body and its release. ProseMirror tracks the drag itself and settles the selection in its own `mouseup` listener
  on the document, so the painter waits on `window`, where the same event arrives afterwards and the selection is final.
  A press with the brush always starts a new selection. On text that is already selected, ProseMirror would get ready to drag that text away instead, so the painter drops the selection first;
  otherwise a paragraph couldn’t be painted from a sample at its own beginning. Pressing beside an object and dragging still moves the object (`dragstart`), which is not a stroke; a release that never arrives (the button was let go outside the window)
  is settled by the next mouse move without a button, exactly as ProseMirror ends the drag. The entry on screen at the release must be the one that was on screen
  at the press (a switch of entries can land in between): otherwise the selection wasn’t made with the brush, and nothing is painted.
  A click without a selection paints the word the cursor touches, found the same way ProseMirror finds the word for a double-click (`Intl.Segmenter`).
  The clicks of a double or triple click are one stroke, and it paints what the last click selected: a word (part of a paragraph, so the alignment stays) or the whole paragraph.
  Each press first takes back what the click before it painted (`painterPress`): painting moves the text, above all when the alignment changes,
  so the second click would otherwise select, and paint, whichever word is under the pointer by then. A one-shot brush is put down when the first click is released;
  the clicks that follow still belong to its stroke.
  Taking back is not an undo. The editor state from before that click is put back as a whole, history included (`takeBack`): an undo would leave a redo step behind,
  and when the next click changes nothing (the double-clicked word already looked like the sample), Redo would light up for a change nobody made.
  Only when something other than the document has changed in between (an image still being placed, say) is that state not ours to put back, and the click is undone instead.
  Whether a press continues the one before it is counted the way ProseMirror counts it (within half a second and 10 pixels; `last` in `painterPlugin`), not read from `event.detail`:
  that follows the system’s double-click speed, and with another setting the editor would select a word while the painter still saw two separate clicks.
  A stroke that was dragged is complete in itself: a press at its starting point right after it counts from one again, even though ProseMirror takes it for a double-click, so what was just painted isn’t taken back.
  Esc puts the brush down from anywhere: the listener sits on `window` in the bubble phase, behind everything else that uses Esc
  (popovers, the find bar and the search box stop propagation; with a dialog open it stands aside). It can’t treat `defaultPrevented` as “already used”:
  ProseMirror prevents the default of every Esc typed in the body.
  The toolbar button stays enabled while the brush is in hand, even over a read-only entry, so that it can always be put down;
  there the pointer isn’t a brush and a press isn’t a stroke, so a one-shot brush isn’t used up on text it can’t paint.
- **Pasting puts in the words, as if they had been typed there; the original formatting is one click away.** The rules are at the top of `editor/paste.ts`.
  Font, size, bold and so on are what typing at the cursor would use (including a format that was just switched on and hasn’t been typed with yet), and every line becomes a paragraph aligned like the one it lands in, or an item when it lands in a list.
  Images, tables, chats, horizontal lines, citations and links copied in the app are content, not formatting: they come along, and an object keeps what is inside it.
  *Which text.* From another application it is the clipboard’s own plain text, not the HTML with its formatting stripped. The two can differ (a copied link may be a title in one and the address in the other), and this way both can be had.
  Only the empty lines are taken from the HTML (`linesOf`): browsers write an empty line between any two paragraphs of the plain text, and three where the page really has one. The two versions are matched line by line from the top, since the same line may come several times, like a chorus.
  *What a `<br>` stands for* is decided the way it looks on the page (`lineBreak`): alone on its line it is an empty line, at the end of a paragraph it is nothing, anywhere else it breaks the line. Web pages write empty lines in many ways (Gmail, Google Docs, VS Code and WeChat articles each have their own),
  and ProseMirror by itself drops some of them and doubles others. This applies to dropping as well, and so does splitting plain text into lines.
  *A table is first made to fit* (`fitTables`), whoever wrote the HTML: pages that use the same kind of editor mark it the way this app does. A cell here holds paragraphs only. Where ProseMirror meets something else in a cell (another table, as in every e-mail layout, a list, a line) or a `<caption>`, it closes the table right there,
  and the rest of the row arrives as loose pieces: the table came apart, following text became a caption, and on the way into a caption or a message some words were dropped, while the plain-text paste looked complete.
  So a caption becomes a paragraph before its table; a table of one cell that only wraps another table is replaced by what is in it; and in the other cells a nested table becomes a paragraph per row (or keeps the paragraphs its cells have), a list a paragraph per item.
  As a second line of defence `paragraphsIn` keeps text that arrives without a paragraph around it. `paste.e2e.ts` pastes and drops randomly built pages everywhere and checks that every word is there, once and in order, and that the objects already there are still whole.
  *Style sheets that come along* are written into the elements (`applyStyleSheets`), because the CSP keeps them from taking effect here, and that is where Apple’s applications and Excel put nearly all formatting.
  What was copied in this app is recognized (`isOurs`) and just loses its formatting, since its plain text has neither the objects nor the citations.
  *Both results are worked out at the moment of pasting*, from the state before it. The plain one is carried out; the other is kept in `EditorController` (`pasted`) as the editor state it would have led to.
  The two buttons below the cursor (`components/PasteOptions.tsx`) switch between them by replacing the part of the document that differs (`turnInto`), each time as an undo step of its own. The clipboard isn’t read again: it may hold something else by then.
  The buttons appear only when the two results differ, and go away with the next edit, cursor movement or switch of entries, because the kept state wouldn’t fit any more.
  *Working out a paste without carrying it out* (`put`): the plugins that handle special pastes (cells into a table, messages into a chat, objects) are asked in their usual order, but with a stand-in for the view that has only `state` and `dispatch`.
  The clipboard they see is empty, or TipTap would look there itself and turn lines like “1. …”, “2. …” into a numbered list wherever the cursor is, which would also split an object in two.
  *The buttons float over the page* instead of being part of the text: an extra element next to the cursor gets in the way of input methods. They are placed by the cursor’s position on screen, and again whenever the text or the editor changes size.
  *While an input method is composing*, the editor must not touch the text, or the composition breaks; ProseMirror therefore leaves such a paste to the browser. The browser still does it, but it is handed the plain text only, also of what was copied in the app
  (left to itself it inserts the clipboard’s HTML), and there are no buttons. The text is first fitted to where it lands (`fitPasted`). A caption, a message and a name can’t hold paragraphs: given some, the browser tears the container open, and what stood after the cursor was gone.
  Their lines are joined by newline characters, which the editor reads as line breaks; a `<br>` at the end of such a container is moved out of it by the browser, and those lines were gone as well.
  Dropping isn’t pasting: dragging moves something to another place, so it keeps its formatting.
- **A link is a mark that holds an address, and only the user makes one.** Its rules are at the top of `editor/link.ts`. The words it shows are ordinary text of the entry, so writing, formatting, search, the word count
  and notes work in them without special cases. They may be the address itself, or whatever the user calls it.
  *Nothing is recognized.* An address that is typed or pasted stays text, and a link on a web page comes in as its words, even with the original formatting: that was the user’s decision.
  So the parse rule accepts only what the app wrote itself (`data-jp-link`).
  *Content, not formatting.* For TipTap every mark is formatting. Clearing (`clearable: false`), the painter and pasting as plain text are therefore each told to leave a link where it is (`reformat`), and words replaced inside one stay in it (`replaceText`).
  Many commands take the format of what is typed next from the text beside the cursor: splitting a paragraph, going to the next message of a chat, painting an empty spot. Whether that will be in a link is decided in one place instead,
  by where the cursor is (`appendTransaction` in `linkPlugin`).
  *Typing next to one.* What is typed right before or after a link isn’t in it (the mark isn’t `inclusive`). Neither is what replaces its last few characters: keeping that in would take a hidden “still inside” state, without which the first character would be in the link and the second one not.
  Two things here matter only with an input method. During a composition ProseMirror reads the paragraph back from the page, so the element on the page must be one the parse rule knows; otherwise typing in front of a link that begins a paragraph made the link disappear.
  And when a selection that begins before a link and ends inside it is replaced, the browser puts the composition inside the link, dressed in the color of the text before it. Taking it out again breaks the composition and leaves its first letter behind,
  so the plugin deletes such a selection itself before the composition starts, as `ComposeOverAll` does.
  *On the page* a link is a `<span>`: around a real `<a>` the browser has editing and dragging rules of its own. The clipboard gets an `<a>`, which other applications understand.
  *Opening one* takes ⌘ and a click, as in Word, because a plain click puts the cursor there. It works in read-only entries and in the version history as well. The interface only passes the address on; the main process checks it and hands it to the system (section 8).
  *Writing one* (`LinkDialog`). Where it goes is kept as a bookmark that moves with the text while the dialog is open, since an image inserted earlier may arrive just then. Selected words become the link and keep their formatting.
  Afterwards the cursor is behind the link, and the focus goes back into the text at once (`submitLink`): one frame later, the first thing typed with an input method would already have gone to the wrong place.
  *The right-click menu* means the link under the pointer, however much is selected (`linkMenu`). Remove Link applies to every link in the selection.
- **A citation is a character that knows who it points at, and citing never touches the cited entry.** A citation (`editor/citation.ts`) is an inline atom node
  in the citing entry’s text: it travels with the text, takes its font and size, and is copied, deleted and undone like a character. It stores who is cited
  (the entry’s id and, for a passage, the passage’s text plus a few characters of context) and how to display it (date, title or both; in parentheses or not),
  never the displayed words: those are looked up from the cited entry’s current title and date every time (`citeLabel` in `shared/cite.ts`), in the interface language.
  The author is always the same person, so unlike an academic citation there is no author to print; the date takes that place.
  Since the label depends on *other* entries, the editor can’t know when to redraw it: the interface calls `refreshCitations()` whenever the entry list changes,
  and `relabel()` does on a language switch.
  Citing a passage leaves no anchor in the cited entry. An anchor would be a modification: citing an old diary entry would mark it changed and add a version to its history,
  and entries in the Trash couldn’t be cited at all. Instead the passage is found again by its text when the citation is followed (`locate`; among identical sentences the recorded context decides);
  if it has been rewritten since, the jump still lands in the entry and says so.
  In plain text a citation is one placeholder character (`LEAF_PLACEHOLDER`): it adds nothing to the word count, isn’t found by search and leaves a gap in excerpts,
  because the words it shows are not this entry’s own. It is content nevertheless (see blank drafts in section 3).
  The recorded passage is text from *another* entry, so it must not ride along when the user copies text that contains a citation: hidden in an attribute,
  it would be pasted into whatever application comes next. The clipboard HTML therefore carries who is cited, how it is displayed and the visible words,
  but for the passage only a ticket; the passage itself stays in this window’s memory (`carry` / `claim`) and is handed back when the citation is pasted here
  (cutting and pasting a paragraph keeps its citations intact). Pasted where the ticket means nothing (another window, or after a restart), it is a citation of the whole entry.
  The tickets are thrown away together with the copied citation (`reset`): otherwise closing one file and opening another in the same window would let a paste carry the first file’s text into the second.
  *Making one* is a copy and a paste: “Copy as Citation” remembers the entry on screen, with the selected passage if there is one, in `EditorController`
  (like the picked-up format of the painter: not in the editor state, so it survives switching entries, and not on the system clipboard, where it would overwrite what the user copied);
  “Paste Citation” inserts it at the cursor as one undo step, and can be repeated. It is dropped when the session is replaced (`reset`) or the entry it points at ceases to exist (`forget`),
  so a citation is never created to something already gone. Copying only looks, so read-only entries can be cited; pasting and restyling go through `canEdit`.
  The display style chosen in the menu applies to the citations the selection touches and is remembered as the default for new ones (`citeShow` / `citeParen` in the preferences);
  a choice that changes nothing adds no undo step.
  *Following one* is a switch of entries like any other. A plain click (`handleClickOn`; modifier-clicks stay selection gestures, and with the brush in hand over an editable entry the click paints)
  calls `actions.followCitation`, which goes through `selectArticle`: the screen stays on the citing entry until the content has arrived, and only when the cited entry is actually on screen
  is the passage marked and the place we came from pushed onto `store.citeTrail`; a jump overtaken by something else leaves no trace.
  Marking is a decoration plus a cursor move, with `addToHistory: false`: it is not an edit, so nothing is synced and neither entry becomes “unsaved”. The passage isn’t selected,
  only marked, so that a stray keystroke can’t replace it; the mark stays until the text changes or the entry is left
  (clearing it on any selection change would wipe it on the second click of a habitual double-click).
  The scroll that brings the passage into view must win over the “restore the last scroll position” that `open` schedules for the next frame; both go through `scrollTo`, where the later request replaces the earlier.
  If the cited entry isn’t in what the list currently shows (another category, the Trash, a filter or a search), the list switches to a view that shows it, as it does for unsynced entries.
  *Coming back*: the trail is a stack of (entry, position after the citation). “Back” (the strip under the toolbar, ⌘[) pops it, returns to that entry and puts the cursor back behind the citation.
  Arriving at the top entry of the trail by hand also pops it; entries that cease to exist are removed from it, and it is emptied when the session’s content is replaced
  (the positions would no longer mean anything). It belongs to the session on screen and is never stored.
  In the version-history preview citations are displayed but not clickable (`createExtensions` gets no `follow` there).
- **Who cites an entry is worked out, never recorded.** A citation is only in the citing entry’s text, so “cited by” has to be read backwards from the texts. The file holds no list of it: a list could get out of step, the texts can’t.
  `Content.cites` (`vault.ts`) finds the entries a text cites the first time it is asked, and every entry’s metadata carries the result (`ArticleMeta.cites`). Opening a file therefore looks into every text once: about 80 ms for ten thousand entries,
  since a text without the word `"citation"` isn’t parsed. A text that can’t be read counts as citing nothing; it must not keep the whole file from opening.
  Everything else is counted in the interface from that metadata (`cited.ts`), so it follows an edit, a move to the Trash or a discard at once, saved or not.
  *What is counted* is entries, as Google Scholar counts papers: one that cites another five times counts once, one that cites itself doesn’t count, and the year is that of the citing entry’s own date.
  Entries in the Trash don’t count and aren’t ranked, because the entry list, the sidebar and the statistics treat them as gone too until they are restored.
  *Where* an entry is cited is looked up each time its list is opened (`getCitePlaces`; `citePlaces` in `shared/cite.ts`): the line around each citation, with the other citations in it written out as they are on the page.
  `openCited` fetches that before it opens the dialog, which therefore appears complete instead of growing a moment later.
  The list and the editor count the citations in a text in the same order, so the third one in the list is the third one on the page (`showCitation`).
  *Going there and back* is the road that following a citation takes: `openFromCited` goes through `arriveAt` and pushes onto `store.citeTrail`. Only the place to return to is the list itself (`CiteLeap.cited`: whose list, the chosen year, the row), so “Back” opens it again at that row.
  If the entry that was on screen is gone by then (a blank draft disappears when it is left), “Back” leads to the entry the list is about.
  *The chart* has a bar for every year from the first to the current one, empty years included, so that a pause can be seen. An entry date can be any year, so a gap of more than twelve is cut short (`citedByYear`).
  Before an entry is deleted permanently, the prompt says how many entries still cite it.
- **A note is a reading of the text, not a change to it, so nothing about it is in the document.** Notes (批注) are what the user writes when rereading an old entry: what they think of a passage now, and when.
  They are not review comments: there is nothing to accept or reject, the same passage can be annotated again and again over the years, and no note replaces an earlier one.
  Where they are and how they follow the text is `editor/notes.ts` (its header lists the rules), writing and syncing them is `EditorController`, and what one looks like is `components/Notes.tsx`.
  An anchor in the text (a mark, as editors usually do it) would make every note a modification: a new modification time and another version for an entry written years ago,
  and the word count, search, the clipboard and undo would each have to be taught to ignore it. So a note keeps a description of its passage instead (`NotePassage`: its words, a few characters of context, its place in the plain text),
  and the state of an editor plugin holds the list, with the range of each passage in the document.
  *Following an edit* (`follow`). As long as something of the passage is left, the note stays on that; the range is mapped through every step of the transaction (`mapRange`),
  and a passage that was replaced as a whole counts as gone, because the new words are not what the note was about. Its notes are then shown after the text, with the passage as it was at its fullest
  (`whole`: after deleting a sentence letter by letter, that is the sentence and not its last letter).
  *Coming back* (`cameBack`). A passage that is gone may return: cut and pasted elsewhere, dragged, or with an earlier version of the entry. Only text that the edit itself puts in can be it.
  The same words somewhere else were there before and are another place: in a diary that repeats a format every day (“Mood: good”), a note would otherwise jump to another day, and a note on the wrong words is worse than one at the end.
  A pasted or dropped piece that is exactly the one the passage disappeared with (`cut`) settles it, even for a single word. Otherwise the words must match and the context recorded with them too, or the passage must be long enough to speak for itself (`findAgain`).
  In plain text every image looks the same, so images and citations are compared by what they point to (`Piece.leaves`). That isn’t stored in the file: for a note that was read from a file with its image already gone, nothing is ever taken to be that image.
  *Undo* has to put notes back exactly, and mapping can’t: a deleted range is gone from the mapping. So whenever an edit changes the words of some note’s passage, or takes it away and puts it back elsewhere (dragging), the document and all places before it are remembered (`Waypoint`), and undo or redo that passes through such a document takes the places from there.
  It is the document that is matched, not the undo step, because the undo history decides by itself which edits make up one step; and with it, how many steps could be undone at that point (`Waypoint.depth`).
  The document alone can’t tell which time it was: cut the first “甲乙” of “甲乙甲乙” and paste it at the end, and the text is what it was, with the note on the other pair. Undoing back to the beginning took the places from there, as did undoing anything typed afterwards.
  What was remembered on steps that were undone and then replaced by a new edit goes with them: those documents can’t be reached any more, and one of them may look just like a later one.
  And a passage that isn’t in a remembered document doesn’t come back with text that the undo put there on its way to that document (`put` counts from that step on): the same words with the same text after them may be another place.
  The notes need the history’s new state for that, so `UndoRedo` is listed after `Notes` in `createExtensions` (TipTap runs later extensions first).
  Only places are taken back; the words of a note are never touched by undo in the text.
  *Drawing.* Notes on a passage stand below the paragraph it ends in (inside the list item in a list, below the whole object for an image, a table or a chat), notes on the entry and those whose passage is gone after the text.
  The first kind is a widget decoration per passage: the plugin only reserves an element (`noteElement`), and React draws into it through a portal, so a note is an ordinary component although it sits in the middle of the editor.
  The widget stops every event (`stopEvent`) and is skipped by the cursor, by a selection across it and by the clipboard.
  Notes on the last paragraph look the same but are drawn outside the editor, right after it (`NoteGroup.inside`): with something at its very end that can’t hold a cursor, Chromium no longer finds the way to the end of the text (⌘↓ does nothing, ⇧↓ selects backwards).
  Notes on overlapping passages in the same paragraph would be impossible to tell apart, so there each group says what it is about.
  *Writing* has no submit button, because a note that is lost for want of a click is the one thing that must not happen: what is typed syncs like the text, and leaving the input finishes the note.
  A new one left empty disappears without a trace; an old one that was emptied is put back first, and then the user is asked whether to delete it. Until then it is not gone for the main process either (`writtenNote`):
  a save or a crash at that moment keeps the old words. A new note counts as an old one as soon as a save has written it to the file (`keepNote`). Deleting always asks, since notes have no versions and no undo.
  The input is taken away only once the mouse button is up (`afterRelease.ts`): when it disappears on the press, everything below moves up and the click that caused it misses its target.
  Whatever was selected in the text is collapsed to its end; otherwise the first key typed after coming back would replace the whole passage, or, after Select All, the whole entry.
  *What is counted.* A note changes neither `words` nor any version, and has its own numbers (`noteCount`, `noteWords`). “By day written” does count it, on the day it was written: that chart answers how much one wrote that day, and that includes notes.
  *Search* covers notes in both places with the same rules, and Find goes through them in the order they are on the page (`computeMatches`). This is why the `Notes` extension is listed after `Find` in `createExtensions`:
  TipTap runs later extensions first, and Find needs the state of the notes for the same transaction. Replace never touches a note.
  *Hiding them* (`showNotes`, a preference of this computer) leaves only the original text; Find then doesn’t see them either. Writing a note, or opening a search result that is in a note, shows them again.
- **The list and the entry look for the same words.** Search across entries (main process) and Find in the entry share one matching rule (`src/shared/search.ts`), so the third hit in the list is the third one on the page.
  That holds only while both are given the same query. Both inputs stop at `MAX_QUERY_LENGTH` characters, never in the middle of an emoji; a longer query, which only code could put there, finds nothing in either place (`compileQuery`).
  The main process used to search for the first 500 characters of whatever came: an entry that merely began the same way was listed, and opening it found nothing. And a query of tens of thousands of characters can’t be compiled at all,
  which left the previous matches in place for Replace All. `FindBar` now searches before it shows the new query, so that the two can’t drift apart whatever goes wrong.
- **Words are counted by one rule, and statistics only look.** `countText` (`src/shared/text.ts`) is the only place that decides what a word is. The main process runs it
  when an entry changes and keeps the result in the entry’s record (`words`, `chars`, cached in the file); the interface runs it on what’s on screen.
  Both must hand it the same plain text (`docToText`; `plainText` in `EditorController`), down to a hard break being a line break, because the rule looks at one line at a time:
  the punctuation that Chinese and Western typography share (“ ” ‘ ’ — … ·) counts one by one like any other Chinese punctuation, except in a line that has letters but no Chinese characters,
  where it belongs to the word it’s attached to (`don’t` is one word). `words` is the sum of the parts (Chinese characters, punctuation, words, numbers, other scripts), so the details always add up.
  The Word Count dialog (`StatsDialog.tsx`; the sums are pure functions in `stats.ts`) stores nothing and marks nothing as changed. The details of the entry on screen are computed
  when the dialog opens, not on every keystroke. The figures for the whole file come from the entries’ metadata, which the interface already holds, so no text is read.
  How much was actually written on which day isn’t recorded anywhere either: `Vault.writingLog` derives it from the version history. An entry’s successive states are its earlier versions,
  the last saved one and the unsaved one; the difference in words between a state and the one before it belongs to the day of the later state. The notes written on a day are added to it.
  Thinning doesn’t disturb this, because the last version of every day is always kept (`storage/retention.ts`): anyone changing that policy has to think of this too.
  The easy mistake is to forget the last saved state: it isn’t among the versions until the next save replaces it (`tests/unit/writing-log.test.ts` guards this).
  The charts use a single hue: length in the bars, depth in the calendar. The calendar’s four steps split the year’s writing days into quarters instead of scaling to the busiest day,
  so one exceptional day doesn’t wash out all the others. The month bars sit on the calendar’s own columns, so each bar stands above its month.
- **Objects share one wrapper; each kind only brings its body.** An image, a table or a chat is a `figure` node (`editor/figure.ts`): a body (`image.ts`, `table.ts`, `chat.ts`, the `figureBody` group)
  followed by a `caption`. Everything users have to learn is decided once, in the wrapper, for every kind: an object stands on a line of its own and only at the top level
  of the document (`Doc` allows `(block | figure)+`; lists and table cells can’t hold one), so there is no text wrapping and no anchoring to get wrong;
  it is aligned left, center or right with the paragraph alignment buttons (justify means nothing for it), with the caption following;
  its width is automatic (an image’s own width, a table as wide as the text, a chat about as wide as a phone screen) or what the user dragged a corner to, and CSS caps it at the text column, so no window size or zoom can push it out;
  it is selected as a whole (a click on an image, a double-click too, or the small square at the top left of a table or a chat), and then deleted, copied or dragged with its caption.
  Dragging the blank space beside it drags it as well. `figurePlugin` selects it as the drag starts: TipTap takes the plain text of a drag from the selection, whatever is being dragged, and with only a cursor in the object that threw an error, so nothing moved.
  The caption is an ordinary text block, so it is formatted, searched and counted like any other text; an empty one is not shown at all, except as an “Add a caption” prompt
  while its object is selected or being edited. Word’s captions are separate paragraphs that the user has to keep next to the picture; here the caption cannot come apart from it.
  A future kind (a formula, a gallery) is another node in `figureBody` with its own view; see section 11.
  *Inserting* follows one rule (`insertFigures`): in the middle of a paragraph the paragraph is split at the cursor and the object goes between the halves, with the cursor at the start of the second half,
  so what comes next is what was after the cursor; at the start of a paragraph the object goes before it; at its end, or on an empty line, after it, with the cursor on an empty line below
  (the existing one if there is one). Inside a list, the list is split there too, between two items where possible (`gapAt`), so no empty item or paragraph is left behind, and every item keeps its level.
  A list item can’t begin with a nested list, so when the text of an outer item stays above the object and nested items go below it, an empty item stands in for the outer one there; Backspace in it removes it and moves the nested ones up a level.
  With the cursor inside an object, or an object selected, the new one goes after that object.
  *Pasting and dropping never split an object.* Content that doesn’t fit where it is put makes the editor cut the object in two there, so `fitPasted` refits it first (from `transformPasted`).
  If it contains objects (a table followed by anything else counts as one), all of it goes after the object the cursor is in (`pasteAfterFigure`; a drop puts it beside that object). If it is only text, it is written right there:
  in a caption as lines of the caption, however many paragraphs there are; in a cell as paragraphs, one for each list item. Copied cells, or a table from a web page, still fill a table cell by cell from the cursor,
  provided both ends of the selection are in that table (`inOneTable`): `prosemirror-tables` looks at one end only, so with a selection dragged from the text into the first cell it overwrote the neighbouring cells and left the selected words.
  It also throws when a merged cell covers the bottom-right corner of what is pasted (common in Excel), and the browser would then paste by itself: `put` in `paste.ts` catches that and puts in the text alone, a paragraph per cell.
  A copy that starts or ends inside an object carries only part of it (`tidy`): a few words of it, or some of its caption alone, are plain text; anything more is completed into a whole object,
  closed at both ends so that the text around the paste doesn’t run into its caption or cells. A list that comes along and was copied from the middle of a nested item is completed as well, with an empty outer item (`whole`):
  half a list is not a valid document, and an entry holding one would open read-only the next time.
  *Dropping* has three cases the editor gets wrong by itself (`dropBeside`). What is dropped onto itself hasn’t moved, so nothing happens; taking it out and putting it back would join and split paragraphs anew. If the place can’t take all of the text that is moved (the other person’s name can’t go into a message), it stays where it was, or those words would be gone.
  And a drop into a gap of an object, such as the blank space beside a bubble, goes below the object; the editor would split it there.
  *An object that has lost its body is no longer an object* (`dropHollow`): deleting from the text above into an object can leave only the caption, for which the editor would make up an empty image;
  the caption becomes a paragraph instead.
  *Lists and objects don’t mix*, so the list commands do nothing when the selection touches an object (`ListsBesideFigures`). TipTap’s own command, finding that no list can be made,
  first turns everything selected into its plainest form and tries again: still no list, but the paragraphs’ alignment and every message’s speaker would be gone.
  *Keys* (`figureKeys`): an arrow key that would move into an object selects it first; from a selected object, down or right goes in (a table’s first cell, the name in a chat, an image’s caption), up or left goes out;
  going back out of the first text in an object selects the object again. Enter on a selected object, or in a caption, starts a paragraph below it.
  Backspace at the start of a caption or a cell, and Delete at the end, do nothing: left to the browser, they would delete through the object’s structure.
  *Dragging handles* (corner handles, a table’s column lines) live in the bodies’ node views. They change only the page while the pointer moves and dispatch one transaction on release
  (one undo step, `dispatchStep`). They check `view.editable`, which is what `canEdit` checks besides “an entry is open” (with no entry open there are no node views);
  a change made while editing isn’t allowed would not be synced anyway (section 4).
  The page is scaled with CSS `zoom`, so pointer distances are divided by `currentCSSZoom` before they become widths.
- **A horizontal line is a thing of its own, not a border of some paragraph.** In Word, `---` and Enter gives the paragraph above a bottom border: it can’t be selected, it comes along when that paragraph is copied or split, and few people find out where to turn it off.
  Here it is a node without content or attributes (`editor/rule.ts`), as in Markdown, and nearly everything about it is what ProseMirror does with such a node anyway: it is selected, dragged, cut, copied and deleted like an image.
  Like an object it stands only at the top level of the text (`standsAlone` in `figure.ts` means both), so it goes where an object would go (`insertFigures`), a paste never puts it inside one, and the list commands leave a selection with a line in it alone. But it is no `figure`: there is nothing to align, to resize or to caption.
  *Typing one*: three hyphens or more, alone on a line outside lists and objects, turn into it on Enter. That is an undo step of its own, so one undo gives the hyphens back. Hyphens that are pasted stay text.
  *It is easy to hit*: the element is a band almost two lines high, and only a thin line in the middle of it is drawn. Pressing the mouse on it selects it at once (`pickedAt`), as with an image.
  *Backspace* at the start of the text below removes it. The library does that too, except on an empty line, where it removes the empty line and only selects the horizontal one.
  *There is always a line of text below it* (`trailingNode`), or there would be no place to go on writing after one at the end. For the same reason Enter in the title goes to the first text, not to a horizontal line above it: that would select the line, and the first key would replace it.
  *Deleting a whole list next to it* puts the cursor on whatever is nearest, which would be the horizontal line itself: selected, and replaced by the next key. A small plugin moves the cursor on to the text below, adding a line if there is none.
  *Typing with an input method while it is selected* replaces it, as a letter key does. The browser can’t do that by itself (the pinyin ended up in the paragraph above), so `ComposeOverAll` puts an empty paragraph in its place first.
  *It isn’t text.* In plain text it is nothing, not even a line, so it isn’t counted or found, a passage that is cited or annotated can reach across it, and a note written while it is selected is about the whole entry.
- **An image is stored once, and kept only while something uses it.** Images live next to the entries in the file (`assets` in the index, see `FILE_FORMAT.md`),
  identified by a hash of their bytes, so pasting the same photo three times stores it once. Text refers to an image by that id; the image itself never travels through the sync of an entry.
  Adding an image is not a change: the entry that starts using it is. A save lists exactly the images that the entries and their kept versions use,
  which each record names, so nothing has to be decompressed to find them; an image that was inserted and then undone, or whose last version was thinned away, is simply left out.
  The interface gets an image’s bytes from the main process only when the image comes near the visible part of the page, turns them into a `blob:` URL (`editor/images.ts`),
  and lets go of images no node uses once they take more than 256 MB.
  *What it holds can go stale at a save.* An image whose every user was deleted permanently is gone from the file with the next save; a copy still held on the page would make a paste or a redo of it look fine until the file is opened again.
  So after every save the interface asks which of the images it holds can no longer be had (`lostImages`), lets go of those, and the ones on screen turn into “Image missing” at once (`recheckImages`), also one that was pasted while that save was being written.
  Simply dropping everything not on screen would do as well, but then going back to an entry with photos after each save decodes them again: 0.15 to 0.3 s for a screenful of 12-megapixel JPEGs, against a few milliseconds.
- **An image is encrypted once, and saving never touches the ones already in the file.** Photos are kept at their original size, so a file can hold many gigabytes of them.
  In the first format everything was one ciphertext: changing one character meant encrypting, writing and checking every photo again (1.4 s with 1.7 GB of them, and four times that much memory),
  and because the whole file was decrypted in one piece, the images had to be capped at 1.75 GB. Now each image is sealed with a random key of its own the moment it is added (`sealImage`),
  and from then on only those same bytes are moved around. Who knows what: `Vault` knows which images there are and their keys (`ImageRecord`), `ImageStore` where the sealed bytes are, `jpFile.ts` how a file is read and written.
  *Before the first save* a sealed image is a file of its own next to the recovery journal (`FileSession.addImage`), so it survives a crash and takes no memory: adding a thousand photos at once is fine.
  The journal is rewritten every few seconds and must stay small, so it only lists the images that aren’t in the `.jp` file yet, with their keys.
  The recovery folder has a queue of its own (`enqueueRecovery`), apart from the one for the `.jp` file: on a slow disk a save can take minutes, and what is typed or added meanwhile must be protected without waiting for it.
  *A save* (`writeFile`) starts from a clone of the current file. A clone shares its data with the original on disk (`cloneFile`: APFS, through `cp -c`, since Node’s `copyFile` can’t clone on macOS), so it costs no time and no space
  whatever its size; then the new images are appended, the text block is written after them, the header is updated, and the result replaces the old file like any other atomic write. The old file stays intact until the rename.
  The clone also keeps what Finder knows about the file (creation date, tags, comments), so a file without images starts from one too.
  *When it can’t clone* (a disk that isn’t APFS, or the file on disk is no longer ours because it was deleted or replaced), every image is copied into a new file, one at a time. It is slower, a full copy per save, but the result is the same.
  *Giving space back* works the same way: when images that nobody needs any more take up more than a quarter of the space of the others (`isWasteful`), a save lays out the image area anew (`tidyUp`).
  That needs room for a second copy for a moment, so it is only tried when the disk has plenty, and if it fails the save goes ahead with a clone: not being able to tidy up must never be a reason why the text can’t be saved.
  *Which images are kept.* Those that an entry or a kept version uses are listed in the index. An image that has just lost its last user (its last version was thinned away) isn’t listed any more, but it stays in the file for as long as the file is open,
  because undo may bring it back (`SaveContent.spare`); the next session doesn’t know its key, and its space becomes a gap. The exception is an image whose every user has been deleted permanently: it is forgotten with them (`orphanedImages`; an entry that only had it for a while in this session counts as a user, because undo works there).
  *What gets checked.* Everything that was written is read back: the header and the text block byte by byte, each image by opening it with the key and position the new index gives, which catches a wrong position as well as a bad write.
  Cloned data isn’t read again, as nothing was written. An image that was already damaged on disk is carried over as it is and must not keep the rest from being saved.
  *The file stays open* (`OpenFile`, only while it has images) and images are read from it on demand. After it has been deleted or replaced by another program, the open handle still reads the version we wrote, so “Save Anyway” loses no image.
  An external disk that was unplugged and comes back makes the handle useless; the file is then opened again if it is still the same one.
  *An image can become unreadable, and must not take the rest with it.* Before writing, `ImageStore.missing` looks for images whose bytes are gone (the file next to the journal was deleted, another program wrote *into* the `.jp` file instead of replacing it);
  while writing, a single image in the file may turn out to sit on a bad spot of the disk (`UnreadableImage`). They are left out, the rest is saved, and the user is told. If the whole disk is gone, an ordinary save fails and nothing is given up, because the disk may come back;
  the same goes for an image that hasn’t been saved yet when its file beside the journal is there but can’t be read: leaving it out would delete the only copy (`ImageStore.onBadSpot`);
  “Save Anyway” and “Save As” rescue what can be rescued, looking also into the file that is now in the old place (it may be a later version of ours, edited on another computer, with the same images). Nothing is forgotten until the save has succeeded.
  Adding a lost or damaged image again repairs it. Its text may then be exactly what is in the file already, so an entry that uses an image the file doesn’t have counts as changed whatever its text (`usesUnsavedImage`).
  *Formats.* JPEG, PNG, GIF, WebP, AVIF and HEIC are stored exactly as they came. Chromium can’t display HEIC (iPhone photos), so a JPEG for display is stored with it, in the same sealed piece; “Save Image As…” gives back the photo.
  The JPEG is at most 2560 pixels wide, enough for the text column up to about 185 % zoom on a high-resolution display: a full-size JPEG would be several times larger than the photo itself.
  It is made by macOS’s own image library: `osascript` runs a small script that reads the photo on standard input and writes the JPEG on standard output (`main/app/images.ts`, `osascript.ts`).
  Electron can’t decode HEIC itself (`createThumbnailFromPath` stops at 1024 pixels), and `sips` writes a temporary file: either way the photo would end up unencrypted on disk.
  *Size.* There is no limit on the images of a file, only on a single one (50 MiB: it is encrypted and sent to the interface in one piece). Measured on an Apple-silicon Mac (M4 Max, random data) with 2000 photos of 5 MB (9.9 GB):
  a save after changing one character takes 0.06 s, one that adds a photo 0.05 s, opening 0.5 s (nearly all of it key derivation), and the main process’s code stays under 200 MB of memory.
  With 340 photos (1.7 GB) a save takes 0.015 s; the first format needed 1.4 s. Saving 10 GB of new photos in one go takes 10 to 17 s, and laying out the image area anew about 5 s for 7 GB (memory can reach 1 GB for that moment).
  On an exFAT disk, where every save is a full copy, 1.7 GB takes about 2.5 s even when the disk is as fast as the internal one.
  *Copying.* The clipboard carries an image as its id only. A paste is accepted only for images copied in this window since the file was opened (`carryImage` / `claimImage`,
  like a citation’s passage); from another window or after a restart the image is dropped and its caption becomes a line of text, rather than leaving a “missing image” behind.
  Images in HTML from other applications are dropped too (the app can’t fetch them); image *files* on the clipboard or dropped on the page are inserted when there is no text with them.
  In plain text an object is its caption, a table row by row with tabs between the cells (`figureText`), so it pastes into a spreadsheet cell by cell; a chat is one line per message, each starting with who said it, with the date and time on a line before it where there is one.
- **An image takes a moment to arrive; the spot it goes to moves with the text.** Inserting one means handing the bytes to the main process (converting a HEIC photo) and measuring it.
  Meanwhile the user keeps typing, so `beginInsert` marks the spot with a decoration that follows every edit (“Inserting image…”, not part of the document), and `finishInsert`
  puts the images where the mark is by then, as one undo step. The mark appears as soon as the button is clicked, while the file dialog is still open.
  On an empty line that shows a hint (“Start writing here…” in an empty entry, “Add a caption”) the hint is not drawn while the mark is there:
  both start at the beginning of the line and would overlap (`app.css`, after `.jp-pending`).
  If the entry on screen has changed in between, or it can’t be edited any more, nothing is inserted and the user is told.
  Leaving the entry gives up its pending images even if the user comes back before they arrive (`stashCurrent` drops them, and strips the mark from the stashed state like find highlights),
  so an image never appears at a cursor the user has since moved on from. An image that arrives after a click on another entry but before that entry’s content does
  still goes into the entry on screen, like typing in that gap (section 4). It doesn’t take the cursor out of the title or a note the user has turned to in the meantime. If the whole content is replaced meanwhile (the file closed, changes discarded, a recovery),
  the images are dropped without a word and the rest aren’t even handed over (`placeImages` compares `contentEpoch`): measuring fails then, because the reset released the page’s images,
  but saying the image is damaged, or that the entry changed, would be wrong.
  Insertions are carried out one at a time, in the order they were started (`placing` in `actions.ts`): two of them at the same spot keep their order whichever image is ready first,
  and one that fails doesn’t hold up the next. When the main process asks for the last changes before closing, the answer waits until the images being placed are in the text (section 5).
- **A table keeps its column widths as proportions.** `prosemirror-tables` provides cell selection, moving between cells and the row, column, merge and split commands.
  Its own column resizing stores pixel widths and lets a table grow past the text column; here the table stores each column’s share (`widths`), lays out with `table-layout: fixed`,
  and dragging a column line moves width from one column to its neighbour, so the table keeps its width. A new column takes the width of the one it was added next to, and the others give way proportionally;
  a table whose number of columns no longer matches its widths (after a paste) goes back to equal widths. New rows take the alignment of the cells above (or below), new columns that of the cells beside them,
  because a fresh cell’s paragraph has no alignment yet (`settleCells`). The header row is always the first row (the library’s own toggle works on the row the cursor is in).
- **A chat is written the way one chats.** A `chat` body (`editor/chat.ts`) is the other person’s name (`chatName`), then at least one `chatMessage`, each with its `side` (`them` or `me`).
  There are always exactly two people, so messages carry no names, and renaming the other person is a single edit. The name and the messages are ordinary text blocks with inline content only:
  formatting, search, citations and the word count work in them without special cases.
  *Enter sends* (`chatEnter`): it goes from the name to the first message, and from the end of a message to the next one if that is empty; otherwise it adds a message below by the same speaker.
  In the middle of a message it splits it. In an empty last message it means “done”: that message goes away and the cursor moves below the object. Tab switches the speaker, ⇧Enter breaks the line.
  *Nobody’s words end up in the other’s mouth.* Backspace and Delete at the edge of a message (`deleteAtEdge`) remove an empty message or join two by the same speaker, and otherwise do nothing;
  Enter over a selection that spans both speakers leaves the rest of the last message with its own speaker. The editor reaches the edge of a block through several keys (⌥⌫, ⌘⌫, ⌃D…),
  so the two commands they all end in (`joinBackward`, `deleteCurrentNode`) are overridden, not the keys.
  *When it was said is optional* (`time`, a wall-clock stamp like an entry’s date). Like the speaker it is an attribute of the message, not text: it goes where the message goes, counts for no words and isn’t found by search.
  It stands centered above the bubble as in WeChat, drawn as a widget decoration between two rows, because its wording follows the interface language.
  A click replaces it, in the same place, with an input for the date and one for the time (`timeBox`); the menu item opens the same inputs above a message that has none yet (`editTime`).
  The date is already filled in, with that of the nearest message above that has one, or else the entry’s own, and typing starts in the time, which is what differs from one message to the next.
  There is no OK button, for the reason notes have none: what is typed is in the document at once, so saving, switching entries or a crash can’t lose it, and as long as one of the two is incomplete the message has no time.
  The inputs report every digit, so all changes of one visit are tied into a single undo step, with the mark by which the history keeps an input method’s composition together (`setTime`).
  Leaving the inputs closes them, except while the mouse button is still down (as with notes), and when it is the whole window that lost focus: looking up the time in the chat application is exactly what one does at that moment.
  They live in the page like the dragging handles above, and check `view.editable` for the same reason.
  When a message is split, the time stays with the first half, or with the words if Enter was pressed right before them. Backspace at the start of a message, or Delete at the end of the one above, first takes away the time, as that is what the cursor is next to.
  *A message is a whole row.* The bubble is drawn inside a block as wide as the chat, with no gaps between the rows: a click beside a bubble puts the cursor in that message.
  With the bubbles themselves as the blocks, the browser puts it in the next one.
  *Pasting* (`fitPasted` in `figure.ts`, `pasteMessages`): a copy of several messages arrives still wrapped in its `figure` and `chat`, which is how it is recognized (`partOfFigure`).
  Pasted into the text it becomes a chat of its own; pasted into a message, the messages go after it, each with its speaker. Any other text pasted into a message becomes lines of that one message, as in a caption.
- **A chat can be read from screenshots, and the user always checks it first.** Typing a conversation again is tedious, and a screenshot of it usually exists. *The text is read by macOS* (`main/app/ocr.ts`): its Vision framework recognizes Chinese and English on the computer itself,
  so there is no network connection, no model to ship and no native module. It is reached through `osascript`, like the HEIC conversion, and the image never touches the disk. Windows and Linux have no equivalent that could be relied on, so there the command doesn’t exist.
  Vision has to be told which language comes first. With Chinese first it gets letters of English sentences wrong (“I’ll” becomes “|ll”), with English first it can’t read Chinese at all; so what contains English sentences is read both ways, and the two are merged (`mergeReadings`).
  *Vision returns lines of text and their boxes; everything else is worked out from the look of the screenshot* (`chatShot.ts`, pure functions), without knowing which chat application it is from.
  In a screenshot of a whole window only the widest column counts (`chatColumn`), found by the dividing lines that run straight from top to bottom: the list of chats beside it would be taken for messages, and left, right and center mean those of the chat.
  Starting beside a line of text, the area of the same color is flooded: if it is a box that doesn’t span the width and doesn’t lie on a bar (the input field, the keyboard), it is a bubble, and all lines in it are one message.
  Bubbles that clearly lean to one side belong to that speaker; for wide ones the edge they are aligned with decides, then their color.
  A centered line that reads as a time (`stampOf`) belongs to the message below it. “Yesterday” needs to know the day of the screenshot: the file’s modification date, which the user can change.
  A line break inside a bubble is kept only if the next word would still have fitted on the line. If most bubbles end in a clock time (WhatsApp), it is cut off.
  *What is doubtful is shown and marked, not dropped*: a bubble that doesn’t look like that speaker’s others (a quote, a card, a voice message); one that the title bar or the input field cuts off, which shows in its corners being rounded at one end only;
  one with an emoji, which Vision leaves out or turns into some unrelated character, found by its vivid colors; and one in which no text was read, which stays as an empty line to fill in and isn’t inserted if left empty.
  *The interface decodes the image* (`readShot.ts`), as it needs the pixels, and decoding untrusted images belongs in the sandbox. What it examines is a reduced copy about 400 pixels wide, so even a very tall screenshot takes little memory.
  For Vision the original is cut into pieces between lines of text (`cutRows`), because it shrinks a very tall image until nothing can be read. Now and then it finds nothing at all in a small image; a margin around it helps then, and only then: with a margin every time it makes more mistakes.
  *Several screenshots* are joined where the end of one repeats the start of the next (`addShot`), comparing what was read, not what the user has made of it since. The same message is often read slightly differently the second time, but its bubble has the same width and position in both screenshots,
  even where only half of it is visible; so where the bubbles agree the texts needn’t quite. Of a message that is cut off in one of them, the complete copy is kept.
  *The dialog* (`ChatShotDialog.tsx`) puts the screenshot beside the messages, because a wrong character in a journal is unlikely ever to be noticed later. A message the user takes out stays in the list, grayed, and can be put back; the time above it goes to the next one (`linesOf`). What is inserted is an ordinary chat, in one undo step; the screenshot isn’t stored.
- **An export is laid out by the editor itself, in a window that is never shown.** File › Export… writes entries to a PDF or a plain-text file: the one on screen, those in the list, or all of them. The dialog has no choice of categories, tags and so on:
  the sidebar and the search already do that, and “Current List” is whatever they leave, in the order shown (`exportIds` in `actions.ts`; “All Entries” leaves out the Trash, as everywhere).
  What an entry looks like is spread over the editor’s schema, its node views and `app.css`. Instead of describing it a second time, `main/app/export.ts` opens a hidden window on a page of its own (`exportPage.ts`) and hands it one entry after another.
  A single read-only editor draws each of them, notes included, and a copy of what it drew stays on the page; then Chromium prints the page (`printToPDF`), with the titles as bookmarks. So whatever the editor learns to show later is in the PDF too. `styles/export.css` only adds what paper needs.
  The images come last, one at a time, reduced to what can be told apart on paper (`forPaper`), or a journal full of photos would make a PDF of gigabytes.
  Plain text (`exportText.ts`) is written on the same page, because notes have to be placed for it as well: lists keep their bullets and numbers, an image is `[Image]`, the address of a link comes after its words,
  and a note stands below its passage with a `>` in front of every line, as in Markdown.
  Everything happens in memory; the only file written is the one the user chose, and only if the `.jp` file is still open by then (otherwise images would be missing).
  *It has to stay proportional to the number of entries* (ten thousand take about 15 s, a thousand 2 s): the entries are put on the page only when all of them are drawn, or each one would lay out all those before it again,
  and `.jp-doc` is no stacking context there, or printing a page would go through every entry.
  *The password is always asked for*, and the main process checks it before anything else. An encrypted PDF needs it (the app keeps only keys, not the password); without encryption, typing it is the moment to realize that anybody can read what comes out, which is what the user wanted.
  *Encrypting* is done by `encryptPdf.ts`, because Chromium can’t. macOS can (PDFKit), but only with an old scheme: a 128-bit key worked out so quickly that passwords are easily guessed, and no password with Chinese characters in it.
  So this is the PDF standard’s AES-256 with Node’s `crypto`: it goes through the file Chromium made and replaces every string and stream. It knows only the structure Chromium writes, and refuses anything else rather than leave a piece readable.
  A PDF can have two passwords, and both are set, to the same one written in two ways, because applications turn what is typed into bytes differently.
- **What pops up from a date or time field is drawn by the app.** The fields themselves are the browser’s (`<input type="date">` and the like): the year, month and day are typed one after the other, in the order the language uses.
  But the calendar Chromium opens from them is a separate little window with square corners that no style sheet reaches, so it never looked like the app’s other menus.
  `addDatePicker` (`datePicker.ts`) hides Chromium’s icon, puts in one of its own, and opens a calendar, with the hours and minutes beside it, that is an ordinary `.menu`. It also takes over the keys that open Chromium’s (Space, F4, ⌥↓), which work even with the icon hidden.
  It is plain DOM instead of React because one of its three places is inside the text (the time of a chat message); the entry date and the time range filter use it through `DateField`. A new date field must go through one of the two, or Chromium’s calendar is back.
  *The focus stays in the field.* A click in the calendar writes into the field and sends an `input` event, just like typing, so whoever listens to the field needn’t know about the calendar, and the calendar follows what is typed.
  While it is open, its keys (arrows, Page Up and Down, Enter, Esc) are caught on `window` in the capture phase, ahead of the popover or dialog around it, which would otherwise take the same Esc and close too. It closes when the focus leaves the field.
  A day picked by double-clicking closes it with the first click; the second would land on whatever is underneath, possibly a dialog’s Cancel, and is swallowed (`secondClick.ts`).
  *It is in the browser’s top layer* (the `popover` attribute), so neither the editor nor a dialog clips it, and the style sheet places it with anchor positioning: below the field, else above it, else beside it. It stays at interface size when the page is zoomed.
- **The right-click menu in the text is chosen by the interface.** Only the interface knows whether the click was on an image, in a table or in a chat, so the editor handles `contextmenu` itself:
  a right-click on an image or a horizontal line selects it, one outside the selection moves the cursor there, and then `contextMenu` asks the main process to pop up a native menu with exactly those items
  (cut, copy, paste and Select All always; on a link, opening it, copying its address, editing and removing it; a note, saying whether it will be on the selected passage or on the whole entry; inserting a link; “Save Image As…”; the operations of the table or chat, greyed where they can’t apply. In a read-only entry nothing that would change it). Its items come back as ordinary commands.
  In test mode the main process records the menu instead of showing it (`hooks.menus`), and tests send the commands.

## 7. Interface language

The interface has Chinese and English text, both compiled into the program (the main process and the interface each carry a copy): installing it gets both, and switching languages needs no download or reinstall.

- **Where the strings are.** `src/shared/i18n/zh.ts` is the master copy and `en.ts` the English one. The type `Messages` is derived from the Chinese copy, and the English copy must match it item for item:
  a missing item, an extra item or mismatched function parameters fail to compile. Strings with parameters are functions (English plurals are handled inside them).
  A few explanatory texts that need bold or key styling use simple markup, `**bold**`, `[[key]]` and `` `code` ``, rendered by the interface’s `Rich` component.
  Markup is used only on the strings’ own text; user-written things such as file names and titles are never spliced into marked-up strings (to include one, compose it in JSX, as with “Open **file name**”).
- **How to get them.** In components, use `useT()` (`renderer/src/i18n.tsx`): it subscribes to language changes, so components re-render themselves when the language switches.
  Memoized components (each row of the entry list) must call it themselves too: when the parent doesn’t re-render, they wouldn’t either.
  Other code (the main process, actions, utility functions) uses `t()`: `t().menu.save`, `t().list.count(3)`.
  Don’t bake text into a `useMemo` unless `t` is among its dependencies.
- **State stores “which string”, not the text.** `store.busy` holds `'reverting'`, the name-input dialog holds `text: 'newCategory'`,
  and the month headers in the entry list hold `'YYYY-MM'`: when the language changes, the text on screen follows. The exceptions are toasts and system prompts that are already showing:
  they hold text, but they’re gone within seconds and not worth the extra indirection.
- **Where the choice lives and who decides.** The choice is this computer’s interface language, stored in `config.json` (`language`; `null` if never chosen), not in the `.jp` file.
  The main process and each window have their own “current language”. At startup the main process reads the configuration (if nothing was chosen yet, it guesses from the system language with `guessLang`), and the interface gets it from `boot()`;
  if it’s `null`, the language picker (`LanguagePicker`, with both languages side by side) is shown first. Files to open and dialogs to show in the meantime are recorded in the store as usual
  and appear once the choice is made. Every language change (the picker, the switch on the welcome page, the View › Language menu) goes through the main process’s `applyLanguage`:
  write the configuration, switch the main process’s own language, rebuild the menus, update the window titles, then send a `language` event to every window (the window that started it has already switched; the repeat is harmless).
  The menu item for language carries the word in the other language as well (“语言（Language）” / “Language (语言)”), so someone who picked the wrong language and can’t read the text in front of them can still find it.
- **Error messages use the language of the moment they’re thrown.** Every layer of the main process (`Vault`, `FileSession`, storage) does `new JournalPadError(code, t().errors.xxx)` directly,
  and that is the message the interface shows.
- **User content is never translated.** Categories, tags and titles are the user’s data, and switching languages doesn’t touch them. The only data the app names itself is the fallback “Recovered Entries” category created when saving
  (`Vault.repairReferences`): it’s named in the language of that moment, and later repairs recognize the name in either language instead of creating a second one.
- **Things fixed at startup.** Controls that Chromium draws itself (date and time inputs) use the language given by the `--lang` startup switch:
  `index.ts` reads the configuration before `ready` and sets it. If the language is changed while the app is running, these controls follow at the next launch.
  The calendar that pops up from them is the app’s own and follows at once (section 6); on which day its weeks start belongs to the strings (`time.weekStart`).
  The items macOS adds to menus on its own (Writing Tools, Dictation, Emoji & Symbols…) and the system Open / Save panels follow the macOS system language, which the app can’t control.
- **Tests.** `tests/unit/i18n.test.ts`: the two sets of strings match item for item; the English set contains no Chinese; strings with parameters can be generated in both languages without dropping any parameter; markup is balanced;
  and it scans `src` with a syntax tree, failing on any Chinese in string literals or JSX text outside the string catalogs (the few that aren’t interface text are listed one by one in the test).
  `tests/renderer/language.test.ts`: the language is chosen first on a first launch; switching languages in the middle of writing doesn’t touch the entry (content, undo history, unsaved marker, syncing);
  after switching, prompts, toasts and errors from the main process all use the new language. `tests/e2e/language.e2e.ts`: the language picker, menus, window titles,
  not asking again after reopening, and `--lang`, in the real app.

## 8. Security boundaries

- **Threat model**: someone has the app and a `.jp` file (and the application data folder) but not the password, and doesn’t control your computer while you use it.
- Files, recovery journals (with the images next to them) and automatic backups are all ciphertext. From the outside a file shows how much of it is images, but not how many there are or how large each is; the configuration in the application data folder (interface language, paths of recently opened files, interface preferences) and the logs contain no entry content. Logs record only “when, which component, what kind of error, call stack”, never error messages (a message may contain fragments of data).
- Renderer process: `sandbox`, `contextIsolation`, no `nodeIntegration`; CSP `default-src 'none'`, `connect-src 'none'`, images only from the app itself, `data:` and `blob:` (the images in the text are `blob:` URLs made in the page); opening new windows and navigating are forbidden (the only exception is reloading the current page).
- Images that the user saves out (“Save Image As…”) and exports without encryption are the only content the app writes unencrypted, and only where the user chose; for an export, the file’s password has to be typed first.
  An encrypted PDF takes the same password as the file, but the PDF standard fixes how the key is worked out from it: trying one password takes a fraction of a millisecond instead of half a second. Whoever has both files will attack the PDF. HEIC photos are converted, and chat screenshots read, in memory, never through a temporary file.
- The interface can’t choose paths to read or write on its own: it can only open / create the path the main process hands it (chosen by the user in a system dialog, double-clicked, or passed on the command line), or name a file from the recent-files list.
- Network: startup switches turn off Chromium’s various kinds of background networking, all host name resolution fails immediately (`--host-resolver-rules`), and every non-local request is blocked at the session level. No auto-update, crash reporting or analytics.
- Local files: the page can load only the interface’s own (`page.ts`). They are recognized by where they are, not by the text of the URL: Node and Chromium write the same path differently (`%5B` and `[`), and the app may sit in a folder of any name.
- Opening a link is the only thing that reaches outside, and it is the browser that goes online, not the app: the address is handed to the system (`openLink` in `ipc.ts`). Only `http:`, `https:` and `mailto:` are accepted there, whatever the interface asks for,
  because a file, and with it a link, may come from someone else. Nothing is opened without the user’s ⌘-click or menu command, and no address goes into the logs.
- Keys exist only in the main process’s memory and are zeroed when the file is closed. Changing the password changes the salt and the key, re-encrypts everything but the images (their keys are inside what is re-encrypted), and removes backups encrypted with the old password.
  If some of those can’t be removed, the password is changed all the same and the user is told that the old one still opens them (`clearBackups` reports it, `submitChangePassword` asks with the backups folder one click away).

Not protected against: malware that already controls your computer (key loggers, memory readers); the operating system’s swap file / hibernation image; passwords that are too weak.

## 9. Layout

```
src/shared/      shared by the main process and the interface: types, text statistics, search matching,
                 entry dates, what a citation shows and where a text cites what (cite.ts),
                 which addresses a link can have (link.ts),
                 IPC interface definitions, the app’s names (brand.ts),
                 the sizes of the three columns (layout.ts), image formats and limits (assets.ts)
  i18n/          the two sets of interface strings: zh.ts (master), en.ts; current language t() / setLang()
src/main/
  storage/       container.ts encrypted container · codec.ts plaintext layout · jpFile.ts reading and writing
                 a .jp file · atomic.ts atomic writes and backups · disk.ts open files, cloning ·
                 retention.ts version retention policy
  vault.ts       in-memory model and every modification operation
  imageStore.ts  where the sealed bytes of each image are, and how the next version of the file lays them out
  fileSession.ts one open file: open / save / change password / recovery journal / images
  sessionView.ts shapes session state the way the interface wants it (no Electron dependency;
                 the test harness uses it too)
  search.ts      cross-entry search
  timeZone.ts    makes the main process follow a change of the computer’s time zone
  app/           windows.ts · ipc.ts · menu.ts · dialogs.ts · config.ts · language.ts · log.ts ·
                 images.ts (adding images, HEIC conversion) · ocr.ts (the text in an image) ·
                 osascript.ts · page.ts (the interface’s own files) · export.ts (exporting)
  encryptPdf.ts  puts a password on a PDF
  index.ts       entry point: offline hardening, single instance, lifecycle
src/preload/     the narrow bridge to the interface
src/renderer/    the interface, with the calendar of the date and time fields (datePicker.ts)
                 and reading chats from screenshots (readShot.ts, chatShot.ts); export.html is the page
                 on which an export is laid out (exportPage.ts, exportText.ts);
                 src/editor/ holds the editor: the document model (extensions.ts), colors (color.ts),
                 objects (figure.ts, image.ts, table.ts, chat.ts, images.ts), horizontal lines (rule.ts), citations, links, notes, describing
                 a passage and finding it again (passage.ts), find, the format painter, pasting (paste.ts)
tests/unit/      storage, model, search and more (vitest; includes interoperability tests with the
                 Python decryption tool)
tests/renderer/  interface-logic tests against a “fake main process”: timing of switching, syncing and
                 saving, plus randomized interleaving tests
tests/e2e/       end-to-end tests driving the real app (Playwright)
tools/           decrypt.py standalone decryption tool · make_icon.py icon generator
docs/            this document · FILE_FORMAT.md file format · OPEN_ISSUES.md known limitations
  zh-CN/         the Chinese version of the README (the only user-facing document; developer docs are English only)
```

## 10. Tests

- `npm test`: unit tests. They cover encryption round trips and tamper detection, index validation, the corner cases of the two states (failed saves, editing during a save, changing content back), recovery journals, password changes, backups, search, word counts and more.
  `images.test.ts` covers images in storage: format detection, one copy per image, keeping only the images still used (including by old versions), the index validation,
  a save leaving the images already in the file untouched, with and without cloning, giving back the space of deleted images, damaged, deleted and overwritten files, locked files and permissions,
  HEIC originals, and the image files next to the recovery journal through crashes, password changes, moves and Save As.
  `images-model.test.ts` does all of that at random against a real file (including failed writes, a file deleted or replaced behind the app’s back, a disk that can’t clone, a recovery journal that can’t be read the first time, and days going by)
  and checks after every step that every image is still there byte for byte, and at the end that nothing was left behind: temporary files, recovery files, open files.
  Run more with `IMAGES_SEEDS=200 npx vitest run tests/unit/images-model.test.ts`, and replay one with `IMAGES_ONLY=<seed>`.
  `disk.test.ts` counts file handles when a file that is kept open has to be opened again (an external disk unplugged and plugged back in): with several readers at once, or a close in the middle, none may be left open.
  `link.test.ts` covers what counts as an address, how it is completed, and which ones can be opened.
  `cite.test.ts` covers citations read backwards: which entries a text cites and where (in every kind of block), the metadata through edits, saving, a crash and a discard, and an entry whose text can’t be read.
  `notes.test.ts` covers notes in the main process: they change neither the modification time nor the versions nor the word count, but are unsaved until saved and come back after a crash; blank drafts, the Trash, invalid input, files of the earlier payload versions, search, and the words written each day.
  `stars.test.ts` covers stars there: what counts as a change and what doesn’t, invalid numbers, crashes, and the file.
  `writing-log.test.ts` checks “how much was written each day” against a plain ledger kept alongside a hundred days of random writing, with versions being thinned along the way.
  `time-zone.test.ts` changes the time zone while the app is running: new entries, “By day written”, thinning and backups go by the new one, and existing entry dates stay. (Another thread sets `TZ`, which leaves the `Date` of the main one behind, just as a real change does.)
  `naming.test.ts` checks that the names in `package.json`, `electron-builder.yml` and `index.html` match `src/shared/brand.ts`.
  `install.test.ts` checks that `npm install` also fetches Electron itself (`postinstall`): its npm package no longer does that on its own, and without it `npm run dev` fails in a fresh clone, though not on a computer that already has it.
  `encrypt-pdf.test.ts` puts a password on a small PDF and has macOS’s own PDFKit open it (`tests/pdfkit.ts`): only the right password works, and words, title and bookmarks are what they were. Nothing readable is left, and a PDF with another structure is refused.
  `page.test.ts` checks which files count as the interface’s own: in folders with all kinds of names, and not when a URL leads elsewhere.
  `i18n.test.ts` checks the two sets of interface strings, and that no Chinese text has slipped outside the string catalogs in the source (see section 7).
  `layout.test.ts` checks that the limits of the three columns (section 6) are consistent with each other and with the window’s minimum width.
  `self-check.test.ts` breaks a save at each step (a wrong byte in what is encrypted or in what reaches the disk, a text in the wrong place): the save must fail, the old file stay as it was and the changes stay in memory.
  `vault-model.test.ts` is a model test of `Vault`: it performs random modifications (including notes and stars, operations squeezed into the middle of a save, failed saves, discards, and texts that use images),
  and at every step compares against a naive reference model: the content in memory, the various “changed” markers, which entries each one cites, what gets written to the file (every image a saved text uses is in it), and “if it crashed right now, could the file plus the recovery journal (and the images next to it) restore everything exactly”.
  150 seeds by default; run more with `VAULT_SEEDS=4000 VAULT_STEPS=200 npx vitest run tests/unit/vault-model.test.ts`, and replay one with `VAULT_ONLY=<seed>`, which prints the sequence of operations.
- `npm run test:renderer`: interface-logic tests. The real `actions` / `store` / `EditorController` (with a headless TipTap)
  are wired to a “fake main process” (`tests/renderer/harness.ts`; inside it is a real `FileSession`), with the order and latency of messages controlled by the test,
  which can hold back a particular reply (`gateReply`) and release it later. Race conditions can only be reproduced reliably at this level: typing while switching, A → B → A round trips,
  editing during a save, sync failures, read-only protection, find and replace, and so on. `painter.test.ts` covers the format painter’s rules
  (what is picked up, where it is painted, when the alignment comes along) and its state (one-shot and kept in hand, double and triple clicks as one stroke that leaves nothing behind when it changes nothing,
  across entries, read-only entries, undo).
  `color.test.ts` covers text color and highlight: with and without a selection, next to other formatting, with the painter, pasting, clearing, undo and read-only entries, and which of the colors one from elsewhere becomes.
  `link.test.ts` covers links: inserting at the cursor, on selected words and on several paragraphs, editing and removing, what the right-click menu offers, typing around one, formatting commands, copying, replacing, an image arriving or the entry changing while the dialog is open, and read-only entries.
  `paste.test.ts` covers pasting: what counts as formatting and what comes along, empty lines, lists, table cells, switching to the original formatting and back, until when that is possible, notes, undo, and switching entries meanwhile.
  For many places and kinds of content it also checks that no character is lost, and that switching to the original formatting gives exactly what pasting with formatting would have given.
  `citation.test.ts` covers citations: what is copied and pasted, every display style in both languages, undo, read-only entries, a citation as the only content of a new entry,
  finding the passage again (duplicates, edited text), the trail back, and following a citation while replies are held back or the user goes elsewhere.
  `cited.test.ts` covers the other direction: the counts, the years and the ranking, how they follow edits, the Trash and a discard, going from the list to a citation and back (also from a blank draft, or overtaken by another click), and what the prompts say before an entry that is still cited is deleted permanently.
  `notes.test.ts` covers notes: what a note is on for each kind of selection, writing, editing, emptying and deleting one, every way an edit can affect a passage (typing around and inside it, splitting, partial and complete deletion, replacement, cut and paste, dragging, merging cells, restoring a version, moving or exchanging an image), the same words or another image elsewhere not being taken for it,
  undo back to exactly the state in the file (also after random edits; another run with `NOTES_SEED=<seed>`), switching entries in the middle of writing, rejected syncs, saving and discarding meanwhile, a recovery journal whose positions don’t match, and Find.
  `figures.test.ts` covers objects: where an insertion goes (nested lists included) and where the cursor ends up, one undo step, what each kind of paste turns into inside an object or when copied out of one
  (and, for every cursor position, with and without formatting, that no paste splits an object, makes up an empty image or loses a character; cells pasted over a selection that reaches into a table from outside), inserting while the image is still on its way (typing meanwhile, switching entries or going away and back, the image arriving while a switch waits for its content, discarding all changes, the entry becoming read-only, the main process refusing it),
  the dialog with a file that isn’t an image, alignment, the table operations with their widths and the alignment of new cells, plain text and word counts, blank drafts and read-only entries.
  `chat.test.ts` covers chats: Enter, Tab, Backspace and Delete at every kind of place, the menu operations, the date and time of a message (one undo step, where it goes when messages are split, joined and copied, edits elsewhere while it is being filled in), what each kind of paste turns into, plain text and word counts, blank drafts and read-only entries.
  `chat-shot.test.ts` covers reading a chat from screenshots, with screenshots painted as blocks of color: messages, speakers, times and what gets marked, line breaks, keyboards, whole windows, where a tall one is cut, how several are joined after the user has corrected some, every way of writing a time, and inserting the result.
  `export.test.ts` covers exporting: what every kind of content and every note becomes in plain text, which entries are exported and in which order, that what was just typed is in it, and that an entry whose changes couldn’t be synced isn’t exported in an old state.
  `rule.test.ts` covers horizontal lines: which hyphens turn into one, where the button puts it, deleting, copying and pasting it, and that it isn’t text.
  `undo.test.ts` is a random test of undo: typing, keys, formatting, the format painter, links, lists, objects, horizontal lines, copying and pasting (as plain text and with formatting) in random order, checking after every step that the document is valid and that undo and redo lead back to exactly what was there.
  100 seeds by default; run more with `UNDO_SEEDS=3000 npm run test:renderer -- undo`, and replay one with `UNDO_ONLY=<seed>`.
  `stats.test.ts` covers the word count: the details, the status bar and the main process agree for any selection, looking at statistics syncs nothing and changes nothing, and the sums behind the charts are right.
  `stars.test.ts` covers filtering by stars: together with other conditions, how each filter is cleared, and creating an entry or going to one that the filter hides.
  `tags.test.ts` ticks and removes tags faster than the main process answers.
  `save-race.test.ts` holds back (or fails) the “write the .jp file” step
  to test what happens when other operations arrive while a save is still being written (there’s also a unit test of the same name that tests the session layer). `fuzz.test.ts` is a randomized interleaving test: it mixes typing, pasting (and switching to the original formatting a moment later), formatting, the format painter, links (other things may happen while the address is typed), citations (copy, paste, restyle, follow, go to one from the list of what cites an entry, back), notes (on passages and entries, more on the same passage, editing, deleting, hiding), objects (images that arrive asynchronously, tables and chats and their operations, alignment, captions), horizontal lines, title, date and star changes, switching, creating, deleting,
  undo and saving in random order and at random intervals (with varying wire latency and write times), checks invariants that should always hold, such as “the content of each entry in the main process is exactly how it last looked on screen”,
  and finally saves and reads everything back from disk to compare (including that every image the texts use is in the file). Three rhythms: `any` (typing may happen at any moment), `human` (at the pace of human hands),
  and `chaos` (adding rejected syncs, failed saves, discards, permanent deletion, emptying the Trash, restoring versions, and find and replace).
  20 seeds per rhythm by default; run more with `FUZZ_SEEDS=300 npm run test:renderer -- fuzz`, and replay one with `FUZZ_ONLY=<seed>`, which prints the whole process.
- `npm run test:e2e`: builds first, then uses Playwright to launch the real app and exercise it step by step: formatting and undo, dragging from selected text, every branch of saving / closing, recovery after `kill -9`, interface process crashes and hangs, categories / tags / stars / entry dates, what is lit in the sidebar and what each click there leaves, search and replace, version history, the Trash, selecting read-only text with the mouse, password changes, offline verification, starting from a folder with special characters in its name, performance with ten thousand entries,
  and resizing the columns (`layout.e2e.ts`: the column follows the pointer before the button is released, double-click restores the default, and the columns give way in the right order, with the lines above the total and the status bar level, however the splitters are dragged and the window resized).
  `narrow.e2e.ts` covers what happens when a column gets narrow: it measures in the running app how much room the full controls need, then checks just above and just below that point
  (in both languages) that nothing in the list header is ever clipped, that long category names wrap and then end in an ellipsis, that the stars in a row are shown all or not at all,
  and that the find bar and every popover stay inside the narrowest editor, at any zoom, without the page reporting an error.
  `painter.e2e.ts` uses the format painter with the real mouse: click the brush and drag over text, click a word, double-click to keep it in hand, Esc, a whole paragraph
  (dragged to the start of the next line, triple-clicked, painted from a sample at its own beginning), a double and a triple click with a one-shot brush,
  the menu’s Copy / Paste Formatting, painting from one entry into another, and a read-only entry that can’t be painted.
  `color.e2e.ts` uses the color menu, the brush and an input method on colored text, and looks at the result: every color is readable in both appearances, and in every built-in font a highlight over several lines has no gaps and covers no letters.
  It also checks what other applications get when colored text is copied, and what becomes of colors from Word and web pages.
  `paste.e2e.ts` pastes with ⌘V from the real clipboard: the two buttons, where they stand (a long paste, scrolling, the narrowest window at 300 %) and when they go away, lists, the many ways of writing an empty line, formatting that comes in a style sheet, tables with tables, lists or a caption inside, randomly built pages pasted and dropped into every kind of place (every word there, once and in order, nothing else touched, one undo; more with `PASTE_SEEDS=500`),
  a paste in the middle of an input method’s composition, and the English interface.
  `link.e2e.ts` covers links in the real app: inserting one with the keyboard, a plain click and a ⌘-click, an input method right behind, before and inside one and over selections that touch one, the right-click menu, the clipboard, the Trash, the history preview, and the English interface. In test mode the address is recorded instead of opened (`hooks.opened`).
  `citation.e2e.ts` does the same for citations: citing a passage through the toolbar menu, the display styles, a real click that jumps to the passage far down a long entry
  (marked, scrolled into view, with nothing but the text column scrolling), the way back by button, shortcut and menu, labels that follow a renamed or re-dated entry on the spot,
  typing next to a citation with an input method, saving and reopening, the Trash and permanent deletion, the clipboard (the cited passage stays out of it),
  the brush, the history preview, and the English interface.
  It also checks that at the default window size the toolbar still fits on one row.
  `cited.e2e.ts` goes from the count below the title to the chart and the list, to a citation far down in another entry and back to the same row, by mouse and by keyboard; it also covers picking a year, the ranking and its two ways in, a double-click, the Trash and the prompt, reopening the file, the English interface,
  and the smallest window with twenty years of citations and a very long title.
  `notes.e2e.ts` does it for notes: writing one with the mouse and with only the keyboard (an input method included), where it is drawn, adding, editing and deleting, the click that ends a note still reaching its button,
  the cursor, selections and the clipboard passing over notes, the keys that go to the end of the text with a note on the last paragraph, a deleted passage, undo, and a cut one pasted elsewhere, an image arriving while a note is written, `kill -9` with an unsaved note, hiding notes and finding them again in the list, the sidebar and both searches,
  a note on an image, the right-click menu, the Trash, the narrowest window at 300 %, and the English interface.
  It also steps through every zoom level in a narrow and in a default-sized window: the page never needs sideways scrolling, its margins give way before the text column does,
  and everything in the row under the title, the date in particular, stays inside its own frame.
  `figures.e2e.ts` goes through images and tables in the real app: the dialog, inserting into a nested list, pasting a screenshot, dropping a file, a HEIC photo, clicking, double-clicking, the caption, alignment, dragging an object by the blank space beside it, a corner and a column line,
  the arrow keys, Enter and Backspace around objects, Select All with an object at either end and what Backspace, Enter and an input method then do, typing a caption and table cells with an input method, Tab in a table, the table and right-click menus, copy and paste (once with the real clipboard, everything selected and an image at either end), web content pasted and dropped into a cell and a caption, saving and reopening with identical image bytes,
  the HEIC original coming back out through “Save Image As…”, no plaintext on disk, `kill -9` with an unsaved image, the history preview, a read-only entry, and a narrow window at 300 %.
  `rule.e2e.ts` does it for horizontal lines: typing one and inserting one, dragging it with the mouse, the right-click menu, copy and paste, an input method over it and over a list above it, and saving.
  `chat.e2e.ts` does the same for chats: laying out the messages before inserting, writing one with Enter and Tab, which side the bubbles are on, a click beside a bubble, an input method, several lines pasted during a composition into a message, a caption and the name, both menus, setting, changing and removing the date and time of a message and leaving halfway,
  the clipboard, dropping beside one, the emoji panel and ⌃K over a selection that reaches out of a message, saving and reopening, `kill -9`, the history preview, a read-only entry, and a narrow window at 300 %.
  `chat-shot.e2e.ts` (macOS only) draws chat screenshots, has the system read them for real, and corrects and inserts what comes out: choosing, pasting and dropping files, two overlapping screenshots, a whole window, English, files that can’t be read, and leaving halfway.
  `export.e2e.ts` exports from the menu and reads the result with PDFKit: encrypted and not, in dark mode, a filtered list, a cancelled or failed export, the window closed halfway, no plaintext left anywhere else, and the English interface.
  `date-picker.e2e.ts` covers the calendar in its three places: that it looks like the other menus in both appearances and that Chromium’s own never opens, picking days, months, years and times with the mouse and the keyboard,
  that closing it leaves the menu or dialog around it open, a double click, losing the focus, English and a language switch while it is open,
  and that it stays inside the window, at its own size and off its field, in a default-sized and in the smallest window at 50, 100 and 300 %.
  `stats.e2e.ts` goes through the word count: the details from the status bar (with a selection, which survives the dialog), closing it with a click outside, the totals in the entry list and how they follow filters and search,
  sorting by word count, the differences in the version history, and the page for the whole file with both ways of looking at a year.
  `guards.e2e.ts` specifically verifies that “what mustn’t happen really doesn’t”: the page behind a dialog can’t be reached, a click outside a dialog doesn’t lose what was typed in it, read-only entries can’t be changed, undo and Select All don’t leak elsewhere, nothing done in the title or in a note changes the text, the arrow keys don’t cross between the title and the text, keys during IME candidate selection aren’t stolen, sync failures are never reported as saved, the page can’t be used until a discard has finished, and so on.
  `launch()` assumes by default that this “computer” has already chosen Chinese (it writes a `config.json` containing only `language` beforehand), and the other tests are written against the Chinese interface;
  `launch({ language: null })` is a first launch with no language chosen yet, which `language.e2e.ts` uses to test the language picker.
  Test mode (`JOURNAL_PAD_TEST=1`) does only two things: it lowers the KDF strength for new files to speed things up, and makes native dialogs take “the user’s choice” from a pre-filled queue. The application data folder is pointed to a temporary location with `JOURNAL_PAD_USER_DATA` (this environment variable can also be used normally, for example to keep the data elsewhere).
- `npm run test:dist` (run `npm run dist` first): a smoke test of the **packaged app** (`scripts/verify-dist.mjs`). It first checks the app name, identifier and associated file extension in the packaged app’s Info.plist, then launches the app with a fresh application data folder (the language picker appears first; it picks English, which also confirms that the English strings are in the package), opens a sample file using the full-strength key derivation, creates and saves an entry, pastes a PNG and a HEIC photo (both must display, the HEIC through the JPEG made by the packaged app) and saves again, writes a note, confirms there are no outgoing connections and no plaintext on disk (the image bytes included), cross-decrypts with `tools/decrypt.py` (both must come back byte for byte), then relaunches (no language prompt this time, still English) and goes in through the recent-files list. The packaged app has the main process’s debugging entry point turned off, so this step drives the interface only through Chromium’s remote debugging port and doesn’t involve system dialogs.

## 11. When adding features

- **New interface text**: add it to `src/shared/i18n/zh.ts` first, then add the item with the same name to `en.ts` (see section 7). Don’t write Chinese or English text directly in components, menus or error messages.
- **Another language**: write a copy in `src/shared/i18n/` modeled on `en.ts`; add it to `Lang`, `LANGS`, `LANGUAGE_NAMES`, `HTML_LANG` and `CATALOGS` in `index.ts`,
  and teach `guessLang` to recognize it; add it to `chromiumLocale` in `main/app/language.ts`; add the matching language pack to `electronLanguages` in `electron-builder.yml`.
  The language picker, the menu and the switch on the welcome page are all listed from `LANGS` and need no changes.
- **Another control like the ones there are**: use what they share. A dialog that is filled in and then submitted is a `FormDialog`, a question that needs a yes is `ask` in `actions.ts`, naming a new category or tag is `promptNew`.
  A button starts out bare (`button` in `app.css`); the looks that several controls share are in one section near the top of that file, and so is the size of the icon in toolbar buttons and `.icon-btn`, which the components don’t set.
- **New formats or nodes (superscript, headings)**: add the extension in `src/renderer/src/editor/extensions.ts`; the plain-text extraction in `src/shared/text.ts` must recognize the new node
  (an inline one must be listed in `INLINE_TYPES`, or the paragraph around it falls apart into several lines), and so must `doc_to_text` in `tools/decrypt.py`; update `docs/FILE_FORMAT.md`.
  An exported PDF shows it without further work; in exported plain text it is whatever its `renderText` returns.
  The citation node (`editor/citation.ts`) is a worked example of an inline node with attributes, the colors (`editor/color.ts`) of marks with one.
  The format painter carries every mark automatically, unless it is content like a link (`formatOf` in `editor/link.ts`); a new paragraph attribute (indentation, spacing) has to be added to it by hand (`PaintFormat` in `editor/painter.ts`). If older versions of the app would lose information when opening such a file, bump `PAYLOAD_VERSION`:
  a node or mark they don’t know makes them open the entry read-only, but a new attribute on a node they do know is dropped without a word (the `time` of a chat message is the example).
- **Another built-in font**: add its npm package as a devDependency at an exact version (a license that allows redistribution with software; no install scripts, no dependencies; if it isn’t published by the font’s own project,
  compare its glyphs with the upstream release first), import its style sheets in `src/renderer/src/styles/fonts.ts`, add it to `BUNDLED_FONTS`, and add its copyright notice to `build/FONT-LICENSES.txt`.
  `tests/renderer/fonts.test.ts` fails until the three agree. The family name written into documents can’t be changed later without changing how existing entries look.
- **Another kind of object** (a formula, a gallery…): a node in the `figureBody` group with its own node view, registered in `createExtensions`. The wrapper already handles inserting,
  selecting, aligning, the caption, the keys and dragging (section 6); the body decides what it looks like, whether its automatic width is its own or the text column’s (CSS on its class),
  how it is inserted (a `controller` method that builds a `figure` and calls `insertFigures`), and, if it holds text, how that text reads as plain text
  (`figureText` in `figure.ts`, `BLOCK_LEAF_TYPES` in `src/shared/text.ts` for a body without text, and `doc_to_text` in `tools/decrypt.py`). Add its parse rule only for the app’s own clipboard HTML.
  `chat.ts` is a worked example of a body that holds text and has its own keys and paste rules (what fits into its text blocks is decided in `fitPasted`); a body with operations also adds them to the toolbar, the right-click menu (`ContextMenuSpec`) and `Command` in `src/shared/api.ts`.
  A body that needs binary data stores it as an asset (`FileSession.addImage` is the model: content-addressed, sealed once, saved only while used); a new kind of asset needs its MIME type accepted in `assets.ts` and `codec.ts`,
  and one much larger than an image (video) would have to be sealed in pieces, as it couldn’t be decrypted in one go.
- **File-level settings**: the index reserves `settings`.
- **New IPC calls**: add a line to `InvokeApi` in `src/shared/api.ts`, then implement it in `src/main/app/ipc.ts`; the types force both sides to agree.
