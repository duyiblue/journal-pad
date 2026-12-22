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
  python3 tools/decrypt.py 日记.jp --text 导出目录    # 每篇文章导出为一个纯文本文件
  python3 tools/decrypt.py 日记.jp --images 导出目录  # 把文件里的图片原样导出（文件名是图片的 id）

注意：导出的文件是【未加密】的，请自行妥善保管。
密码默认交互式输入；自动化场景可以用环境变量 JOURNAL_PAD_PASSWORD 传入。
"""

import argparse
import getpass
import hashlib
import hmac
import json
import os
import struct
import sys
import unicodedata
import zlib

FILE_MAGIC = b"JNLPAD"
KCV_LABEL = b"journal-pad-key-check-v1"
PAYLOAD_MAGIC = b"JPDB"
HEADER_SIZE = 80
TAG_SIZE = 16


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


def decrypt_file(data: bytes, password: str) -> bytes:
    """返回解密后的 payload（明文）。"""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if len(data) < HEADER_SIZE + 8 + TAG_SIZE or data[0:6] != FILE_MAGIC or data[6] != 0:
        raise FormatError("不是日本文件")
    version, kdf_id, cipher_id, log_n, r, p = data[7], data[8], data[9], data[10], data[11], data[12]
    if version != 1 or kdf_id != 1 or cipher_id != 1:
        raise FormatError("不支持的容器版本或算法")
    salt, kcv, nonce = data[16:48], data[48:64], data[64:76]

    file_key, _journal_key, check_key = derive_keys(password, salt, log_n, r, p)
    expected_kcv = hmac.new(check_key, KCV_LABEL, hashlib.sha256).digest()[:16]
    if not hmac.compare_digest(kcv, expected_kcv):
        raise FormatError("密码不正确")

    header = data[:HEADER_SIZE]
    try:
        # cryptography 的 AESGCM 要求密文后面紧跟 16 字节标签，文件里正是这样排的。
        plain = AESGCM(file_key).decrypt(nonce, data[HEADER_SIZE:], header)
    except InvalidTag:
        raise FormatError("文件已损坏或被篡改")
    (length,) = struct.unpack(">Q", plain[:8])
    if length > len(plain) - 8:
        raise FormatError("明文长度异常")
    return plain[8 : 8 + length]


def read_blob(blob_area: bytes, ref) -> str:
    offset, length, codec = ref
    raw = blob_area[offset : offset + length]
    if codec == 0:
        return raw.decode("utf-8")
    if codec == 1:
        return zlib.decompress(raw, -15).decode("utf-8")  # raw deflate
    raise FormatError(f"未知的内容编码 {codec}")


def parse_payload(payload: bytes):
    """
    把 payload 还原成一个自包含的字典：索引 + 每篇文章（及各历史版本）的文档 JSON；
    另外返回文件里的图片：id → (MIME 类型, 字节)。
    """
    if payload[0:4] != PAYLOAD_MAGIC:
        raise FormatError("payload 魔数不对")
    version, index_len = struct.unpack(">II", payload[4:12])
    if version != 2:
        raise FormatError("不支持的 payload 版本")
    index = json.loads(payload[16 : 16 + index_len].decode("utf-8"))
    blob_area = payload[16 + index_len :]
    for article in index["articles"]:
        article["doc"] = json.loads(read_blob(blob_area, article.pop("blob")))
        for v in article["versions"]:
            v["doc"] = json.loads(read_blob(blob_area, v.pop("blob")))
    images = {}
    for asset in index["assets"]:
        offset, length, codec = asset.pop("blob")
        if codec != 0:
            raise FormatError(f"图片的编码不对：{codec}")
        images[asset["id"]] = (asset["type"], blob_area[offset : offset + length])
        asset["size"] = length
    return index, images


INLINE = {"text", "hardBreak", "citation"}

IMAGE_EXT = {"image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif"}


def image_name(image_id: str, kind: str) -> str:
    """导出的图片文件叫什么：图片的 id 加上扩展名。"""
    return f"{image_id}.{IMAGE_EXT.get(kind, 'bin')}"

# 被引的那段话里，别的行内对象（比如另一处引用）留下的占位符
OBJECT_PLACEHOLDER = chr(0xFFFC)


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
        flat = " ".join(quote.replace(OBJECT_PLACEHOLDER, " ").split())
        out += f'：“{flat[:60]}{"…" if len(flat) > 60 else ""}”'
    return out + "〕"


def doc_to_text(node: dict, articles: dict = None, images: dict = None) -> str:
    """
    文档 JSON → 纯文本（每个段落一行）。articles：id → 文章，用来写出各处引用指的是哪一篇；
    images：id → (类型, 字节)，用来写出各张图片导出后叫什么（见 --images）。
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

    def line(n):
        return "".join(inline(c) for c in n.get("content") or [])

    def figure(n):
        """
        一个物体（图片、表格或聊天记录，下面可以有一行题注）：图片写成一行说明；表格一行一行写出来，格子之间用 | 隔开；
        聊天记录一条消息一行，前面写着是谁说的，最后一行写明是和谁聊的。
        """
        parts = (n.get("content") or []) + [{}, {}]
        body, caption = parts[0], parts[1]
        title = line(caption).replace("\n", " ")
        if body.get("type") == "image":
            src = (body.get("attrs") or {}).get("src")
            name = image_name(src, pictures[src][0]) if src in pictures else "（已丢失）"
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
                speaker = "我" if (m.get("attrs") or {}).get("side") == "me" else who or "对方"
                lines.append(f"{speaker}：" + line(m).replace("\n", " "))
            lines.append((f"〔和{who}的聊天记录" if who else "〔聊天记录") + (f"：{title}〕" if title else "〕"))

    def walk(n):
        if n["type"] == "figure":
            figure(n)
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


def main() -> int:
    ap = argparse.ArgumentParser(description="解密日本（Journal Pad，.jp）文件")
    ap.add_argument("file")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--list", action="store_true", help="列出所有文章")
    g.add_argument("--json", metavar="OUT", help="把全部内容导出成一个 JSON 文件（'-' 表示标准输出）")
    g.add_argument("--text", metavar="DIR", help="每篇文章导出为一个 .txt 文件")
    g.add_argument("--images", metavar="DIR", help="把文件里的图片原样导出到这个目录")
    args = ap.parse_args()

    with open(args.file, "rb") as f:
        data = f.read()
    password = os.environ.get("JOURNAL_PAD_PASSWORD")
    if password is None:
        password = getpass.getpass("密码: ")
    try:
        db, images = parse_payload(decrypt_file(data, password))
    except FormatError as e:
        print(f"失败：{e}", file=sys.stderr)
        return 1

    cats = {c["id"]: c["name"] for c in db["categories"]}
    tags = {t["id"]: t["name"] for t in db["tags"]}
    articles = sorted(db["articles"], key=lambda a: a["inherent"])

    if args.list:
        for a in articles:
            flag = "（回收站）" if a["deleted"] is not None else ""
            tag_names = "、".join(tags[t] for t in a["tags"])
            print(f'{a["inherent"]}  [{cats[a["cat"]]}]  {a["title"] or "无标题"}{flag}  {a["words"]}字  {tag_names}')
        print(f"共 {len(articles)} 篇", file=sys.stderr)
    elif args.json:
        text = json.dumps(db, ensure_ascii=False, indent=1)
        if args.json == "-":
            sys.stdout.write(text + "\n")
        else:
            with open(args.json, "w", encoding="utf-8") as f:
                f.write(text)
    elif args.images:
        os.makedirs(args.images, exist_ok=True)
        for image_id, (kind, raw) in images.items():
            with open(os.path.join(args.images, image_name(image_id, kind)), "wb") as f:
                f.write(raw)
        print(f"已导出 {len(images)} 张图片到 {args.images}", file=sys.stderr)
    else:
        os.makedirs(args.text, exist_ok=True)
        by_id = {a["id"]: a for a in articles}
        for i, a in enumerate(articles):
            name = f'{a["inherent"][:10]}_{i:05d}_{safe_name(a["title"])}.txt'
            head = [
                f'标题：{a["title"]}',
                f'类别：{cats[a["cat"]]}',
                f'标签：{"、".join(tags[t] for t in a["tags"])}',
                f'固有时间：{a["inherent"]}',
                "",
                "",
            ]
            with open(os.path.join(args.text, name), "w", encoding="utf-8") as f:
                f.write("\n".join(head) + doc_to_text(a["doc"], by_id, images) + "\n")
        print(f"已导出 {len(articles)} 篇到 {args.text}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
