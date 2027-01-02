# Journal Pad (日本)

A local, encrypted desktop editor for writing and journaling, organized around entries (“文章” in the Chinese interface). Electron + TypeScript + TipTap (ProseMirror) + React.

Languages:
- The interface has Chinese and English versions (see “Interface language” below).
- Talk to the user in Chinese. Code comments and test names are written in Chinese.
- **Developer documentation is English only**: this file, `docs/ARCHITECTURE.md`, `docs/FILE_FORMAT.md`, `docs/OPEN_ISSUES.md`. There is a single copy of each, so a code change updates one document, not two.
- **Only user-facing documentation also has a Chinese version**: the README (`README.md` and `docs/zh-CN/README.md`). When the README changes, change both.
- The README’s screenshots come from `tests/e2e/tour.e2e.ts`: the English-interface run (`test-shots/tour-en-*`) goes to `docs/images/`, the Chinese run (`test-shots/tour-*`) to `docs/zh-CN/images/`.

Names: Chinese “日本” (taken from “日记本”, diary), English Journal Pad, file extension `.jp`. Code takes the names and the extension only from `src/shared/brand.ts`;
the few places that can’t (`package.json`, `electron-builder.yml`, `index.html`) are checked by `tests/unit/naming.test.ts`.

Read `docs/ARCHITECTURE.md` (design and rationale) and `docs/FILE_FORMAT.md` (on-disk format) first.

## Environment

This machine has no global Node; the toolchain lives in `.toolchain/` (not under version control). In every shell, run this first:

```bash
source scripts/env.sh
```

## Common commands

```bash
npm run typecheck   # four tsconfigs: node / web / e2e / rtest
npm test            # vitest unit tests (about 2 seconds)
npm run test:renderer  # interface logic against a “fake main process”, including randomized interleaving tests (about 2 minutes)
npm run test:e2e    # build + Playwright driving the real app (about 4 minutes; windows pop up)
npm run build       # electron-vite → out/
npm run dist        # package to dist/mac-arm64/日本.app
npm run test:dist   # smoke test of the packaged app (run dist first; about 15 seconds; windows pop up)
```

End-to-end tests run the build in `out/`: after changing `src/`, run `npm run build` first (the `test:e2e` script already does).

## Keep it simple

The code should stay short and easy to follow. Three rules:

- **Say what it costs before building around the editor library or the browser.** If a request can only be met exactly by replacing something they already do, or by drawing something of our own in place of theirs,
  tell the user roughly how much code that takes and what the plain version would look like, and start once they have chosen.
- **Small flaws noticed along the way are reported, not fixed**, unless words or images can get lost or the app freezes. Every fix brings its own code and tests to look after.
- **A rule is written in one place.** Before adding a function, a dialog or a style, look for one that already does it. Two copies that must agree are one too many, even with a test that compares them.

## Invariants that must hold

- **The real content of an entry lives in the main process** (the saved / working states in `src/main/vault.ts`). The interface is only a view; what the editor shows must equal the content in the main process (lagging by at most one sync).
- **The entry highlighted in the list, the one in the title field and the one in the editor are the same entry at every moment** (`store.currentId === controller.articleId`). Switching entries goes only through `actions.selectArticle`; while content is on its way, the screen stays entirely on the previous entry. Content whose sync failed must never be silently lost, nor reported as “Saved” before it has been handed over.
- **Nobody can change a read-only entry** (Trash, degraded read-only): every command that changes the text must go through `canEdit` in `EditorController`.
- **Nothing done while the cursor is in the title, or in a note being written, changes the text.** The whole toolbar is greyed out then, and a menu command that changes the text checks where the cursor is
  (`inNativeField`, `inTitleOrNote` in `fieldHistory.ts`; see `runCommand` in `actions.ts`).
- **Operations that invalidate what’s on screen must not leave an interface that can be typed into or switched until they finish**: deleting freezes that entry (`removing`);
  “Discard Unsaved Changes” locks the whole page (`store.busy`) and first waits for in-progress saves to have a result (if they didn’t succeed, nothing is discarded);
  in the main process it also waits in the same queue as saving (`FileSession.revert()`).
  Closing a file or window locks the page too, before the main process takes its last look for changes (`closing` in `confirmCloseSession`); if that look finds some, it unlocks and asks as usual.
- **A confirmation asks about the situation at the moment of asking**: while a prompt is open, menu commands don’t run and close / quit are abandoned (`isAsking` in `dialogs.ts`);
  after confirming, the objects to act on are checked again as they are now (permanent deletion removes only entries still in the Trash at that moment: `Vault.purgeTrashed`).
- **As long as any change hasn’t reached the main process, the interface must not show “Saved”**, whether or not that entry is on screen (`saveStatus` in `derive.ts`):
  not yet sent, sent and not yet answered (`pending` in the editor snapshot), or refused.
- **Dialogs are modal**, with the background `inert`; before acting on an entry, check that it’s exactly the one on screen. These interface rules are in section 6 of `docs/ARCHITECTURE.md`.
- **The three columns always fit in the window and the two splitters never cross**: every column keeps its minimum width, whatever the preferences hold and however the splitters are dragged or the window resized.
  The rule is only in the style sheet (`.workspace` in `app.css`), with the numbers from `src/shared/layout.ts` (`tests/e2e/layout.e2e.ts` checks it in the running app).
- **Citing never changes the cited entry, and what a citation displays is never stored**: a citation node (`editor/citation.ts`) holds who is cited and how to show it;
  the words on screen are looked up from the cited entry’s current title and date. Following one is a switch of entries through `actions.selectArticle`
  and is not an edit: neither entry may become “unsaved” because of it. Who cites an entry isn’t stored either: it is worked out from the current texts (`ArticleMeta.cites`),
  and counted in one place (`cited.ts`): entries, not citations, and never those in the Trash.
- **Writing a note never counts as modifying the entry, and editing the text never loses a note.** Notes are not in the document: `Vault` keeps them next to the text (no new modification time, no version, no words),
  and `editor/notes.ts` lets each one follow its passage. A passage that can’t be found any more moves its notes to the end of the entry; it never drops them, and never guesses.
- **A link is content, and only the user makes one.** It is a mark on the text that holds nothing but the address (`editor/link.ts`). Addresses that are typed or pasted, and links on web pages, stay plain text.
  Nothing that deals with formatting may take a link away or carry it elsewhere (clearing, the painter, pasting as plain text): what replaces the marks of some text goes through `reformat`.
  What is typed right before or after a link isn’t part of it, with an input method too.
- **What is read from a chat screenshot goes into an entry only after the user has checked it, and nothing doubtful is dropped silently.** The text is read by macOS on this computer (`main/app/ocr.ts`), in memory; the screenshot isn’t stored.
  Section 6 of `docs/ARCHITECTURE.md` has the rules (`chatShot.ts`).
- **The browser may change the text by itself only within one paragraph** (the emoji panel, dictation, ⌃K…): anything that reaches further is done by the editor (`NativeEdits` in `editor/extensions.ts`),
  because the browser doesn’t know the structure of a table or a chat and can leave a document that no longer opens for editing.
- **Pasting never brings in formatting by itself.** It puts in the words as if they had been typed there (objects, citations and links copied in the app come along); the formatted version is an offer, taken by clicking.
  Both are worked out at the moment of pasting without being carried out (`editor/paste.ts`), so a plugin that handles pastes may use only the `state` of the view it is given, and must do everything in one dispatched transaction.
- **Only the user pressing Save writes the `.jp` file**. Unsaved changes go only into the recovery journal (application data folder, encrypted). Closing without saving = the file stays as it was when last saved.
- **A location on disk belongs to one window at a time, and only that window’s saves write there**: opening, creating and Save As take the path while they run (`withOpening` in `ipc.ts`),
  and New File, Save As, Save Image As and Export refuse a file that some window has open (`assertNotOpen`).
- **Files are always replaced atomically** (`writeFileAtomic`; for the `.jp` file `replaceFile` with `writeVersion`), calling `prepareSave()` first and `commit()` only after the write succeeds.
  The old file must stay intact until the rename: never write into it. A save that wasn’t forced looks at the file on disk again just before the rename (`writeOnce`).
- **Recovery data that is there but can’t be read is not “gone”**: only a missing file counts as missing. The file’s own journal is set aside, with the images beside it, before anything can overwrite or delete it (`setAside`);
  an ordinary save fails rather than leave out an unsaved image whose file can’t be read just now (`ImageStore.onBadSpot`).
- **An image is encrypted once, with its own key, and saving must not read, write or hold in memory the images already in the file**: `ImageStore` moves only sealed bytes, and a save works on a clone of the file.
  Images are always the original bytes; nothing may compress or convert them (the JPEG next to a HEIC photo is only for display).
- **An export writes only the file the user chose, and only after the file’s password has been typed**, encrypted or not (`exportArticles` in `ipc.ts`). It is laid out in memory, in a hidden window, by the editor itself (`exportPage.ts`):
  what an entry looks like in a PDF is not described anywhere else.
- **No plaintext content on disk, ever** (apart from images and exports the user saves out): files, recovery journals and backups are all encrypted; `config.json` and the logs must not contain titles, text, tag names or passwords. Logs record only the error type and call stack, never `error.message`.
- **No network**: don’t add dependencies or features that make requests; the renderer stays sandboxed with its CSP.
  The address of a link the user opens is handed to the system’s browser, and that is all: `openLink` in `ipc.ts`, for http, https and mailto only.
- **Built-in fonts come only from version-locked npm packages** imported in `src/renderer/src/styles/fonts.ts`: licenses that allow redistribution, no install scripts, nothing fetched at run time, no font files committed to the repository.
  The font menu (`BUNDLED_FONTS` in `editor/fonts.ts`), those packages and `build/FONT-LICENSES.txt` must agree (`tests/renderer/fonts.test.ts`). Section 6 of `docs/ARCHITECTURE.md` has the rationale.
- Changing the disk format means updating `docs/FILE_FORMAT.md` and `tools/decrypt.py` together (`tests/unit/interop.test.ts` cross-checks against it); a change that would make older versions lose information when reading a file must bump the version number.
- Cryptography uses only Node’s built-in `crypto`: no hand-written algorithms, no native modules.

## Interface language

- **Every piece of interface text lives in `src/shared/i18n/`, written in both Chinese (`zh.ts`, the master copy) and English (`en.ts`)**; the types require the two to match item for item,
  and `tests/unit/i18n.test.ts` also scans `src` and fails on any Chinese left outside the string catalogs. Design in section 7 of `docs/ARCHITECTURE.md`.
- Components use `useT()` (memoized components must call it themselves too); everything else uses `t()`. State stores “which string” (e.g. `busy: 'reverting'`), not the text.
- User-written things (titles, category and tag names) are never translated; don’t splice file names, titles and the like into strings that use `**` or `[[ ]]` markup.
- The chosen language is a per-computer setting (`language` in `config.json`), not stored in `.jp` files; changing the language goes only through the main process’s `applyLanguage`.

## Testing conventions

- Changes to the storage/model layer must have unit tests; user-visible flows must have end-to-end tests.
- Changes in the interface logic that depend on ordering (switching entries, syncing, saving, deleting) must have tests in `tests/renderer/`: there you can hold back a particular reply from the main process and release it later (`tests/renderer/harness.ts`), or hold back or fail the “write the file” step (`tests/renderer/save-race.test.ts`). Afterwards, run extra randomized interleavings: `FUZZ_SEEDS=200 npm run test:renderer -- fuzz`; replay a failing seed with `FUZZ_ONLY=<seed>`.
- After changing `Vault` (especially the “changed” markers, blank drafts, save / discard / recovery journal), run extra model tests: `VAULT_SEEDS=4000 VAULT_STEPS=200 npx vitest run tests/unit/vault-model.test.ts`; replay a failing seed with `VAULT_ONLY=<seed>`.
- After changing what the editor’s commands or plugins do to the document (above all anything with `appendTransaction`), run the random undo test with more seeds: `UNDO_SEEDS=3000 npm run test:renderer -- undo`; replay a failing seed with `UNDO_ONLY=<seed>`.
- After changing how notes follow the text (`editor/notes.ts`, `editor/passage.ts`), run the random edit-and-undo test with other seeds: `NOTES_SEED=7 npx vitest run --config vitest.renderer.config.mts notes -t 随便怎么改`.
- After changing how pasted or dropped content is read or fitted (`editor/paste.ts`, `fitPasted` in `editor/figure.ts`), run the random page test with more seeds: `PASTE_SEEDS=500 npx playwright test tests/e2e/paste.e2e.ts -g 随便` (other seeds: `PASTE_START=1000`).
- `launch()` in the end-to-end tests assumes by default that this “computer” has already chosen Chinese (it writes a `config.json` beforehand), and the existing tests are written against the Chinese interface;
  to test the language picker on a first launch use `launch({ language: null })`, and to start straight in the English interface use `launch({ language: 'en' })`.
- In test mode (`JOURNAL_PAD_TEST=1`) native dialogs don’t appear; instead they take their answers from a queue in `globalThis.__journalPadTest`, and an empty queue means “Cancel” (after `holdMessages(true)` it waits until an answer arrives instead, to simulate “the dialog is still open”). See `tests/e2e/helpers.ts`.
- After changing how images are stored (`imageStore.ts`, `jpFile.ts`, `disk.ts`, the journal or backup code), run extra random tests: `IMAGES_SEEDS=200 npx vitest run tests/unit/images-model.test.ts`; replay a failing seed with `IMAGES_ONLY=<seed>`.
- Don’t write invisible characters, or special characters in `\uXXXX` form, in source code; use `String.fromCharCode(0x…)`.
