# Journal Pad (日本) file format (.jp)

This document fully describes the on-disk format of `.jp` files. The format is public: with the password, the content can be extracted without this app.
[`tools/decrypt.py`](../tools/decrypt.py) is a standalone Python implementation (a few hundred lines) written only from this document, and the automated tests use it to cross-check the files the app writes.

Current versions: container version **2**, payload version **6**. All multi-byte integers are **big-endian**.

---

## 1. Design goals

| Goal | Approach |
| --- | --- |
| Without the password, nothing can be learned except “this is a Journal Pad file” and the **approximate size** of its images and of everything else | Everything but the images (entries, titles, notes, tags, stars, categories, times, the number of entries and of images…) is in a single ciphertext block; the images are separate ciphertexts with no visible boundaries between them. The block and every image are padded up to a multiple of 64 KiB |
| How long a save takes doesn’t depend on how many images the file already holds | Every image is encrypted once, with a random key of its own, and never touched again; a save rewrites only the block with the text and the index |
| Any tampering or damage is detected | AES-256-GCM authenticated encryption, with the file header as additional authenticated data (AAD). The text is checked when the file is opened, an image whenever it is read |
| Even weaker passwords are hard to brute-force | scrypt (N = 2¹⁸, r = 8, p = 1): each guess needs about 256 MiB of memory and half a second of CPU |
| Saving never corrupts the file | Every save is “write a temporary file → flush it to disk → read it back and verify → atomic rename” |
| Still readable in ten or twenty years | Only standard algorithms (scrypt, HMAC-SHA-256, AES-256-GCM, DEFLATE, JSON, UTF-8) and a public format |

---

## 2. Overall structure

```
┌──────────────────────── File ────────────────────────┐
│ Header (80 bytes, plaintext, authenticated)          │
├──────────────────────────────────────────────────────┤
│ Image area: a multiple of 65536 bytes, maybe none    │
│   sealed images, each with its own key (2.5)         │
├──────────────────────────────────────────────────────┤
│ Text block: everything else, to the end of the file  │
│   ciphertext (AES-256-GCM), same length as plaintext │
│     plaintext = 8-byte payload length ‖ payload      │
│                 ‖ zero padding                       │
│   GCM authentication tag (16 bytes)                  │
└──────────────────────────────────────────────────────┘
Total file length = a multiple of 65536
```

To read a file: decrypt the text block (the header says where it starts); its index says where in the image area each image is and with which key to decrypt it.

### 2.1 Header (80 bytes)

| Offset | Length | Content |
| ---: | ---: | --- |
| 0 | 6 | Magic, ASCII `JNLPAD` (Journal Pad) |
| 6 | 1 | `0x00` |
| 7 | 1 | Container version, currently `2` |
| 8 | 1 | KDF id: `1` = scrypt |
| 9 | 1 | Cipher id: `1` = AES-256-GCM |
| 10 | 1 | scrypt log₂N (this app writes `18`; 10–20 accepted when reading) |
| 11 | 1 | scrypt r (writes `8`; 1–8 accepted) |
| 12 | 1 | scrypt p (writes `1`; 1–4 accepted) |
| 13 | 3 | Reserved, all zeros |
| 16 | 32 | Salt. Regenerated randomly every time the password is **set / changed** |
| 48 | 16 | Key check value (see 2.3) |
| 64 | 12 | GCM nonce of the text block. Regenerated randomly **every time the file is written** |
| 76 | 4 | Length of the image area, in units of 65536 bytes (uint32) |

When reading, the KDF parameters are range-checked, so that a malicious file can’t exhaust memory with absurd parameters (within the allowed range, at most 128 × 2²⁰ × 8 = 1 GiB is needed).

Version 1 kept the images inside the one ciphertext block, so every save re-encrypted all of them. This app doesn’t read version 1.

### 2.2 Key derivation

```
password bytes = UTF-8( NFC-normalize(password) )
dk             = scrypt(password bytes, salt, N = 2^logN, r, p, output length = 96)
file key       = dk[ 0..32)     ← encrypts the text block of the .jp file
journal key    = dk[32..64)     ← encrypts the crash-recovery journal (see section 5)
check key      = dk[64..96)     ← computes the key check value
```

The password is first Unicode NFC-normalized, so the same password yields the same bytes on different systems and with different input methods.

### 2.3 Key check value

```
check value = the first 16 bytes of HMAC-SHA-256(check key, "journal-pad-key-check-v1")
```

Its only purpose is to tell “wrong password” apart from “damaged file”: if the check value doesn’t match, the password is wrong; if the check value matches but GCM authentication fails, the file is damaged or has been tampered with.
It doesn’t weaken security: verifying a guess still requires a full scrypt run.

### 2.4 Text block

```
plaintext       = uint64_be(payload length) ‖ payload ‖ 0x00 × padding length
ciphertext‖tag  = AES-256-GCM(key = file key, nonce = the 12-byte nonce in the header,
                              AAD = the full 80-byte header, plaintext)
file            = header ‖ image area ‖ ciphertext ‖ tag (16 bytes)
```

The padding length is the smallest non-negative value that makes the total file length a multiple of 65536. The padding is inside the ciphertext, so from the outside you can’t tell which part is padding.

### 2.5 Images

Each image is sealed on its own, when it is added to the file:

```
content         = the image file’s bytes, unchanged ‖ for a HEIC photo, a JPEG copy of it for display (see 3.2)
plaintext       = uint64_be(content length) ‖ content ‖ 0x00 × padding length
sealed image    = nonce (12 random bytes) ‖ AES-256-GCM(key = the image’s own key, nonce, AAD = the nonce, plaintext) ‖ tag (16 bytes)
```

The padding makes the length of the sealed image a multiple of 65536. The key is 32 random bytes, used for this image only and kept in the index (`assets`, section 3.2). So:

- **A sealed image is never encrypted again.** Saving copies it, or leaves it in place, byte for byte. Changing the password doesn’t touch it either: only the text block, which holds the keys, is encrypted with the new one.
  (Someone who knew the old password *and* has a copy of the file from that time holds the keys of the images in that copy, but those images are in it anyway.)
- **Images lie in the image area in any order**, each starting at a multiple of 65536 from the start of the area. There may be gaps: when no entry or kept version uses an image any more, it disappears from the index
  and its key with it, so what is left of it can no longer be decrypted, not even with the password; the bytes stay until the app writes the image area anew.
- From the outside the image area is one run of random bytes: neither the number of images nor the size of any of them can be seen, only the size of the area. (Comparing two versions of a file shows how much was added between them.)
- A damaged image affects only itself: everything else still opens.

---

## 3. Payload (the decrypted content)

```
offset  length  content
0       4       magic, ASCII "JPDB"
4       4       payload version (uint32, currently 6)
8       4       index length L (uint32)
12      4       reserved, all zeros
16      L       index: UTF-8 encoded JSON
16+L    …       content-block area: the text of every entry and of its earlier versions, back to back
```

The index holds all the metadata; the text isn’t in the index but is referenced through “content references” pointing into the content-block area. So opening a file only requires parsing the index, and text is read on demand; when saving, unchanged text is copied over as is.

Version 4 added notes (section 3.3), version 5 the time of a chat message (`time`, section 4.2), and version 6 stars (`stars`, section 3.2). Nothing else changed, so an older file is simply one that has none of what came later:
this app reads versions 3 to 6 and always writes version 6. A reader must refuse any other payload version; earlier ones went with container version 1, where images were part of the payload.

### 3.1 Content references

`[offset, length, codec]`: the offset from the start of the content-block area, the length in bytes, and the encoding:

| codec | Meaning |
| ---: | --- |
| 0 | Raw UTF-8 text |
| 1 | UTF-8 text compressed with raw DEFLATE (RFC 1951, no zlib/gzip header) |

The decoded text is JSON: the document tree of the entry’s text (see section 4). Several references may point to the same block (for example, a version where only the title changed).
Files containing any other codec value are refused.

### 3.2 Index

```jsonc
{
  "v": 6,                      // payload version
  "app": "0.1.0",              // version of the app that wrote the file (for troubleshooting only)
  "fileId": "…",               // random identifier of the file, fixed after creation
  "createdAt": 1796738400000,  // when the file was created (epoch milliseconds)
  "savedAt": 1796742000000,    // when this save happened
  "saveCount": 42,             // total number of saves
  "rev": "…",                  // random identifier that changes on every save (used to match recovery journals)
  "writer": "…",               // optional: random identifier of the session that wrote this version
  "wseq": 87,                  // optional: modification steps that session had made by this save (paired with writer, see section 5)
  "settings": {},              // file-level settings, currently empty
  "categories": [ { "id": "…", "name": "Diary", "createdAt": 1796738400000 } ],
  "tags":       [ { "id": "…", "name": "school", "createdAt": 1796738400000 } ],
  "articles": [
    {
      "id": "…",
      "title": "Title",
      "cat": "category id",                // exactly one; must exist in categories
      "tags": ["tag id", "…"],             // may be empty; each must exist in tags
      "stars": 2,                          // optional: how many stars the entry has, 1 to 3; omitted when it has none
      "inherent": "2026-12-08T21:30:00",   // entry date: local wall-clock time without a time zone
      "created": 1796738400000,            // creation time (epoch milliseconds)
      "edited": 1796741000000,             // when the current content was last modified
      "deleted": null,                     // when it went into the Trash; null = not deleted
      "words": 1234, "chars": 2345,        // word count, character count (cached values)
      "excerpt": "The first few words…",   // excerpt shown in the list (cached value)
      "modified": [1796739000000, …],      // every modification time (complete record)
      "blob": [0, 812, 1],                 // content reference of the current text
      "assets": ["…"],                     // optional: ids of the images the current text uses (see below)
      "notes": [ … ],                      // optional: the notes on this entry (section 3.3)
      "versions": [                        // earlier versions whose full content is still kept, old → new
        { "t": 1796739000000, "title": "The title back then", "words": 900, "blob": [812, 640, 1], "assets": ["…"] }
      ]
    }
  ],
  "assets": [                              // every image in the file, each stored once (see 2.5)
    { "id": "Qm3x…", "type": "image/jpeg", "size": 2481152, "at": 0, "key": "…" },
    { "id": "Zt8b…", "type": "image/heic", "size": 1702311, "jpeg": 913504, "at": 2490368, "key": "…" }
  ]
}
```

About these fields:

- The **entry date** (`inherent`) is “which day and moment this entry is about”. The user decides it and it’s unrelated to physical time, so it’s stored as a string without a time zone; lexicographic order is chronological order.
- **modified** is appended to on each save: an item is recorded only if the title or the text actually changed (the time is when the content was last edited). Changing only the category, tags, stars, entry date or notes doesn’t count as a modification.
- **versions** holds the “previous version” replaced at each save. To limit file size they’re thinned out automatically: all are kept within 24 hours; between 24 hours and 30 days, the last one in each hour is kept (hours are counted from the Unix epoch, so they don’t depend on the time zone or on daylight saving time); beyond 30 days, the last one of each calendar day is kept. `modified` isn’t affected by thinning.
- The order of categories and tags is the array order (the user can rearrange it).
- **assets** lists the images. An image’s `id` is the first 16 bytes of the SHA-256 of its bytes, in base64url (22 characters), so the same image used any number of times,
  in any number of entries and versions, is stored once. The text refers to an image by its id (the `image` node, section 4.2).
  `type` is one of `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif`, `image/heic`, and `size` is the image’s length in bytes.
  `key` is its key, 32 bytes in base64url (43 characters); `at` is where its sealed form starts, in bytes from the start of the image area (a multiple of 65536).
  The length of the sealed form isn’t stored: it is 36 + `size` + `jpeg`, rounded up to a multiple of 65536. Sealed images never overlap.
- **jpeg** is present for HEIC photos, and only for them. Few programs can display HEIC, so a JPEG made from the photo when it was added follows it in the same sealed image, and `jpeg` is the length of that JPEG.
  It is at most 2560 pixels wide, the orientation recorded in the photo is already applied, and it carries no metadata. It is for display only; the photo itself comes before it, unchanged.
- The optional **assets** list of an entry or a version names the images its text uses; it is omitted when there are none.
  It is derived from the text, like `words`, and lets a save list only the images that are still used without decompressing every text:
  an image that no entry or kept version uses any more is dropped from the index. A text may refer to an image that isn’t in the file
  (it couldn’t be recovered after a crash, for example). It is in this list all the same, but not among the file’s images; readers show it as missing.

When reading, the index is validated field by field (types, out-of-range references, overlapping images, whether categories/tags/images exist, duplicate ids, malformed notes…), and the file is refused if anything is invalid.

**Size.** The images in a file have no total limit (the header can describe 256 TiB of them); each can be at most 50 MiB, because an image is encrypted and decrypted in one piece.
So is the text block, which together with the header can therefore be at most 2 GiB − 64 KiB; the app refuses to write a larger one rather than write a file it couldn’t open.

**Compatibility rule**: when this app saves again, it writes out only the fields it knows, and unknown fields are dropped. So from now on, adding any field whose loss would cause problems requires bumping the payload version. (That is why notes and stars did: an app that doesn’t know them would have dropped them at its next save. The same goes for attributes in the text, see section 4.)

### 3.3 Notes

A note is something the user wrote about an entry when rereading it: what they think of a passage now. It belongs to the entry but is not part of its text, so the document tree (section 4) knows nothing about it,
it is not in `versions`, `words` or `chars`, and adding, editing or deleting one changes neither `edited` nor `modified`.

```jsonc
"notes": [                               // in the order they were written; omitted when there are none
  {
    "id": "…",                           // unique within the entry
    "text": "Who would have thought…",   // plain text, may contain \n; never blank, at most 20,000 UTF-16 code units
    "createdAt": 1900077900000,          // when it was written (epoch milliseconds)
    "editedAt": 1900077900000,           // when its text was last changed
    "passage": {                         // the passage it is about; null = the entry as a whole
      "quote": "listening to the waves",
      "before": "he sea for a long time, ",
      "after": " all afternoon and think",
      "at": 106                          // where the passage starts in the plain text; null = it is no longer in the text
    }
  }
]
```

- `quote`, `before` and `after` are taken from the entry’s plain text (one line per text block joined with `\n`, a `hardBreak` is `\n`, an image or any other inline node is U+FFFC; the same as for citations, section 4.1).
  `quote` is the whole passage, of any length and without leading or trailing white space; `before` and `after` are up to 24 UTF-16 code units on each side, shorter only at the ends of the text.
- `at` counts UTF-16 code units from the start of that plain text. The passage is written together with the text it is in, so in a file the app has saved, `quote` stands exactly at `at`.
  A reader that finds something else there may look for `quote` elsewhere, using `before` and `after` to tell identical sentences apart, and otherwise treats the note as if `at` were `null`.
- `at` is `null` once the passage has been deleted from the text or replaced as a whole. The other fields then hold what it was, and the app shows the note after the text.
- Several notes may have the same passage. Each keeps its own copy; there is no other link between them.
- `tools/decrypt.py --text` writes the notes after the text, oldest first, each under a line such as `〔批注 2030-03-18 08:25，批“listening to the waves”〕` (`批整篇` for a note on the whole entry,
  `批“图片”` for one on an image, and `，正文里已经没有这段话` when `at` is `null`); `--list` shows how many notes an entry has.

---

## 4. Document tree of the text

The text is a [ProseMirror](https://prosemirror.net/) document in JSON form.

Nodes:

| type | Description | Attributes |
| --- | --- | --- |
| `doc` | Root node; its children are blocks, objects (`figure`) and horizontal lines (`horizontalRule`) | |
| `paragraph` | Paragraph | `textAlign`: `"left"` / `"center"` / `"right"` / `"justify"` (see below) |
| `bulletList` | Bulleted list; its children are `listItem` | |
| `orderedList` | Numbered list; its children are `listItem` | `start` (starting number), `type` |
| `listItem` | List item; its children are blocks (lists can nest) | |
| `hardBreak` | Line break within a paragraph | |
| `text` | Text; the content is in the `text` field, the formatting in the `marks` array | |
| `citation` | A citation: an inline link to another entry of the same file, or to a passage in it (see below). It has no content of its own; like text, it can carry `marks` | `target`, `quote`, `before`, `after`, `show`, `paren` |
| `horizontalRule` | A horizontal line that separates the blocks above and below it. Only a child of `doc`, and never the last one. It has no content, and is nothing in plain text (section 3.3); `tools/decrypt.py --text` writes it as a line `---` | |
| `figure` | An object on a line of its own: its body, then its caption (section 4.2). Only a child of `doc` | `align`, `width` |
| `image` | The body of an image figure: refers to an image in `assets` | `src`, `width`, `height` |
| `table` | The body of a table figure; its children are `tableRow` | `widths` |
| `tableRow` | A row of a table; its children are `tableHeader` and `tableCell` | |
| `tableHeader` / `tableCell` | A cell (a header cell is drawn bold, on a light background); its children are paragraphs | `colspan`, `rowspan` |
| `chat` | The body of a chat figure, a conversation between the writer and one other person: a `chatName`, then one or more `chatMessage` | |
| `chatName` | The other person’s name: inline content like a paragraph’s, possibly empty | |
| `chatMessage` | One message: inline content like a paragraph’s | `side`, `time` |
| `caption` | The caption of a figure: inline content like a paragraph’s, empty when there is no caption | |

Marks:

| type | Description | Attributes |
| --- | --- | --- |
| `bold` / `italic` / `underline` / `strike` | Bold / italic / underline / strikethrough | |
| `textStyle` | Font and size | `fontFamily`: a CSS font-family value or `null`; `fontSize`: size in points (a number) or `null`. The app never creates a `textStyle` in which both are `null` |
| `textColor` | Color of the text; without this mark it is the default, black | `color`: the name of a color (see below) |
| `highlight` | Color behind the text; without this mark there is none | `color`: likewise |
| `link` | A link: neighbouring nodes with the same `link` are one. The text it is on is what it shows, which may be the address itself | `href`: the address, as the user gave it, with `https://` or `mailto:` in front if that was left out. It isn’t escaped: it can contain Chinese characters, for example |

`fontFamily` is a list of font names, tried in order as in CSS; the file never contains a font. The app’s built-in fonts are written as the values below.
Their font files are part of the app, not of the file: a reader that doesn’t have a font uses the next name in the list.

| In the font menu | `fontFamily` |
| --- | --- |
| Songti (宋体) | `"Noto Serif SC", "Songti SC", SimSun, serif` |
| Heiti (黑体) | `"Noto Sans SC", "Heiti SC", SimHei, sans-serif` |
| Kaiti (楷体) | `"LXGW WenKai", "Kaiti SC", KaiTi, serif` |
| Fangsong (仿宋) | `"Zhuque Fangsong", STFangsong, FangSong, serif` |
| Times New Roman | `"Times New Roman", Tinos, "Noto Serif SC", serif` |
| Arial | `Arial, Arimo, "Noto Sans SC", sans-serif` |
| Source Code Pro | `"Source Code Pro", "Noto Sans SC", monospace` |

Any other value names fonts installed on the computer where it was chosen (for example `"PingFang SC", sans-serif`), or came in with pasted text.

A color is stored by name, because the same color has to be drawn differently on a dark page to stay readable. On white paper the app draws them as below; a reader that doesn’t know a name shows the default.

| `color` | Text | Highlight |
| --- | --- | --- |
| `red` | `#c9372c` | `#ffcbc6` |
| `orange` | `#c25a00` | `#ffe0bc` |
| `yellow` | `#9c7700` | `#fff3b3` |
| `green` | `#2e7d3c` | `#c8ecc5` |
| `blue` | `#2864c7` | `#c5ddff` |
| `purple` | `#7d44b8` | `#e0cefb` |
| `gray` | `#77746c` | `#d9d8d5` |

Every paragraph states its alignment; there is no “not set” value. A new entry starts with one empty paragraph in the default alignment (`DEFAULT_ALIGN` in `src/shared/text.ts`, currently `"justify"`).

Example:

```json
{ "type": "doc", "content": [
  { "type": "paragraph", "attrs": { "textAlign": "justify" }, "content": [
    { "type": "text", "text": "Plain text, " },
    { "type": "text", "text": "bold text at 18 pt", "marks": [
      { "type": "textStyle", "attrs": { "fontFamily": null, "fontSize": 18 } },
      { "type": "bold" } ] } ] } ] }
```

The app opens the address of a link only if it begins with `http:`, `https:` or `mailto:`. `tools/decrypt.py --text` writes the address after the words, as in `this article〔https://example.com〕`, unless the words are the address.

A new kind of node or mark (`link` and `horizontalRule` came later) doesn’t need a new payload version: an app that doesn’t know it opens the entry read-only and writes its text back unchanged, so nothing is lost.
It also refuses to restore an earlier version that contains one (`replaceContent`): the entry itself may be editable by then, and the restored text would be that version without what the app didn’t recognize.
A new attribute on a known node does need one: an app that doesn’t know it would open the entry as usual and leave the attribute out as soon as the entry is edited (`time` is why there is a version 5).

### 4.1 Citations

A `citation` node says which entry is cited and how the citation is displayed; it stores no display text.

| Attribute | Type | Meaning |
| --- | --- | --- |
| `target` | string | The `id` of the cited entry |
| `quote` | string or `null` | The cited passage as plain text (at most 1000 UTF-16 code units; a longer selection is cut to its beginning). `null`: the whole entry is cited |
| `before` | string | Up to 24 code units of the text immediately before the passage when it was cited; `""` when there is none or the whole entry is cited |
| `after` | string | The same, immediately after the passage |
| `show` | string | What is displayed: `"date"` (the cited entry’s date), `"title"`, or `"both"` |
| `paren` | boolean | Whether the displayed text is wrapped in parentheses |

```json
{ "type": "citation", "attrs": { "target": "Jq3kV0pXw2aB", "quote": "listening to the waves all afternoon",
  "before": "he sea for a long time, ", "after": " and thinking about noth", "show": "both", "paren": false } }
```

- **The displayed text is derived, not stored.** It is built from the cited entry’s current `title` and `inherent` date whenever it is shown
  (for example `“A Weekend by the Sea” (Dec 5, 2026)`; punctuation and date format follow the interface language), so it follows later changes to either.
  An entry without a title is shown by its date whatever `show` says. If no entry with that `id` exists in the file (it was permanently deleted,
  or the citation was pasted in from another file), the citation is shown as “cited entry no longer exists”. Readers must treat an unknown `show` value as `"date"`.
- **Nothing is written into the cited entry.** A passage is found again by its text: `quote`, `before` and `after` are taken from the cited entry’s plain text
  as defined for the word count and search (one line per text block joined with `\n`, a `hardBreak` is `\n`, any other inline node is U+FFFC),
  with leading and trailing white space left out of `quote`. To locate the passage, search that plain text for `quote`; among several occurrences,
  take the one whose surrounding text agrees best with `before` / `after`. If the passage has since been changed, it is simply not found: the citation then leads to the entry as a whole.
- **In plain text a citation is one U+FFFC**: it counts for no words or characters, can’t be found by search, and leaves a gap in the excerpt.
  It is content all the same: an entry containing nothing but a citation is not empty.

### 4.2 Objects: images, tables and chats

An object is a `figure` node: a body (an `image`, a `table` or a `chat`), then a `caption`. It stands on a line of its own and is only ever a child of `doc` (never inside a list or a table).

```json
{ "type": "figure", "attrs": { "align": "center", "width": null }, "content": [
  { "type": "image", "attrs": { "src": "Qm3xV8tPq0Lr7c2YkJd4hA", "width": 4032, "height": 3024 } },
  { "type": "caption", "content": [ { "type": "text", "text": "The sea at dusk" } ] } ] }
```

| Attribute | Type | Meaning |
| --- | --- | --- |
| `figure.align` | string | `"left"`, `"center"` or `"right"`: where the body sits in the text column. The caption is aligned the same way |
| `figure.width` | number or `null` | The body’s width in CSS pixels at 100 % zoom, as the user dragged it; `null`: the automatic width (an image’s own width, a table as wide as the text, a chat 23 times the default font size). Either way the body is never wider than the text column |
| `image.src` | string | The `id` of the image in the index’s `assets` (section 3.2). An image that isn’t there is shown as missing |
| `image.width`, `image.height` | number | The size in pixels of the image as displayed (for a HEIC photo, of its JPEG copy), with any orientation recorded in the image already applied; used to lay the page out before the image is loaded |
| `table.widths` | array of numbers or `null` | The share of each column, in percent (they add up to about 100); `null`, or a list whose length isn’t the number of columns: all columns equally wide |
| `tableCell.colspan`, `rowspan` | number | How many columns and rows a merged cell spans (1 when not merged). Same on `tableHeader` |
| `chatMessage.side` | string | Who said it: `"them"` (the person named in `chatName`, drawn on the left) or `"me"` (the writer, on the right) |
| `chatMessage.time` | string or `null` | When it was said, shown above the message: local wall-clock time without a time zone, written like an entry’s `inherent` (section 3.2); `null` when it isn’t noted. The app sets it to the minute, so the seconds are `00` |

- A table’s rows all span the same number of columns once `colspan` and `rowspan` are counted; each cell holds one or more paragraphs (no lists, images or tables).
  The header row is the first row made of `tableHeader` cells.
- A chat has exactly two people and holds text only. `chatName` may be empty, and so may any message; the order of the messages is the order of the conversation, whatever their times say:

```json
{ "type": "chat", "content": [
  { "type": "chatName", "content": [ { "type": "text", "text": "Lin" } ] },
  { "type": "chatMessage", "attrs": { "side": "them", "time": "2026-12-05T18:30:00" }, "content": [ { "type": "text", "text": "Are you here yet?" } ] },
  { "type": "chatMessage", "attrs": { "side": "me", "time": null }, "content": [ { "type": "text", "text": "Two more stops" } ] } ] }
```

- **Plain text** (word count, search, excerpts, citations, section 4.1): an image is a line of its own holding one U+FFFC, so it counts for no words; every paragraph in a table cell is a line,
  row by row; the name in a chat is a line, and so is every message (who said it, and when, is not part of the text); the caption is a line after the body. An entry containing nothing but an image, an empty table or an empty chat is not empty.
- `tools/decrypt.py --text` writes an image as `〔图片 <id>.<ext>：caption〕`, a table as one line per row with the cells separated by ` | `, followed by `〔表格：caption〕` when it has a caption,
  and a chat as one line per message, `name：message` or `我：message` (`对方` when the name is empty), with a line such as `〔2026-12-05 18:30〕` before a message that has a time, followed by `〔和name的聊天记录：caption〕`;
  `--images DIR` writes out the images themselves (of a HEIC photo, the photo, not its JPEG copy).

---

## 5. Crash-recovery journal

The journal isn’t part of the `.jp` file; it’s a separate file the app writes in the **application data folder** while running (on macOS: `~/Library/Application Support/日本/recovery/`).
It holds “all unsaved changes relative to the last save”, and it’s deleted after a normal save or when closing with “Don’t Save”.

```
offset  length  content
0       6       magic, ASCII "JPJRNL"
6       1       0x00
7       1       version, currently 1
8       12      GCM nonce
20      12      reserved, all zeros
32      …       ciphertext (AES-256-GCM, key = journal key, AAD = this 32-byte header)
end     16      GCM authentication tag
```

The plaintext is again `uint64_be(length) ‖ content ‖ padding`, with the total file length padded to a multiple of 4096. The content is JSON:

```jsonc
{
  "v": 1,
  "fileId": "…",            // which file it belongs to
  "baseRev": "…",           // which save these changes are based on (matches rev in the index)
  "baseSaveCount": 42,
  "baseSavedAt": 1796742000000,
  "writtenAt": 1796743000000,
  "session": "…",           // random identifier of the session that wrote this journal
  "seq": 53,                // modification steps that session had made when writing the journal
  "path": "/…/journal.jp",  // where the file was when the journal was written
  "categories": [ … ],      // present only if the category list changed (the complete new list)
  "tags": [ … ],            // likewise
  "settings": { … },        // likewise
  "articles": [             // the complete current state of each changed entry
    { "id": "…", "title": "…", "cat": "…", "tags": [], "inherent": "…",
      "created": 0, "edited": 0, "deleted": null, "words": 0, "chars": 0, "excerpt": "…",
      "stars": 2,                                        // as in the index; omitted when it has none
      "notes": [ … ],                                    // all notes on the entry, as in the index (3.3); omitted when it has none
      "doc": "{…JSON string of the document tree…}" }   // doc is omitted when the text didn’t change
  ],
  "purged": ["id of a permanently deleted entry", "…"],
  "assets": [ { "id": "…", "type": "image/png", "size": 81234, "key": "…" } ]
                            // present only if the texts above use images the .jp file doesn’t have yet; as in the index (3.2), without “at”
}
```

Since the key comes from the same password and salt, the journal can’t be read without the password either.

**Images beside the journal.** Images aren’t in the journal itself (it is rewritten every few seconds while the user types, and images can be large).
An image is sealed (section 2.5) the moment it is added, and until the next save the sealed image is a file of its own next to the journal. A save copies it into the image area as it is and removes the file.
Its name is `<A>.<C>.jpa`, where `A` is the first part of the journal’s name (see below) and `C` the first 32 hex characters of SHA-256(`"journal-pad-journal-image:" + fileId + ":" + image id`):
it shows which file it belongs to, but not which image it holds. Its key is only in the journal, which is why nothing has to be done to it when the password changes.
An image that was added but isn’t used by any text (because the insertion was undone, say) keeps its file until the `.jp` file is closed, since a redo may need it.
After a crash, an image file that no journal lists can’t be decrypted any more: it is removed the next time the journal is written or the `.jp` file is closed, or, if there is no journal for that file at all, after a week.
When recovering, an image whose file is missing or has the wrong length is left out: the text that uses it shows it as missing.

**File name**: `<A>.<B>.jpj`, where

```
A = the first 32 hex characters of SHA-256("journal-pad-journal:" + fileId + ":" + the file's real path)
B = the first 8 hex characters of SHA-256("journal-pad-journal-key:" + fileId + ":" + the salt in hex)
```

Both parts mix in `fileId` (which exists only inside the encrypted content), so the file name contains no readable information and can’t be matched to a particular `.jp` file.

- **A journal belongs to “a particular file at a particular location”.** Copying a file, or saving it under another name, gives two independent files, each with its own journal (the same goes for automatic backups, see section 6).
- **After a file is moved or renamed**, its journal is still filed under the old path. When a file being opened has no journal under its own name, the app looks in the recovery folder for a journal “that this key can decrypt and that has the same `fileId`”; it claims that journal as long as the `path` recorded in it doesn’t hold a file with the same key (the same salt), or is this very file under another spelling (only the case of its name was changed).
- **A journal that exists but can’t be read** (no permission, a disk error) is renamed, and the images beside it with it: `A` becomes 32 random hex characters, the rest of each name stays. Nothing owns that name, so nothing overwrites or deletes those files, and the file they belong to finds them again as it would after a move.
- **Old journals left over after a save no longer trigger a prompt.** If the journal’s `session` equals the index’s `writer` and `seq` ≤ `wseq`, the session that wrote the journal later saved successfully, so everything in the journal is already in the file (this happens if the power goes out after a successful save but before the journal has been deleted); the journal is simply discarded. It’s also discarded when its content matches the file exactly.
- **Changing the password**: first write the journal under the name for the “new salt”, with the new key; then replace the `.jp` file; and finally delete the journal under the old name. The image files belong to both and stay as they are. Whichever step the power goes out at, there’s always a journal on disk under the same key as the file; if the new journal can’t be written, the whole password change is abandoned.

---

## 6. Automatic backups

Before the first save that overwrites the file on each calendar day, the app copies the existing file on disk **as is** to
`<application data folder>/backups/<the first 32 characters of SHA-256("journal-pad-backup:" + fileId + ":" + the file's real path)>/YYYY-MM-DD.jp`, keeping the latest 7.
A backup is simply the `.jp` file as it was at that time: copy it elsewhere and open it with the password from that time. When the password is changed, backups encrypted with the old password are removed (the ones made at the file’s current location; if one can’t be removed, the app says so).

Where the file system can clone files (APFS, when the `.jp` file is on the same volume as the application data folder), a backup is a clone: it shares its data with the original on disk and takes up almost no space of its own, however many images there are.
Elsewhere it is a full copy, and then all the backups of a file may take up at most 10 GiB (`BACKUP_COPIES_BYTES` in `src/main/storage/atomic.ts`): older ones are dropped first, and the latest one is always kept.

The app won’t open files in place inside the backups folder (they’re cleaned up regularly), and won’t create or save files into the application data folder either.

---

## 7. Minimal decryption example in Python

```python
import base64, hashlib, hmac, json, struct, unicodedata, zlib
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

def unseal(key, nonce, aad, sealed):
    plain = AESGCM(key).decrypt(nonce, sealed, aad)
    return plain[8 : 8 + struct.unpack(">Q", plain[:8])[0]]

f = open("journal.jp", "rb")
head = f.read(80)
assert head[:6] == b"JNLPAD" and head[7] == 2
log_n, r, p = head[10], head[11], head[12]
salt, kcv, nonce = head[16:48], head[48:64], head[64:76]

pw = unicodedata.normalize("NFC", "your password").encode()
dk = hashlib.scrypt(pw, salt=salt, n=1 << log_n, r=r, p=p, dklen=96, maxmem=2**30)
assert hmac.new(dk[64:], b"journal-pad-key-check-v1", "sha256").digest()[:16] == kcv, "wrong password"

f.seek(80 + struct.unpack(">I", head[76:80])[0] * 65536)  # skip the image area
payload = unseal(dk[:32], nonce, head, f.read())
index_len = struct.unpack(">I", payload[8:12])[0]
index = json.loads(payload[16 : 16 + index_len])
blobs = payload[16 + index_len :]

for a in index["articles"]:
    off, length, codec = a["blob"]
    raw = blobs[off : off + length]
    doc = json.loads(zlib.decompress(raw, -15) if codec == 1 else raw)
    print(a["inherent"], a["title"])

for x in index["assets"]:
    length = -(-(36 + x["size"] + x.get("jpeg", 0)) // 65536) * 65536
    f.seek(80 + x["at"])
    sealed = f.read(length)
    content = unseal(base64.urlsafe_b64decode(x["key"] + "="), sealed[:12], sealed[:12], sealed[12:])
    open(x["id"] + "." + x["type"].split("/")[1], "wb").write(content[: x["size"]])
```
