# Journal Pad (日本) file format (.jp)

This document fully describes the on-disk format of `.jp` files. The format is public: with the password, the content can be extracted without this app.
[`tools/decrypt.py`](../tools/decrypt.py) is a standalone Python implementation (about 150 lines) written only from this document, and the automated tests use it to cross-check the files the app writes.

Current versions: container version **1**, payload version **2**. All multi-byte integers are **big-endian**.

---

## 1. Design goals

| Goal | Approach |
| --- | --- |
| Without the password, nothing can be learned except “this is a Journal Pad file” and its **approximate size** | All content (entries, titles, tags, categories, times, the number of entries…) is in a single ciphertext block; the total file size is padded up to a multiple of 64 KiB |
| Any tampering or damage is detected | AES-256-GCM authenticated encryption, with the file header as additional authenticated data (AAD) |
| Even weaker passwords are hard to brute-force | scrypt (N = 2¹⁸, r = 8, p = 1): each guess needs about 256 MiB of memory and half a second of CPU |
| Saving never corrupts the file | Every save is “write a temporary file → flush it to disk → read it back and verify → atomic rename” |
| Still readable in ten or twenty years | Only standard algorithms (scrypt, HMAC-SHA-256, AES-256-GCM, DEFLATE, JSON, UTF-8) and a public format |

---

## 2. Overall structure

```
┌──────────────────────── File ────────────────────────┐
│ Header (80 bytes, plaintext, authenticated)          │
├──────────────────────────────────────────────────────┤
│ Ciphertext (AES-256-GCM), same length as plaintext   │
│   plaintext = 8-byte payload length ‖ payload        │
│               ‖ zero padding                         │
├──────────────────────────────────────────────────────┤
│ GCM authentication tag (16 bytes)                    │
└──────────────────────────────────────────────────────┘
Total file length = a multiple of 65536
```

### 2.1 Header (80 bytes)

| Offset | Length | Content |
| ---: | ---: | --- |
| 0 | 6 | Magic, ASCII `JNLPAD` (Journal Pad) |
| 6 | 1 | `0x00` |
| 7 | 1 | Container version, currently `1` |
| 8 | 1 | KDF id: `1` = scrypt |
| 9 | 1 | Cipher id: `1` = AES-256-GCM |
| 10 | 1 | scrypt log₂N (this app writes `18`; 10–20 accepted when reading) |
| 11 | 1 | scrypt r (writes `8`; 1–8 accepted) |
| 12 | 1 | scrypt p (writes `1`; 1–4 accepted) |
| 13 | 3 | Reserved, all zeros |
| 16 | 32 | Salt. Regenerated randomly every time the password is **set / changed** |
| 48 | 16 | Key check value (see 2.3) |
| 64 | 12 | GCM nonce. Regenerated randomly **every time the file is written** |
| 76 | 4 | Reserved, all zeros |

When reading, the KDF parameters are range-checked, so that a malicious file can’t exhaust memory with absurd parameters (within the allowed range, at most 128 × 2²⁰ × 8 = 1 GiB is needed).

### 2.2 Key derivation

```
password bytes = UTF-8( NFC-normalize(password) )
dk             = scrypt(password bytes, salt, N = 2^logN, r, p, output length = 96)
file key       = dk[ 0..32)     ← encrypts the .jp file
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

### 2.4 Encryption

```
plaintext       = uint64_be(payload length) ‖ payload ‖ 0x00 × padding length
ciphertext‖tag  = AES-256-GCM(key = file key, nonce = the 12-byte nonce in the header,
                              AAD = the full 80-byte header, plaintext)
file            = header ‖ ciphertext ‖ tag (16 bytes)
```

The padding length is the smallest non-negative value that makes the total file length a multiple of 65536. The padding is inside the ciphertext, so from the outside you can’t tell which part is padding.

---

## 3. Payload (the decrypted content)

```
offset  length  content
0       4       magic, ASCII "JPDB"
4       4       payload version (uint32, currently 2)
8       4       index length L (uint32)
12      4       reserved, all zeros
16      L       index: UTF-8 encoded JSON
16+L    …       content-block area: the text of every entry and of its earlier versions, and the images, back to back
```

The index holds all the metadata; the text and the images aren’t in the index but are referenced through “content references” pointing into the content-block area. So opening a file only requires parsing the index, and text is read on demand; when saving, unchanged text is copied over as is.

A reader must refuse any other payload version. Version 2 added images (`assets` below); this app doesn’t read version 1.

### 3.1 Content references

`[offset, length, codec]`: the offset from the start of the content-block area, the length in bytes, and the encoding:

| codec | Meaning |
| ---: | --- |
| 0 | Raw UTF-8 text |
| 1 | UTF-8 text compressed with raw DEFLATE (RFC 1951, no zlib/gzip header) |

The decoded text is JSON: the document tree of the entry’s text (see section 4). Several references may point to the same block (for example, a version where only the title changed).
Files containing any other codec value are refused. Images are always stored with codec 0: the block is the image file’s bytes, unchanged.

### 3.2 Index

```jsonc
{
  "v": 2,                      // payload version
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
      "inherent": "2026-12-08T21:30:00",   // entry date: local wall-clock time without a time zone
      "created": 1796738400000,            // creation time (epoch milliseconds)
      "edited": 1796741000000,             // when the current content was last modified
      "deleted": null,                     // when it went into the Trash; null = not deleted
      "words": 1234, "chars": 2345,        // word count, character count (cached values)
      "excerpt": "The first few words…",   // excerpt shown in the list (cached value)
      "modified": [1796739000000, …],      // every modification time (complete record)
      "blob": [0, 812, 1],                 // content reference of the current text
      "assets": ["…"],                     // optional: ids of the images the current text uses (see below)
      "versions": [                        // earlier versions whose full content is still kept, old → new
        { "t": 1796739000000, "title": "The title back then", "words": 900, "blob": [812, 640, 1], "assets": ["…"] }
      ]
    }
  ],
  "assets": [                              // every image in the file, each stored once
    { "id": "Qm3x…", "type": "image/jpeg", "blob": [1452, 2481152, 0] }
  ]
}
```

Notes:

- The **entry date** (`inherent`) is “which day and moment this entry is about”. The user decides it and it’s unrelated to physical time, so it’s stored as a string without a time zone; lexicographic order is chronological order.
- **modified** is appended to on each save: an item is recorded only if the title or the text actually changed (the time is when the content was last edited). Changing only the category, tags or entry date doesn’t count as a modification.
- **versions** holds the “previous version” replaced at each save. To limit file size they’re thinned out automatically: all are kept within 24 hours; between 24 hours and 30 days, the last one in each whole hour is kept; beyond 30 days, the last one of each calendar day is kept. `modified` isn’t affected by thinning.
- The order of categories and tags is the array order (the user can rearrange it).
- **assets** holds the images. An image’s `id` is the first 16 bytes of the SHA-256 of its bytes, in base64url (22 characters), so the same image used any number of times,
  in any number of entries and versions, is stored once. `type` is one of `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif`
  (images in other formats, such as HEIC, are converted to JPEG before they are stored). The text refers to an image by its id (the `image` node, section 4.2).
- The optional **assets** list of an entry or a version names the images its text uses, among those in the file; it is omitted when there are none.
  It is derived from the text, like `words`, and lets a save write only the images that are still used without decompressing every text:
  an image that no entry or kept version uses any more is not written again. A text may refer to an image that isn’t in the file
  (it couldn’t be recovered after a crash, for example); such an image is not listed, and readers show it as missing.

When reading, the index is validated field by field (types, out-of-range references, whether categories/tags/images exist, duplicate ids…), and the file is refused if anything is invalid.

**Size.** A file is read into memory and decrypted in one piece, so it can be at most 2 GiB − 64 KiB; the app refuses to write a larger file rather than write one it couldn’t open.
To keep within that, the images in a file can total at most 1.75 GiB (`ASSET_LIMIT_BYTES` in `src/shared/assets.ts`), each at most 50 MiB.

**Compatibility rule**: when this app saves again, it writes out only the fields it knows, and unknown fields are dropped. So from now on, adding any field whose loss would cause problems requires bumping the payload version.

---

## 4. Document tree of the text

The text is a [ProseMirror](https://prosemirror.net/) document in JSON form.

Nodes:

| type | Description | Attributes |
| --- | --- | --- |
| `doc` | Root node; its children are blocks and objects (`figure`) | |
| `paragraph` | Paragraph | `textAlign`: `"left"` / `"center"` / `"right"` / `"justify"` (see below) |
| `bulletList` | Bulleted list; its children are `listItem` | |
| `orderedList` | Numbered list; its children are `listItem` | `start` (starting number), `type` |
| `listItem` | List item; its children are blocks (lists can nest) | |
| `hardBreak` | Line break within a paragraph | |
| `text` | Text; the content is in the `text` field, the formatting in the `marks` array | |
| `citation` | A citation: an inline link to another entry of the same file, or to a passage in it (see below). It has no content of its own; like text, it can carry `marks` | `target`, `quote`, `before`, `after`, `show`, `paren` |
| `figure` | An object on a line of its own: its body, then its caption (section 4.2). Only a child of `doc` | `align`, `width` |
| `image` | The body of an image figure: refers to an image in `assets` | `src`, `width`, `height` |
| `table` | The body of a table figure; its children are `tableRow` | `widths` |
| `tableRow` | A row of a table; its children are `tableHeader` and `tableCell` | |
| `tableHeader` / `tableCell` | A cell (a header cell is drawn bold, on a light background); its children are paragraphs | `colspan`, `rowspan` |
| `chat` | The body of a chat figure, a conversation between the writer and one other person: a `chatName`, then one or more `chatMessage` | |
| `chatName` | The other person’s name: inline content like a paragraph’s, possibly empty | |
| `chatMessage` | One message: inline content like a paragraph’s | `side` |
| `caption` | The caption of a figure: inline content like a paragraph’s, empty when there is no caption | |

Marks:

| type | Description | Attributes |
| --- | --- | --- |
| `bold` / `italic` / `underline` / `strike` | Bold / italic / underline / strikethrough | |
| `textStyle` | Font and size | `fontFamily`: a CSS font-family value or `null`; `fontSize`: size in points (a number) or `null`. The app never creates a `textStyle` in which both are `null` |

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

Images and tables were added in payload version 2: an app that knows only version 1 refuses to open such a file and asks for an upgrade, rather than open it and drop the images when saving.
Chats were added within version 2: an app that doesn’t know them loses nothing, since it opens an entry that contains one read-only and writes its text back unchanged.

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
| `image.width`, `image.height` | number | The image’s size in pixels, with any orientation recorded in the image already applied; used to lay the page out before the image is loaded |
| `table.widths` | array of numbers or `null` | The share of each column, in percent (they add up to about 100); `null`, or a list whose length isn’t the number of columns: all columns equally wide |
| `tableCell.colspan`, `rowspan` | number | How many columns and rows a merged cell spans (1 when not merged). Same on `tableHeader` |
| `chatMessage.side` | string | Who said it: `"them"` (the person named in `chatName`, drawn on the left) or `"me"` (the writer, on the right) |

- A table’s rows all span the same number of columns once `colspan` and `rowspan` are counted; each cell holds one or more paragraphs (no lists, images or tables).
  The header row is the first row made of `tableHeader` cells.
- A chat has exactly two people and holds text only. `chatName` may be empty, and so may any message; the order of the messages is the order of the conversation:

```json
{ "type": "chat", "content": [
  { "type": "chatName", "content": [ { "type": "text", "text": "Lin" } ] },
  { "type": "chatMessage", "attrs": { "side": "them" }, "content": [ { "type": "text", "text": "Are you here yet?" } ] },
  { "type": "chatMessage", "attrs": { "side": "me" }, "content": [ { "type": "text", "text": "Two more stops" } ] } ] }
```

- **Plain text** (word count, search, excerpts, citations, section 4.1): an image is a line of its own holding one U+FFFC, so it counts for no words; every paragraph in a table cell is a line,
  row by row; the name in a chat is a line, and so is every message (who said it is not part of the text); the caption is a line after the body. An entry containing nothing but an image, an empty table or an empty chat is not empty.
- `tools/decrypt.py --text` writes an image as `〔图片 <id>.<ext>：caption〕`, a table as one line per row with the cells separated by ` | `, followed by `〔表格：caption〕` when it has a caption,
  and a chat as one line per message, `name：message` or `我：message` (`对方` when the name is empty), followed by `〔和name的聊天记录：caption〕`;
  `--images DIR` writes out the images themselves.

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
      "doc": "{…JSON string of the document tree…}" }   // doc is omitted when the text didn’t change
  ],
  "purged": ["id of a permanently deleted entry", "…"],
  "assets": [ { "id": "…", "type": "image/png" } ]   // present only if the texts above use images the .jp file doesn’t have yet
}
```

Since the key comes from the same password and salt, the journal can’t be read without the password either.

**Images beside the journal.** The images listed in `assets` aren’t in the journal itself (it is rewritten every few seconds while the user types, and images can be large).
Each one is a file of its own next to the journal, in the same container (magic `JPJRNL`, journal key), whose plaintext is the image’s bytes; it is padded to a multiple of 65536 bytes, like the `.jp` file.
Its name is the journal’s name without `.jpj`, a dot, the first 32 hex characters of SHA-256(`"journal-pad-journal-image:" + fileId + ":" + image id`), and `.jpa`:
it shows which journal it belongs to, but not which image it holds. An image file is written once, before the first journal that lists it, and removed once no journal lists it;
it is moved to the new key along with the journal when the password changes, and removed together with the journal.
When recovering, an image whose file is missing or doesn’t match its id (SHA-256 of the bytes) is left out: the text that uses it shows it as missing.

**File name**: `<A>.<B>.jpj`, where

```
A = the first 32 hex characters of SHA-256("journal-pad-journal:" + fileId + ":" + the file's real path)
B = the first 8 hex characters of SHA-256("journal-pad-journal-key:" + fileId + ":" + the salt in hex)
```

Both parts mix in `fileId` (which exists only inside the encrypted content), so the file name contains no readable information and can’t be matched to a particular `.jp` file.

- **A journal belongs to “a particular file at a particular location”.** Copying a file, or saving it under another name, gives two independent files, each with its own journal (the same goes for automatic backups, see section 6).
- **After a file is moved or renamed**, its journal is still filed under the old path. When a file being opened has no journal under its own name, the app looks in the recovery folder for a journal “that this key can decrypt and that has the same `fileId`”; it claims that journal as long as the `path` recorded in it doesn’t hold a file with the same key (the same salt).
- **Old journals left over after a save no longer trigger a prompt.** If the journal’s `session` equals the index’s `writer` and `seq` ≤ `wseq`, the session that wrote the journal later saved successfully, so everything in the journal is already in the file (this happens if the power goes out after a successful save but before the journal has been deleted); the journal is simply discarded. It’s also discarded when its content matches the file exactly.
- **Changing the password**: first write the journal (with its images) under the name for the “new salt”, with the new key; then replace the `.jp` file; and finally delete the journal (with its images) under the old name. Whichever step the power goes out at, there’s always a journal on disk under the same key as the file; if the new journal can’t be written, the whole password change is abandoned.

---

## 6. Automatic backups

Before the first save that overwrites the file on each calendar day, the app copies the existing file on disk **as is** to
`<application data folder>/backups/<the first 32 characters of SHA-256("journal-pad-backup:" + fileId + ":" + the file's real path)>/YYYY-MM-DD.jp`, keeping the latest 7.
A backup is simply the `.jp` file as it was at that time: copy it elsewhere and open it with the password from that time. When the password is changed, backups encrypted with the old password are removed.

The app won’t open files in place inside the backups folder (they’re cleaned up regularly), and won’t create or save files into the application data folder either.

---

## 7. Minimal decryption example in Python

```python
import hashlib, hmac, json, struct, unicodedata, zlib
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

data = open("journal.jp", "rb").read()
assert data[:6] == b"JNLPAD"
log_n, r, p = data[10], data[11], data[12]
salt, kcv, nonce = data[16:48], data[48:64], data[64:76]

pw = unicodedata.normalize("NFC", "your password").encode()
dk = hashlib.scrypt(pw, salt=salt, n=1 << log_n, r=r, p=p, dklen=96, maxmem=2**30)
assert hmac.new(dk[64:], b"journal-pad-key-check-v1", "sha256").digest()[:16] == kcv, "wrong password"

plain = AESGCM(dk[:32]).decrypt(nonce, data[80:], data[:80])
payload = plain[8 : 8 + struct.unpack(">Q", plain[:8])[0]]
index_len = struct.unpack(">I", payload[8:12])[0]
index = json.loads(payload[16 : 16 + index_len])
blobs = payload[16 + index_len :]

for a in index["articles"]:
    off, length, codec = a["blob"]
    raw = blobs[off : off + length]
    doc = json.loads(zlib.decompress(raw, -15) if codec == 1 else raw)
    print(a["inherent"], a["title"])
```
