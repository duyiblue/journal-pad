#!/usr/bin/env python3
"""
日本（Journal Pad，.jp）文件的独立解密工具。

它不依赖这个软件本身，只按 docs/FILE_FORMAT.md 里公开的格式说明工作，
目的有两个：
  1. 证明文件格式是开放、可独立实现的 —— 哪怕这个软件将来不在了，只要记得密码，
     用几十行 Python 就能把自己写的全部文字取出来；
  2. 作为自动化测试里的“第二实现”，交叉验证软件写出的文件确实符合格式说明。

依赖：Python 3.8+，以及 `cryptography` 包（pip install cryptography）。

用法：
  python3 tools/decrypt.py 日记.jp --list            # 列出所有文章
  python3 tools/decrypt.py 日记.jp --json out.json   # 导出全部内容（含历史版本）为一个 JSON（图片只列出 id、格式、大小）
  python3 tools/decrypt.py 日记.jp --text 导出目录    # 每篇文章导出为一个纯文本文件，批注写在正文后面
  python3 tools/decrypt.py 日记.jp --images 导出目录  # 把文件里的图片原图导出（文件名是图片的 id）

注意：导出的文件是【未加密】的，请自行妥善保管。
密码默认交互式输入；自动化场景可以用环境变量 JOURNAL_PAD_PASSWORD 传入。
"""

import argparse
import base64
import getpass
import hashlib
import hmac
import json
import os
import struct
import sys
import unicodedata
import zlib
from datetime import datetime

FILE_MAGIC = b"JNLPAD"
KCV_LABEL = b"journal-pad-key-check-v1"
PAYLOAD_MAGIC = b"JPDB"
HEADER_SIZE = 80
NONCE_SIZE = 12
TAG_SIZE = 16
BLOCK = 65536  # 图片区、每一张图片、整个文件的长度都是它的整数倍


class FormatError(Exception):
    pass


def derive_keys(password: str, salt: bytes, log_n: int, r: int, p: int):
    """scrypt → 96 字节 → 文件密钥 / 恢复日志密钥 / 校验密钥。"""
    if not (10 <= log_n <= 20 and 1 <= r <= 8 and 1 <= p <= 4):
        raise FormatError("KDF 参数越界")
    pw = unicodedata.normalize("NFC", password).encode("utf-8")
    n = 1 << log_n
    dk = hashlib.scrypt(pw, salt=salt, n=n, r=r, p=p, dklen=96, maxmem=128 * n * r + (64 << 20))
    return dk[0:32], dk[32:64], dk[64:96]


def unseal(key: bytes, nonce: bytes, head: bytes, sealed: bytes) -> bytes:
    """解开一个密文块：head 是附加数据，sealed 是密文后面跟着 16 字节标签。明文 = 8 字节长度 ‖ 内容 ‖ 填充的 0。"""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    try:
        plain = AESGCM(key).decrypt(nonce, sealed, head)
    except (InvalidTag, ValueError):
        raise FormatError("已损坏或被篡改")
    (length,) = struct.unpack(">Q", plain[:8])
    if length > len(plain) - 8:
        raise FormatError("明文长度异常")
    return plain[8 : 8 + length]


def decrypt_text_block(f, password: str) -> bytes:
    """解开文件末尾的正文块，返回 payload。图片区可能很大，跳过去，不读。"""
    header = f.read(HEADER_SIZE)
    if len(header) < HEADER_SIZE or header[0:6] != FILE_MAGIC or header[6] != 0:
        raise FormatError("不是日本文件")
    version, kdf_id, cipher_id, log_n, r, p = header[7], header[8], header[9], header[10], header[11], header[12]
    if version != 2 or kdf_id != 1 or cipher_id != 1:
        raise FormatError("不支持的容器版本或算法")
    salt, kcv, nonce = header[16:48], header[48:64], header[64:76]
    (image_blocks,) = struct.unpack(">I", header[76:80])

    file_key, _journal_key, check_key = derive_keys(password, salt, log_n, r, p)
    if not hmac.compare_digest(hmac.new(check_key, KCV_LABEL, hashlib.sha256).digest()[:16], kcv):
        raise FormatError("密码不正确")
    f.seek(HEADER_SIZE + image_blocks * BLOCK)
    try:
        return unseal(file_key, nonce, header, f.read())
    except FormatError:
        raise FormatError("文件已损坏或被篡改")


def read_image(f, asset: dict) -> bytes:
    """从图片区取出一张图片的原图。HEIC 照片的原图后面还跟着一份显示用的 JPEG（jpeg 是它的长度），这里不要。"""
    content = asset["size"] + asset.get("jpeg", 0)
    length = -(-(NONCE_SIZE + 8 + content + TAG_SIZE) // BLOCK) * BLOCK
    f.seek(HEADER_SIZE + asset["at"])
    sealed = f.read(length)
    nonce = sealed[:NONCE_SIZE]
    try:
        plain = unseal(base64.urlsafe_b64decode(asset["key"] + "="), nonce, nonce, sealed[NONCE_SIZE:])
    except FormatError as e:
        raise FormatError(f"图片 {asset['id']} {e}")
    if len(plain) != content:
        raise FormatError(f"图片 {asset['id']} 的长度不对")
    return plain[: asset["size"]]


def read_blob(blob_area: bytes, ref) -> str:
    offset, length, codec = ref
    raw = blob_area[offset : offset + length]
    if codec == 0:
        return raw.decode("utf-8")
    if codec == 1:
        return zlib.decompress(raw, -15).decode("utf-8")  # raw deflate
    raise FormatError(f"未知的内容编码 {codec}")


def parse_payload(payload: bytes) -> dict:
    """
    把 payload 还原成一个自包含的字典：索引 + 每篇文章（及各历史版本）的文档 JSON。
    图片只有索引里的记录（assets），字节在图片区，要用时凭记录去取（read_image）。
    """
    if payload[0:4] != PAYLOAD_MAGIC:
        raise FormatError("payload 魔数不对")
    version, index_len = struct.unpack(">II", payload[4:12])
    if version not in (3, 4, 5, 6):  # 版本 4 多了批注，版本 5 多了聊天记录里消息的日期和时间，版本 6 多了星，没有别的变化
        raise FormatError("不支持的 payload 版本")
    index = json.loads(payload[16 : 16 + index_len].decode("utf-8"))
    blob_area = payload[16 + index_len :]
    for article in index["articles"]:
        article["doc"] = json.loads(read_blob(blob_area, article.pop("blob")))
        for v in article["versions"]:
            v["doc"] = json.loads(read_blob(blob_area, v.pop("blob")))
    return index


INLINE = {"text", "hardBreak", "citation"}

IMAGE_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/heic": "heic",
}


def image_name(image_id: str, kind: str) -> str:
    """导出的图片文件叫什么：图片的 id 加上扩展名。"""
    return f"{image_id}.{IMAGE_EXT.get(kind, 'bin')}"

# 被引的那段话里，别的行内对象（比如另一处引用）留下的占位符
OBJECT_PLACEHOLDER = chr(0xFFFC)


def brief(quote: str) -> str:
    """一段原文缩成一行，最多 60 个字符。"""
    flat = " ".join(quote.replace(OBJECT_PLACEHOLDER, " ").split())
    return flat[:60] + ("…" if len(flat) > 60 else "")


def cite_text(attrs: dict, articles: dict) -> str:
    """一处引用（citation，指向另一篇文章或其中一段话）在导出的纯文本里写成什么。"""
    target_id = attrs.get("target")
    target = articles.get(target_id) if isinstance(target_id, str) else None
    if target is None:
        return "〔引用：已不存在的文章〕"
    name = f'《{target["title"]}》' if target["title"] else "无标题"
    out = f'〔引用：{name}，{target["inherent"][:10]}'
    quote = attrs.get("quote")
    if isinstance(quote, str) and quote:
        out += f"：“{brief(quote)}”"
    return out + "〕"


def notes_to_text(notes: list) -> str:
    """一篇文章的批注：每条先写明是什么时候写的、批的是哪段话，再写批注本身。"""
    out = []
    for note in sorted(notes, key=lambda n: n["createdAt"]):
        when = datetime.fromtimestamp(note["createdAt"] / 1000).strftime("%Y-%m-%d %H:%M")
        passage = note["passage"]
        if passage is None:
            what = "批整篇"
        else:
            what = f'批“{brief(passage["quote"]) or "图片"}”' + ("" if passage["at"] is not None else "，正文里已经没有这段话")
        out.append(f'〔批注 {when}，{what}〕\n{note["text"]}')
    return "\n\n".join(out)


def doc_to_text(node: dict, articles: dict = None, images: dict = None) -> str:
    """
    文档 JSON → 纯文本（每个段落一行）。articles：id → 文章，用来写出各处引用指的是哪一篇；
    images：id → 类型，用来写出各张图片导出后叫什么（见 --images）。
    """
    lines = []
    known = articles or {}
    pictures = images or {}

    def inline(c):
        if c["type"] == "text":
            return c.get("text", "")
        if c["type"] == "citation":
            return cite_text(c.get("attrs") or {}, known)
        return "\n"

    def link_of(c):
        return next((m["attrs"]["href"] for m in c.get("marks") or [] if m["type"] == "link"), None)

    def line(n):
        """一行字。一处链接显示的不是网址的，后面写上它的网址；里面有几个字加粗的，在文档里分成好几截，还是一处。"""
        out, href, start = "", None, 0
        for c in (n.get("content") or []) + [{"type": "text"}]:
            if link_of(c) != href:
                if href and out[start:] != href:
                    out += f"〔{href}〕"
                href, start = link_of(c), len(out)
            out += inline(c)
        return out

    def figure(n):
        """
        一个物体（图片、表格或聊天记录，下面可以有一行题注）：图片写成一行说明；表格一行一行写出来，格子之间用 | 隔开；
        聊天记录一条消息一行，前面写着是谁说的（标着日期和时间的，写在它上面一行），最后一行写明是和谁聊的。
        """
        parts = (n.get("content") or []) + [{}, {}]
        body, caption = parts[0], parts[1]
        title = line(caption).replace("\n", " ")
        if body.get("type") == "image":
            src = (body.get("attrs") or {}).get("src")
            name = image_name(src, pictures[src]) if src in pictures else "（已丢失）"
            lines.append(f"〔图片 {name}：{title}〕" if title else f"〔图片 {name}〕")
        elif body.get("type") == "table":
            for row in body.get("content") or []:
                cells = [" ".join(line(p) for p in cell.get("content") or []).replace("\n", " ") for cell in row.get("content") or []]
                lines.append(" | ".join(cells))
            if title:
                lines.append(f"〔表格：{title}〕")
        elif body.get("type") == "chat":
            name, *messages = body.get("content") or [{}]
            who = line(name).replace("\n", " ")
            for m in messages:
                attrs = m.get("attrs") or {}
                if attrs.get("time"):
                    lines.append(f'〔{attrs["time"][:16].replace("T", " ")}〕')
                speaker = "我" if attrs.get("side") == "me" else who or "对方"
                lines.append(f"{speaker}：" + line(m).replace("\n", " "))
            lines.append((f"〔和{who}的聊天记录" if who else "〔聊天记录") + (f"：{title}〕" if title else "〕"))

    def walk(n):
        if n["type"] == "figure":
            figure(n)
            return
        if n["type"] == "horizontalRule":
            lines.append("---")
            return
        children = n.get("content") or []
        if n["type"] != "doc" and all(c["type"] in INLINE for c in children):
            lines.append(line(n))
            return
        for c in children:
            walk(c)

    walk(node)
    return "\n".join(lines)


def safe_name(s: str) -> str:
    keep = "".join("_" if ch in '\\/:*?"<>|\n\r\t' else ch for ch in s).strip()
    return keep[:80] or "无标题"


def export_images(f, assets: list, directory: str) -> int:
    """一张一张导出：文件里图片再多，内存里也只有一张。坏了的那张说一声，别的照样导出。"""
    os.makedirs(directory, exist_ok=True)
    failed = 0
    for asset in assets:
        try:
            raw = read_image(f, asset)
        except FormatError as e:
            print(f"失败：{e}", file=sys.stderr)
            failed += 1
            continue
        with open(os.path.join(directory, image_name(asset["id"], asset["type"])), "wb") as out:
            out.write(raw)
    print(f"已导出 {len(assets) - failed} 张图片到 {directory}", file=sys.stderr)
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(description="解密日本（Journal Pad，.jp）文件")
    ap.add_argument("file")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--list", action="store_true", help="列出所有文章")
    g.add_argument("--json", metavar="OUT", help="把全部内容导出成一个 JSON 文件（'-' 表示标准输出）")
    g.add_argument("--text", metavar="DIR", help="每篇文章导出为一个 .txt 文件")
    g.add_argument("--images", metavar="DIR", help="把文件里的图片原图导出到这个目录")
    args = ap.parse_args()

    password = os.environ.get("JOURNAL_PAD_PASSWORD")
    if password is None:
        password = getpass.getpass("密码: ")
    with open(args.file, "rb") as f:
        try:
            db = parse_payload(decrypt_text_block(f, password))
        except FormatError as e:
            print(f"失败：{e}", file=sys.stderr)
            return 1
        if args.images:
            return export_images(f, db["assets"], args.images)

    cats = {c["id"]: c["name"] for c in db["categories"]}
    tags = {t["id"]: t["name"] for t in db["tags"]}
    articles = sorted(db["articles"], key=lambda a: a["inherent"])

    if args.list:
        for a in articles:
            flag = "（回收站）" if a["deleted"] is not None else ""
            tag_names = "、".join(tags[t] for t in a["tags"])
            stars = "  " + "★" * a["stars"] if a.get("stars") else ""
            notes = f'  批注{len(a["notes"])}条' if a.get("notes") else ""
            print(f'{a["inherent"]}  [{cats[a["cat"]]}]  {a["title"] or "无标题"}{flag}{stars}  {a["words"]}字{notes}  {tag_names}')
        print(f"共 {len(articles)} 篇", file=sys.stderr)
    elif args.json:
        for asset in db["assets"]:
            del asset["key"], asset["at"]  # 图片不在 JSON 里，它在文件里的位置和密钥也就没有用处
        text = json.dumps(db, ensure_ascii=False, indent=1)
        if args.json == "-":
            sys.stdout.write(text + "\n")
        else:
            with open(args.json, "w", encoding="utf-8") as f:
                f.write(text)
    else:
        os.makedirs(args.text, exist_ok=True)
        by_id = {a["id"]: a for a in articles}
        images = {x["id"]: x["type"] for x in db["assets"]}
        for i, a in enumerate(articles):
            name = f'{a["inherent"][:10]}_{i:05d}_{safe_name(a["title"])}.txt'
            head = [
                f'标题：{a["title"]}',
                f'类别：{cats[a["cat"]]}',
                f'标签：{"、".join(tags[t] for t in a["tags"])}',
                f'星：{"★" * a.get("stars", 0)}',
                f'固有时间：{a["inherent"]}',
                "",
                "",
            ]
            body = doc_to_text(a["doc"], by_id, images)
            if a.get("notes"):
                body += "\n\n\n" + notes_to_text(a["notes"])
            with open(os.path.join(args.text, name), "w", encoding="utf-8") as f:
                f.write("\n".join(head) + body + "\n")
        print(f"已导出 {len(articles)} 篇到 {args.text}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
