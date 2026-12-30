"""Checks for documents and voice notes. Everything the sender claims (type,
name, length) may be made up, so files are judged by their contents."""
import codecs
import os
import struct
import unicodedata
import zipfile

MB = 1024 * 1024
MAX_DOCUMENT_SIZE = 20 * MB
MAX_VOICE_SIZE = 10 * MB
MAX_VOICE_SECONDS = 300
MAX_NAME_LENGTH = 120
MAX_ZIP_INDEX = 1 * MB # office files have a few hundred entries at most

OFFICE_PARTS = {".docx": "word/document.xml", ".xlsx": "xl/workbook.xml"}
# Control characters that have no place in a text file; tab, newline, form feed
# and carriage return are fine.
BINARY_BYTES = bytes(set(range(32)) - {9, 10, 12, 13})


def _zip_index_is_small(upload):
    """Reading a zip's index costs memory for every entry it claims, so check its
    size before Python opens it. Office files never need the zip64 form."""
    size = upload.seek(0, os.SEEK_END)
    tail_size = min(size, 65535 + 22 + 20)
    upload.seek(size - tail_size)
    tail = upload.read(tail_size)
    end = tail.rfind(b"PK\x05\x06")
    if end < 0 or len(tail) < end + 22 or tail[max(end - 20, 0):end].startswith(b"PK\x06\x07"):
        return False
    return struct.unpack("<L", tail[end + 12:end + 16])[0] <= MAX_ZIP_INDEX


def _is_office(upload, main_part):
    if not _zip_index_is_small(upload):
        return False
    with zipfile.ZipFile(upload) as archive:
        names = set(archive.namelist())
        if main_part not in names or any(n.lower().endswith("vbaproject.bin") for n in names):
            return False
        with archive.open("[Content_Types].xml") as types:
            return b"macroenabled" not in types.read(MB).lower()


def _is_text(upload):
    upload.seek(0)
    data = upload.read()
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        data = data.decode("utf-16").encode()
    return len(data.translate(None, BINARY_BYTES)) == len(data)


def document_extension(upload):
    """Extension to store a document under if its contents match its name, else None."""
    extension = os.path.splitext(upload.name)[1].lower()
    try:
        if extension == ".pdf":
            upload.seek(0)
            valid = upload.read(5) == b"%PDF-"
        elif extension in OFFICE_PARTS:
            valid = _is_office(upload, OFFICE_PARTS[extension])
        elif extension in (".txt", ".csv"):
            valid = _is_text(upload)
        else:
            valid = False
    except Exception: # zipfile and codecs raise many error types for broken or hostile files
        valid = False
    upload.seek(0)
    return extension if valid else None


def voice_extension(upload):
    upload.seek(0)
    head = upload.read(64)
    upload.seek(0)
    if head.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in head:
        return ".webm"
    if head[4:8] == b"ftyp":
        return ".m4a"
    return None


def display_name(name, extension):
    """The sender's file name, for show only. Drops invisible characters: some
    reverse text, making "exe.pdf" out of something else."""
    stem = os.path.splitext(os.path.basename(name))[0]
    stem = "".join(c for c in stem if unicodedata.category(c)[0] != "C").strip()
    return (stem[:MAX_NAME_LENGTH - len(extension)] or "document") + extension


def voice_seconds(value):
    """Length in seconds, or None if it isn't acceptable."""
    value = str(value or "")
    if not (value.isascii() and value.isdigit() and len(value) < 5):
        return None
    return int(value) if 1 <= int(value) <= MAX_VOICE_SECONDS else None
