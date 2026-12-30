import path from 'node:path';
import zlib from 'node:zlib';
import type {
  ApkMetadata,
  ArchiveEntrySummary,
  FileCategory,
  FileMetadataRecord,
} from './types.ts';
import { runUniversalMetadataExtraction } from './metadataExtractor.ts';

interface SignatureResult {
  detectedMime: string;
  detectedSignature: string;
  signatureVerified: boolean;
  category: FileCategory;
  extensionMismatch: boolean;
}

const EXT_TO_CATEGORY: Record<string, FileCategory> = {
  jpg: 'photos',
  jpeg: 'photos',
  png: 'photos',
  webp: 'photos',
  gif: 'photos',
  bmp: 'photos',
  svg: 'photos',
  heic: 'photos',
  avif: 'photos',
  mp4: 'videos',
  mkv: 'videos',
  mov: 'videos',
  webm: 'videos',
  avi: 'videos',
  mp3: 'audio',
  wav: 'audio',
  flac: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  aac: 'audio',
  apk: 'apps',
  aab: 'apps',
  exe: 'apps',
  msi: 'apps',
  dmg: 'apps',
  deb: 'apps',
  ipa: 'apps',
  pdf: 'documents',
  doc: 'documents',
  docx: 'documents',
  xls: 'documents',
  xlsx: 'documents',
  ppt: 'documents',
  pptx: 'documents',
  epub: 'documents',
  txt: 'documents',
  md: 'documents',
  csv: 'documents',
  json: 'documents',
  xml: 'documents',
  ico: 'photos',
  html: 'documents',
  htm: 'documents',
  zip: 'archives',
  rar: 'archives',
  '7z': 'archives',
  tar: 'archives',
  gz: 'archives',
};

const EXT_MIME_FALLBACK: Record<string, string> = {
  apk: 'application/vnd.android.package-archive',
  aab: 'application/octet-stream',
  ipa: 'application/octet-stream',
  exe: 'application/vnd.microsoft.portable-executable',
  dll: 'application/vnd.microsoft.portable-executable',
  ico: 'image/x-icon',
  html: 'text/html',
  htm: 'text/html',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  epub: 'application/epub+zip',
  json: 'application/json',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  svg: 'image/svg+xml',
  mkv: 'video/x-matroska',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export function getExtension(filename: string): string {
  const ext = path.extname(filename).replace(/^\./, '').toLowerCase();
  return ext.slice(0, 24);
}

export function detectFileSignature(
  buffer: Buffer,
  filename: string,
  claimedMime: string,
): SignatureResult {
  const ext = getExtension(filename);
  const head = buffer.subarray(0, 64);

  let detectedMime = claimedMime || EXT_MIME_FALLBACK[ext] || 'application/octet-stream';
  let detectedSignature = 'Unknown / Raw Binary';
  let signatureVerified = false;
  let extensionMismatch = false;

  const startsWith = (bytes: number[], offset = 0) =>
    head.length >= offset + bytes.length && bytes.every((b, idx) => head[offset + idx] === b);
  const ascii = (offset: number, len: number) => head.subarray(offset, offset + len).toString('ascii');

  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    detectedMime = 'image/png';
    detectedSignature = 'PNG Image (89 50 4E 47)';
    signatureVerified = true;
    extensionMismatch = !['png', 'apng'].includes(ext);
  } else if (startsWith([0xff, 0xd8, 0xff])) {
    detectedMime = 'image/jpeg';
    detectedSignature = 'JPEG Image (FF D8 FF)';
    signatureVerified = true;
    extensionMismatch = !['jpg', 'jpeg', 'jfif'].includes(ext);
  } else if (startsWith([0x47, 0x49, 0x46, 0x38]) && (head[4] === 0x37 || head[4] === 0x39)) {
    detectedMime = 'image/gif';
    detectedSignature = `GIF Image (${ascii(0, 6)})`;
    signatureVerified = true;
    extensionMismatch = ext !== 'gif';
  } else if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    detectedMime = 'image/webp';
    detectedSignature = 'WebP Container (RIFF/WEBP)';
    signatureVerified = true;
    extensionMismatch = ext !== 'webp';
  } else if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') {
    detectedMime = 'audio/wav';
    detectedSignature = 'WAVE Audio (RIFF/WAVE)';
    signatureVerified = true;
    extensionMismatch = ext !== 'wav';
  } else if (ascii(0, 5) === '%PDF-') {
    detectedMime = 'application/pdf';
    detectedSignature = `PDF Document (${ascii(0, 8).trim()})`;
    signatureVerified = true;
    extensionMismatch = ext !== 'pdf';
  } else if (startsWith([0x50, 0x4b, 0x03, 0x04]) || startsWith([0x50, 0x4b, 0x05, 0x06])) {
    signatureVerified = true;
    if (ext === 'apk') {
      detectedMime = 'application/vnd.android.package-archive';
      detectedSignature = 'APK Package (ZIP/PK)';
    } else if (ext === 'aab') {
      detectedMime = 'application/octet-stream';
      detectedSignature = 'Android App Bundle (ZIP/PK)';
    } else if (ext === 'docx') {
      detectedMime = EXT_MIME_FALLBACK.docx;
      detectedSignature = 'OOXML Document (ZIP/PK)';
    } else if (ext === 'xlsx') {
      detectedMime = EXT_MIME_FALLBACK.xlsx;
      detectedSignature = 'OOXML Spreadsheet (ZIP/PK)';
    } else if (ext === 'pptx') {
      detectedMime = EXT_MIME_FALLBACK.pptx;
      detectedSignature = 'OOXML Presentation (ZIP/PK)';
    } else if (ext === 'epub') {
      detectedMime = EXT_MIME_FALLBACK.epub;
      detectedSignature = 'EPUB E-Book (ZIP/PK)';
    } else {
      detectedMime = 'application/zip';
      detectedSignature = 'ZIP Archive (50 4B 03 04)';
      extensionMismatch = !['zip', 'jar', 'whl', 'xpi', 'cbz'].includes(ext);
    }
  } else if (startsWith([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    detectedMime = 'application/vnd.rar';
    detectedSignature = 'RAR Archive (Rar!)';
    signatureVerified = true;
    extensionMismatch = ext !== 'rar';
  } else if (startsWith([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    detectedMime = 'application/x-7z-compressed';
    detectedSignature = '7-Zip Archive';
    signatureVerified = true;
    extensionMismatch = ext !== '7z';
  } else if (startsWith([0x4d, 0x5a])) {
    detectedMime = 'application/vnd.microsoft.portable-executable';
    detectedSignature = 'Windows PE Executable (MZ)';
    signatureVerified = true;
    extensionMismatch = !['exe', 'dll', 'msi', 'sys', 'scr'].includes(ext);
  } else if (startsWith([0x7f, 0x45, 0x4c, 0x46])) {
    detectedMime = 'application/x-elf';
    detectedSignature = 'ELF Binary';
    signatureVerified = true;
  } else if (startsWith([0x1a, 0x45, 0xdf, 0xa3])) {
    detectedMime = ext === 'webm' ? 'video/webm' : 'video/x-matroska';
    detectedSignature = 'Matroska / WebM (EBML)';
    signatureVerified = true;
  } else if (head.length >= 12 && ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4).trim();
    detectedMime = ['m4a', 'm4b'].includes(ext) ? 'audio/mp4' : 'video/mp4';
    detectedSignature = `ISO Base Media (ftyp ${brand})`;
    signatureVerified = true;
  } else if (startsWith([0x49, 0x44, 0x33]) || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) {
    detectedMime = 'audio/mpeg';
    detectedSignature = startsWith([0x49, 0x44, 0x33]) ? 'MP3 Audio (ID3v2)' : 'MPEG Audio Frame';
    signatureVerified = true;
    extensionMismatch = !['mp3', 'mp2', 'mpga'].includes(ext);
  } else if (ascii(0, 4) === 'fLaC') {
    detectedMime = 'audio/flac';
    detectedSignature = 'FLAC Audio (fLaC)';
    signatureVerified = true;
  } else if (ascii(0, 4) === 'OggS') {
    detectedMime = 'audio/ogg';
    detectedSignature = 'Ogg Container (OggS)';
    signatureVerified = true;
  } else if (ext === 'json') {
    detectedMime = 'application/json';
    detectedSignature = 'JSON Document';
    try {
      JSON.parse(buffer.subarray(0, Math.min(buffer.length, 256 * 1024)).toString('utf8'));
      signatureVerified = true;
    } catch {
      signatureVerified = false;
    }
  } else if (startsWith([0x00, 0x00, 0x01, 0x00])) {
    detectedMime = 'image/x-icon';
    detectedSignature = 'Windows Icon (ICO)';
    signatureVerified = true;
  } else if (ext === 'svg' && buffer.subarray(0, 512).toString('utf8').includes('<svg')) {
    detectedMime = 'image/svg+xml';
    detectedSignature = 'SVG Vector Graphic';
    signatureVerified = true;
  } else if (
    ['html', 'htm'].includes(ext) ||
    /^\s*(<!doctype\s+html|<html[\s>])/i.test(buffer.subarray(0, 256).toString('utf8'))
  ) {
    detectedMime = 'text/html';
    detectedSignature = 'HTML Document';
    signatureVerified = true;
  } else if (head.length >= 16 && ascii(0, 15) === 'SQLite format 3') {
    detectedMime = 'application/vnd.sqlite3';
    detectedSignature = 'SQLite 3 Database';
    signatureVerified = true;
  } else if (startsWith([0x00, 0x61, 0x73, 0x6d])) {
    detectedMime = 'application/wasm';
    detectedSignature = 'WebAssembly Binary';
    signatureVerified = true;
  } else if (['txt', 'md', 'csv', 'xml', 'log', 'yaml', 'yml', 'ts', 'js'].includes(ext)) {
    detectedMime = EXT_MIME_FALLBACK[ext] || 'text/plain';
    detectedSignature = 'UTF-8 Text';
    signatureVerified = true;
  }

  let category: FileCategory = EXT_TO_CATEGORY[ext] || 'other';
  if (signatureVerified) {
    if (detectedMime.startsWith('image/')) category = 'photos';
    else if (detectedMime.startsWith('video/')) category = 'videos';
    else if (detectedMime.startsWith('audio/')) category = 'audio';
    else if (detectedMime === 'application/pdf') category = 'documents';
    else if (['apk', 'aab', 'exe', 'msi'].includes(ext)) category = 'apps';
    else if (
      ['docx', 'xlsx', 'pptx', 'epub'].includes(ext) &&
      detectedMime.includes('officedocument') ||
      detectedMime === 'application/epub+zip'
    ) {
      category = 'documents';
    }
  }

  return {
    detectedMime,
    detectedSignature,
    signatureVerified,
    category,
    extensionMismatch,
  };
}

// Parse PNG / JPEG / GIF / WEBP dimensions directly from buffer
function parseImageDimensions(buffer: Buffer, mime: string): { width?: number; height?: number } {
  try {
    if (mime === 'image/png' && buffer.length >= 24) {
      return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
      };
    }
    if (mime === 'image/gif' && buffer.length >= 10) {
      return {
        width: buffer.readUInt16LE(6),
        height: buffer.readUInt16LE(8),
      };
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buffer.length) {
        if (buffer[i] !== 0xff) break;
        const marker = buffer[i + 1];
        if (marker === 0xd8 || marker === 0xd9) {
          i += 2;
          continue;
        }
        const len = buffer.readUInt16BE(i + 2);
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2
        ) {
          return {
            height: buffer.readUInt16BE(i + 5),
            width: buffer.readUInt16BE(i + 7),
          };
        }
        if (len < 2) break;
        i += 2 + len;
      }
    }
    if (mime === 'image/webp' && buffer.length >= 30) {
      const chunk = buffer.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        return {
          width: 1 + buffer.readUIntLE(24, 3),
          height: 1 + buffer.readUIntLE(27, 3),
        };
      }
      if (chunk === 'VP8 ' && buffer.length >= 30) {
        return {
          width: buffer.readUInt16LE(26) & 0x3fff,
          height: buffer.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunk === 'VP8L' && buffer.length >= 25) {
        const b0 = buffer[21];
        const b1 = buffer[22];
        const b2 = buffer[23];
        const b3 = buffer[24];
        return {
          width: 1 + (((b1 & 0x3f) << 8) | b0),
          height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
        };
      }
    }
  } catch {
    return {};
  }
  return {};
}

// Parse WAV duration / sample rate / channels
function parseWavMetadata(buffer: Buffer): { durationSec?: number; sampleRate?: number; channels?: number } {
  if (buffer.length < 44) return {};
  const channels = buffer.readUInt16LE(22);
  const sampleRate = buffer.readUInt32LE(24);
  const byteRate = buffer.readUInt32LE(28);
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'data' && byteRate > 0) {
      return {
        channels,
        sampleRate,
        durationSec: Math.round((size / byteRate) * 10) / 10,
      };
    }
    offset += 8 + size + (size % 2);
  }
  return { channels, sampleRate };
}

// Parse MP3 ID3v2 title/artist/album tags + embedded APIC cover art
function parseId3Tags(buffer: Buffer): {
  title?: string;
  artist?: string;
  album?: string;
  cover?: { buffer: Buffer; mimeType: string };
} {
  if (buffer.length < 10 || buffer.subarray(0, 3).toString('ascii') !== 'ID3') return {};
  const major = buffer[3];
  const tagSize =
    ((buffer[6] & 0x7f) << 21) |
    ((buffer[7] & 0x7f) << 14) |
    ((buffer[8] & 0x7f) << 7) |
    (buffer[9] & 0x7f);
  const end = Math.min(buffer.length, 10 + tagSize);
  let pos = 10;
  const result: {
    title?: string;
    artist?: string;
    album?: string;
    cover?: { buffer: Buffer; mimeType: string };
  } = {};

  while (pos + 10 <= end) {
    const frameId = buffer.subarray(pos, pos + 4).toString('ascii');
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize =
      major === 4
        ? ((buffer[pos + 4] & 0x7f) << 21) |
          ((buffer[pos + 5] & 0x7f) << 14) |
          ((buffer[pos + 6] & 0x7f) << 7) |
          (buffer[pos + 7] & 0x7f)
        : buffer.readUInt32BE(pos + 4);
    if (frameSize <= 1 || pos + 10 + frameSize > end) break;
    const payload = buffer.subarray(pos + 10, pos + 10 + frameSize);

    if (frameId === 'APIC' && !result.cover && payload.length > 20) {
      const encoding = payload[0];
      const mimeEnd = payload.indexOf(0, 1);
      if (mimeEnd > 1 && mimeEnd < 64) {
        let mime = payload.subarray(1, mimeEnd).toString('ascii').toLowerCase() || 'image/jpeg';
        if (mime === 'image/jpg') mime = 'image/jpeg';
        let cursor = mimeEnd + 2; // Skip null + picture type byte
        if (encoding === 1 || encoding === 2) {
          // UTF-16 null-terminated description (2 zero bytes)
          while (cursor + 1 < payload.length && !(payload[cursor] === 0 && payload[cursor + 1] === 0)) {
            cursor += 2;
          }
          cursor += 2;
        } else {
          const descEnd = payload.indexOf(0, cursor);
          cursor = descEnd >= 0 ? descEnd + 1 : cursor;
        }
        if (cursor < payload.length && mime.startsWith('image/')) {
          const imgBuf = payload.subarray(cursor);
          if (imgBuf.length > 64 && imgBuf.length <= 2 * 1024 * 1024) {
            result.cover = { buffer: Buffer.from(imgBuf), mimeType: mime };
          }
        }
      }
    } else if (frameId === 'TIT2' || frameId === 'TPE1' || frameId === 'TALB') {
      const encoding = payload[0];
      let text =
        encoding === 1 || encoding === 2
          ? payload.subarray(1).toString('utf16le').replace(/^\ufeff/, '')
          : payload.subarray(1).toString('utf8');
      text = text.replace(/\0/g, '').trim();
      if (frameId === 'TIT2' && text) result.title = text.slice(0, 120);
      if (frameId === 'TPE1' && text) result.artist = text.slice(0, 120);
      if (frameId === 'TALB' && text) result.album = text.slice(0, 120);
    }
    pos += 10 + frameSize;
  }
  return result;
}

// Parse PDF metadata (title, author, page count)
function parsePdfMetadata(buffer: Buffer): { title?: string; author?: string; pageCount?: number } {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4 * 1024 * 1024)).toString('latin1');
  const pages = sample.match(/\/Type\s*\/Page\b/g);
  const titleMatch = sample.match(/\/Title\s*\(([^)]{1,200})\)/);
  const authorMatch = sample.match(/\/Author\s*\(([^)]{1,200})\)/);
  return {
    pageCount: pages ? pages.length : undefined,
    title: titleMatch ? titleMatch[1].trim() : undefined,
    author: authorMatch ? authorMatch[1].trim() : undefined,
  };
}

// Parse MP4 mvhd box duration
function parseMp4Duration(buffer: Buffer): { durationSec?: number } {
  const idx = buffer.indexOf(Buffer.from('mvhd', 'ascii'));
  if (idx < 0 || idx + 28 >= buffer.length) return {};
  const version = buffer[idx + 4];
  if (version === 0 && idx + 24 <= buffer.length) {
    const timescale = buffer.readUInt32BE(idx + 16);
    const duration = buffer.readUInt32BE(idx + 20);
    if (timescale > 0) return { durationSec: Math.round((duration / timescale) * 10) / 10 };
  } else if (version === 1 && idx + 36 <= buffer.length) {
    const timescale = buffer.readUInt32BE(idx + 24);
    const duration = Number(buffer.readBigUInt64BE(idx + 28));
    if (timescale > 0) return { durationSec: Math.round((duration / timescale) * 10) / 10 };
  }
  return {};
}

interface ParsedZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const MAX_ZIP_ENTRIES = 1000;
const MAX_ZIP_DISPLAY = 60;
const MAX_SINGLE_EXTRACT_BYTES = 2 * 1024 * 1024; // 2MB zip-bomb guard

function sanitizeEntryName(name: string): string {
  return name.replace(/\\/g, '/').replace(/^(\.\.\/)+/, '').replace(/^\/+/, '');
}

function readZipDirectory(buffer: Buffer): { entries: ParsedZipEntry[]; truncated: boolean } {
  // Locate End of Central Directory (0x06054b50) within last 65KB
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return { entries: [], truncated: false };

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries: ParsedZipEntry[] = [];
  let pos = cdOffset;
  let truncated = totalEntries > MAX_ZIP_ENTRIES;

  for (let i = 0; i < Math.min(totalEntries, MAX_ZIP_ENTRIES); i++) {
    if (pos + 46 > buffer.length) break;
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const rawName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.push({
      name: sanitizeEntryName(rawName),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, truncated };
}

function extractZipEntrySafe(buffer: Buffer, entry: ParsedZipEntry): Buffer | null {
  try {
    if (entry.uncompressedSize > MAX_SINGLE_EXTRACT_BYTES) return null;
    if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 100) {
      // Anti-zip-bomb ratio limit
      return null;
    }
    const off = entry.localHeaderOffset;
    if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) return null;
    const nameLen = buffer.readUInt16LE(off + 26);
    const extraLen = buffer.readUInt16LE(off + 28);
    const dataStart = off + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buffer.length) return null;
    const raw = buffer.subarray(dataStart, dataEnd);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_SINGLE_EXTRACT_BYTES });
    return null;
  } catch {
    return null;
  }
}

// Lightweight Android Binary XML (AXML) inspector for AndroidManifest.xml
function parseAndroidBinaryManifest(axml: Buffer): Partial<ApkMetadata> {
  if (axml.length < 16 || axml.readUInt16LE(0) !== 0x0003) return {};
  let offset = axml.readUInt16LE(2);
  const strings: string[] = [];
  const meta: Partial<ApkMetadata> = { permissionsCount: 0 };

  while (offset + 8 <= axml.length) {
    const chunkType = axml.readUInt16LE(offset);
    const chunkSize = axml.readUInt32LE(offset + 4);
    if (chunkSize < 8 || offset + chunkSize > axml.length) break;

    if (chunkType === 0x0001 && offset + 28 <= axml.length) {
      // String pool
      const stringCount = axml.readUInt32LE(offset + 8);
      const flags = axml.readUInt32LE(offset + 16);
      const stringsStart = axml.readUInt32LE(offset + 20);
      const isUtf8 = (flags & (1 << 8)) !== 0;

      for (let i = 0; i < Math.min(stringCount, 2000); i++) {
        const idxPos = offset + 28 + i * 4;
        if (idxPos + 4 > axml.length) break;
        const strOff = offset + stringsStart + axml.readUInt32LE(idxPos);
        if (strOff >= axml.length) {
          strings.push('');
          continue;
        }
        if (isUtf8) {
          let p = strOff;
          // Skip UTF-16 length (1 or 2 bytes)
          p += (axml[p] & 0x80) ? 2 : 1;
          // Read UTF-8 length
          let byteLen = axml[p++];
          if (byteLen & 0x80) byteLen = ((byteLen & 0x7f) << 8) | axml[p++];
          strings.push(axml.subarray(p, Math.min(p + byteLen, axml.length)).toString('utf8'));
        } else {
          let charLen = axml.readUInt16LE(strOff);
          let p = strOff + 2;
          if (charLen & 0x8000) {
            charLen = ((charLen & 0x7fff) << 16) | axml.readUInt16LE(p);
            p += 2;
          }
          strings.push(axml.subarray(p, Math.min(p + charLen * 2, axml.length)).toString('utf16le'));
        }
      }
    } else if (chunkType === 0x0102 && offset + 36 <= axml.length) {
      // START_ELEMENT
      const nameIdx = axml.readInt32LE(offset + 20);
      const elemName = strings[nameIdx] || '';
      const attrStart = axml.readUInt16LE(offset + 24);
      const attrSize = axml.readUInt16LE(offset + 26);
      const attrCount = axml.readUInt16LE(offset + 28);

      if (elemName === 'uses-permission') {
        meta.permissionsCount = (meta.permissionsCount ?? 0) + 1;
      }

      const attrBase = offset + 16 + attrStart;
      for (let a = 0; a < attrCount; a++) {
        const p = attrBase + a * attrSize;
        if (p + 20 > axml.length) break;
        const aName = strings[axml.readInt32LE(p + 4)] || '';
        const rawValIdx = axml.readInt32LE(p + 8);
        const valType = axml[p + 15];
        const valData = axml.readUInt32LE(p + 16);
        const strVal = rawValIdx >= 0 ? strings[rawValIdx] : valType === 0x03 ? strings[valData] : undefined;

        if (elemName === 'manifest') {
          if (aName === 'package' && strVal) meta.packageName = strVal;
          if (aName === 'versionName' && strVal) meta.versionName = strVal;
          if (aName === 'versionCode' && valType >= 0x10 && valType <= 0x1f) meta.versionCode = valData;
        } else if (elemName === 'uses-sdk') {
          if (aName === 'minSdkVersion' && valType >= 0x10 && valType <= 0x1f) meta.minSdk = valData;
          if (aName === 'targetSdkVersion' && valType >= 0x10 && valType <= 0x1f) meta.targetSdk = valData;
        } else if (elemName === 'application') {
          if (aName === 'label' && strVal && !strVal.startsWith('@')) meta.appName = strVal;
        }
      }
    }

    offset += chunkSize;
  }

  return meta;
}

// Parse HTML title, description, and inline data-URI favicon / apple-touch-icon
function parseHtmlMetadataAndFavicon(html: string): {
  title?: string;
  description?: string;
  favicon?: { buffer: Buffer; mimeType: string };
} {
  const result: {
    title?: string;
    description?: string;
    favicon?: { buffer: Buffer; mimeType: string };
  } = {};

  const titleMatch = html.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i);
  if (titleMatch) {
    result.title = titleMatch[1].replace(/\s+/g, ' ').trim();
  }
  const descMatch = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i,
  ) || html.match(/<meta[^>]+content=["']([^"']{1,300})["'][^>]+name=["']description["']/i);
  if (descMatch) {
    result.description = descMatch[1].replace(/\s+/g, ' ').trim();
  }

  // Look for inline data: URI icons (icon, shortcut icon, apple-touch-icon)
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const relMatch = tag.match(/\brel=["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref=["'](data:image\/[^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;
    const rel = relMatch[1].toLowerCase();
    if (!rel.includes('icon')) continue;
    const uri = hrefMatch[1];
    const commaIdx = uri.indexOf(',');
    if (commaIdx < 0) continue;
    const header = uri.slice(5, commaIdx);
    const body = uri.slice(commaIdx + 1);
    const isBase64 = /;base64/i.test(header);
    let mime = header.split(';')[0].trim().toLowerCase() || 'image/png';
    if (mime === 'image/jpg') mime = 'image/jpeg';
    try {
      const buf = isBase64
        ? Buffer.from(body, 'base64')
        : Buffer.from(decodeURIComponent(body), 'utf8');
      if (buf.length > 20 && buf.length <= 512 * 1024) {
        result.favicon = { buffer: buf, mimeType: mime };
        break;
      }
    } catch {
      // Ignore malformed data URI
    }
  }

  return result;
}

// Lightweight safe Windows PE32/PE32+ resource icon (RT_ICON) extractor
function extractPeIcon(buffer: Buffer): { buffer: Buffer; mimeType: string } | null {
  try {
    if (buffer.length < 128 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) return null;
    const peOff = buffer.readUInt32LE(0x3c);
    if (peOff + 24 > buffer.length) return null;
    if (buffer.subarray(peOff, peOff + 4).toString('ascii') !== 'PE\0\0') return null;

    const numSections = buffer.readUInt16LE(peOff + 6);
    const optHeaderSize = buffer.readUInt16LE(peOff + 20);
    const optOff = peOff + 24;
    if (optOff + optHeaderSize > buffer.length || optHeaderSize < 96) return null;
    const magic = buffer.readUInt16LE(optOff);
    // PE32: DataDirectory[2] at optOff + 112; PE32+: at optOff + 128
    const rsrcDirEntryOff = magic === 0x20b ? optOff + 128 : magic === 0x10b ? optOff + 112 : -1;
    if (rsrcDirEntryOff < 0 || rsrcDirEntryOff + 8 > buffer.length) return null;
    const rsrcRva = buffer.readUInt32LE(rsrcDirEntryOff);
    const rsrcSize = buffer.readUInt32LE(rsrcDirEntryOff + 4);
    if (rsrcRva === 0 || rsrcSize === 0) return null;

    const sectionsOff = optOff + optHeaderSize;
    const sections: Array<{ va: number; vSize: number; rawOff: number; rawSize: number }> = [];
    for (let i = 0; i < Math.min(numSections, 32); i++) {
      const s = sectionsOff + i * 40;
      if (s + 40 > buffer.length) break;
      sections.push({
        vSize: buffer.readUInt32LE(s + 8),
        va: buffer.readUInt32LE(s + 12),
        rawSize: buffer.readUInt32LE(s + 16),
        rawOff: buffer.readUInt32LE(s + 20),
      });
    }

    const rvaToOff = (rva: number): number => {
      for (const sec of sections) {
        const span = Math.max(sec.vSize, sec.rawSize);
        if (rva >= sec.va && rva < sec.va + span) {
          const off = sec.rawOff + (rva - sec.va);
          return off < buffer.length ? off : -1;
        }
      }
      return -1;
    };

    const rsrcRoot = rvaToOff(rsrcRva);
    if (rsrcRoot < 0 || rsrcRoot + 16 > buffer.length) return null;

    const readDirEntries = (dirOff: number) => {
      if (dirOff < 0 || dirOff + 16 > buffer.length) return [];
      const named = buffer.readUInt16LE(dirOff + 12);
      const idCount = buffer.readUInt16LE(dirOff + 14);
      const total = Math.min(named + idCount, 64);
      const out: Array<{ id: number; isDir: boolean; targetOff: number }> = [];
      for (let i = 0; i < total; i++) {
        const e = dirOff + 16 + i * 8;
        if (e + 8 > buffer.length) break;
        const nameOrId = buffer.readUInt32LE(e);
        const dataOrSub = buffer.readUInt32LE(e + 4);
        const isDir = (dataOrSub & 0x80000000) !== 0;
        const rel = dataOrSub & 0x7fffffff;
        out.push({ id: nameOrId, isDir, targetOff: rsrcRoot + rel });
      }
      return out;
    };

    const typeEntries = readDirEntries(rsrcRoot);
    const rtIcon = typeEntries.find((e) => e.isDir && e.id === 3); // RT_ICON = 3
    if (!rtIcon) return null;

    let bestPng: Buffer | null = null;
    let bestBmp: { dib: Buffer; w: number; h: number; bitCount: number } | null = null;

    const iconNameEntries = readDirEntries(rtIcon.targetOff);
    for (const ne of iconNameEntries) {
      if (!ne.isDir) continue;
      const langEntries = readDirEntries(ne.targetOff);
      const leaf = langEntries.find((l) => !l.isDir);
      if (!leaf || leaf.targetOff + 16 > buffer.length) continue;
      const dataRva = buffer.readUInt32LE(leaf.targetOff);
      const dataSize = buffer.readUInt32LE(leaf.targetOff + 4);
      if (dataSize < 20 || dataSize > 512 * 1024) continue;
      const dataOff = rvaToOff(dataRva);
      if (dataOff < 0 || dataOff + dataSize > buffer.length) continue;
      const blob = buffer.subarray(dataOff, dataOff + dataSize);

      // Modern Windows apps embed PNG directly inside RT_ICON!
      if (
        blob.length > 8 &&
        blob[0] === 0x89 &&
        blob[1] === 0x50 &&
        blob[2] === 0x4e &&
        blob[3] === 0x47
      ) {
        if (!bestPng || blob.length > bestPng.length) {
          bestPng = Buffer.from(blob);
        }
        continue;
      }

      // Classic DIB icon: wrap inside a valid single-entry .ico container
      const headerSize = blob.readUInt32LE(0);
      if (headerSize >= 40 && blob.length > 40) {
        const w = Math.abs(blob.readInt32LE(4));
        const hRaw = Math.abs(blob.readInt32LE(8));
        const h = Math.floor(hRaw / 2); // XOR + AND mask height
        const bitCount = blob.readUInt16LE(14);
        if (w > 0 && w <= 256 && h > 0 && h <= 256) {
          if (!bestBmp || w * h > bestBmp.w * bestBmp.h || (w * h === bestBmp.w * bestBmp.h && bitCount > bestBmp.bitCount)) {
            bestBmp = { dib: Buffer.from(blob), w, h, bitCount };
          }
        }
      }
    }

    if (bestPng) {
      return { buffer: bestPng, mimeType: 'image/png' };
    }
    if (bestBmp) {
      const ico = Buffer.alloc(22 + bestBmp.dib.length);
      ico.writeUInt16LE(0, 0); // reserved
      ico.writeUInt16LE(1, 2); // type = ICO
      ico.writeUInt16LE(1, 4); // count = 1
      ico.writeUInt8(bestBmp.w >= 256 ? 0 : bestBmp.w, 6);
      ico.writeUInt8(bestBmp.h >= 256 ? 0 : bestBmp.h, 7);
      ico.writeUInt8(0, 8);
      ico.writeUInt8(0, 9);
      ico.writeUInt16LE(1, 10); // planes
      ico.writeUInt16LE(bestBmp.bitCount || 32, 12);
      ico.writeUInt32LE(bestBmp.dib.length, 14);
      ico.writeUInt32LE(22, 18); // image offset
      bestBmp.dib.copy(ico, 22);
      return { buffer: ico, mimeType: 'image/x-icon' };
    }
    return null;
  } catch {
    return null;
  }
}

export interface PreviewExtractionResult {
  signature: SignatureResult;
  metadata: FileMetadataRecord;
  extractedThumbnail?: {
    buffer: Buffer;
    mimeType: string;
    source: 'extracted_icon' | 'original_image';
  };
}

export function extractFilePreviewAndMetadata(
  buffer: Buffer,
  filename: string,
  claimedMime: string,
): PreviewExtractionResult {
  const signature = detectFileSignature(buffer, filename, claimedMime);
  const ext = getExtension(filename);

  const metadata: FileMetadataRecord = {
    format: ext.toUpperCase() || signature.detectedMime,
    signatureVerified: signature.signatureVerified,
    detectedSignature: signature.detectedSignature,
    extensionMismatch: signature.extensionMismatch,
  };

  let extractedThumbnail: PreviewExtractionResult['extractedThumbnail'];

  if (signature.detectedMime === 'image/x-icon') {
    if (buffer.length > 0 && buffer.length <= 1024 * 1024) {
      extractedThumbnail = {
        buffer,
        mimeType: 'image/x-icon',
        source: 'extracted_icon',
      };
    }
  } else if (signature.detectedMime === 'image/svg+xml') {
    if (buffer.length > 0 && buffer.length <= 1024 * 1024) {
      extractedThumbnail = {
        buffer,
        mimeType: 'image/svg+xml',
        source: 'original_image',
      };
    }
  } else if (signature.detectedMime.startsWith('image/')) {
    const dims = parseImageDimensions(buffer, signature.detectedMime);
    if (dims.width && dims.height) {
      metadata.width = dims.width;
      metadata.height = dims.height;
    }
    // Keep images <= 4MB directly usable as independent preview objects
    if (buffer.length <= 4 * 1024 * 1024) {
      extractedThumbnail = {
        buffer,
        mimeType: signature.detectedMime,
        source: 'original_image',
      };
    }
  } else if (signature.detectedMime === 'audio/wav') {
    Object.assign(metadata, parseWavMetadata(buffer));
  } else if (signature.detectedMime === 'audio/mpeg') {
    const id3 = parseId3Tags(buffer);
    if (id3.title) metadata.title = id3.title;
    if (id3.artist) metadata.artist = id3.artist;
    if (id3.album) metadata.album = id3.album;
    if (id3.cover) {
      extractedThumbnail = {
        buffer: id3.cover.buffer,
        mimeType: id3.cover.mimeType,
        source: 'extracted_icon',
      };
    }
  } else if (signature.detectedMime.startsWith('video/')) {
    Object.assign(metadata, parseMp4Duration(buffer));
  } else if (signature.detectedMime === 'application/pdf') {
    Object.assign(metadata, parsePdfMetadata(buffer));
  } else if (signature.detectedMime === 'text/html') {
    const html = buffer.subarray(0, Math.min(buffer.length, 512 * 1024)).toString('utf8');
    const info = parseHtmlMetadataAndFavicon(html);
    if (info.title) metadata.title = info.title;
    if (info.description) metadata.notes = info.description;
    if (info.favicon) {
      extractedThumbnail = {
        buffer: info.favicon.buffer,
        mimeType: info.favicon.mimeType,
        source: 'extracted_icon',
      };
    }
    metadata.textSnippet = html.slice(0, 600);
  } else if (signature.detectedMime === 'application/vnd.microsoft.portable-executable') {
    const icon = extractPeIcon(buffer);
    if (icon) {
      extractedThumbnail = {
        buffer: icon.buffer,
        mimeType: icon.mimeType,
        source: 'extracted_icon',
      };
    }
  } else if (signature.detectedMime === 'application/json') {
    const text = buffer.subarray(0, Math.min(buffer.length, 64 * 1024)).toString('utf8');
    metadata.textSnippet = text.slice(0, 600);
    try {
      const parsed = JSON.parse(buffer.subarray(0, Math.min(buffer.length, 512 * 1024)).toString('utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata.jsonKeys = Object.keys(parsed).slice(0, 20);
      }
    } catch {
      metadata.notes = 'JSON could not be fully parsed from preview window';
    }
  } else if (signature.detectedMime.startsWith('text/')) {
    metadata.textSnippet = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8').slice(0, 600);
  }

  // Safe ZIP / APK / AAB / IPA / OOXML / EPUB / Website Bundle inspection
  const isZipBased =
    signature.detectedMime === 'application/zip' ||
    signature.detectedMime === 'application/vnd.android.package-archive' ||
    signature.detectedMime === 'application/epub+zip' ||
    signature.detectedMime.includes('officedocument') ||
    ['zip', 'apk', 'aab', 'ipa', 'docx', 'xlsx', 'pptx', 'epub', 'jar'].includes(ext);

  if (isZipBased && buffer.length <= 200 * 1024 * 1024) {
    const { entries, truncated } = readZipDirectory(buffer);
    if (entries.length > 0) {
      metadata.entryCount = entries.length;
      metadata.totalUncompressedSize = entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
      metadata.archiveTruncated = truncated || entries.length > MAX_ZIP_DISPLAY;
      metadata.archiveEntries = entries.slice(0, MAX_ZIP_DISPLAY).map<ArchiveEntrySummary>((e) => ({
        name: e.name,
        compressedSize: e.compressedSize,
        uncompressedSize: e.uncompressedSize,
        isDirectory: e.name.endsWith('/'),
      }));

      // 1. Android APK metadata + launcher icon
      if (ext === 'apk') {
        const apkInfo: ApkMetadata = {};
        const manifestEntry = entries.find((e) => e.name === 'AndroidManifest.xml');
        if (manifestEntry) {
          const manifestBuf = extractZipEntrySafe(buffer, manifestEntry);
          if (manifestBuf) {
            Object.assign(apkInfo, parseAndroidBinaryManifest(manifestBuf));
          }
        }
        const iconCandidates = entries
          .filter(
            (e) =>
              /\.(png|webp)$/i.test(e.name) &&
              /(ic_launcher|app_icon|launcher_icon|icon|logo)/i.test(e.name) &&
              e.uncompressedSize > 200 &&
              e.uncompressedSize < 512 * 1024,
          )
          .sort((a, b) => {
            const rank = (n: string) => {
              let score = 0;
              if (n.includes('ic_launcher')) score += 10;
              if (n.includes('mipmap')) score += 6;
              if (n.includes('round')) score -= 2;
              if (n.includes('background') || n.includes('monochrome')) score -= 5;
              if (n.includes('xxxhdpi')) score += 5;
              else if (n.includes('xxhdpi')) score += 4;
              else if (n.includes('xhdpi')) score += 3;
              else if (n.includes('hdpi')) score += 2;
              else if (n.includes('mdpi')) score += 1;
              return score;
            };
            return rank(b.name) - rank(a.name) || b.uncompressedSize - a.uncompressedSize;
          });

        if (iconCandidates.length > 0) {
          const iconBuf = extractZipEntrySafe(buffer, iconCandidates[0]);
          if (iconBuf) {
            const iconMime = iconCandidates[0].name.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
            extractedThumbnail = {
              buffer: iconBuf,
              mimeType: iconMime,
              source: 'extracted_icon',
            };
            apkInfo.iconEntry = iconCandidates[0].name;
            apkInfo.hasExtractedIcon = true;
          }
        }
        metadata.apk = apkInfo;
      }

      // 2. iOS IPA app icon
      if (ext === 'ipa' && !extractedThumbnail) {
        const ipaIcon = entries
          .filter(
            (e) =>
              /^Payload\/[^/]+\.app\/.*AppIcon.*\.png$/i.test(e.name) &&
              e.uncompressedSize > 200 &&
              e.uncompressedSize < 512 * 1024,
          )
          .sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0];
        if (ipaIcon) {
          const iconBuf = extractZipEntrySafe(buffer, ipaIcon);
          if (iconBuf) {
            extractedThumbnail = { buffer: iconBuf, mimeType: 'image/png', source: 'extracted_icon' };
          }
        }
      }

      // 3. Office OOXML docs (DOCX / XLSX / PPTX) thumbnail + core title/author
      if (['docx', 'xlsx', 'pptx'].includes(ext)) {
        const coreEntry = entries.find((e) => e.name.toLowerCase() === 'docprops/core.xml');
        if (coreEntry) {
          const xmlBuf = extractZipEntrySafe(buffer, coreEntry);
          if (xmlBuf) {
            const xml = xmlBuf.toString('utf8');
            const t = xml.match(/<dc:title>([^<]{1,200})<\/dc:title>/i);
            const a = xml.match(/<dc:creator>([^<]{1,200})<\/dc:creator>/i);
            if (t) metadata.title = t[1].trim();
            if (a) metadata.author = a[1].trim();
          }
        }
        const thumbEntry = entries.find((e) =>
          /^docprops\/thumbnail\.(jpeg|jpg|png)$/i.test(e.name),
        );
        if (thumbEntry && !extractedThumbnail) {
          const tb = extractZipEntrySafe(buffer, thumbEntry);
          if (tb) {
            const mime = thumbEntry.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
            extractedThumbnail = { buffer: tb, mimeType: mime, source: 'extracted_icon' };
          }
        }
      }

      // 4. EPUB cover image
      if (ext === 'epub' && !extractedThumbnail) {
        const cover = entries
          .filter(
            (e) =>
              /(^|\/)cover\.(jpg|jpeg|png|webp)$/i.test(e.name) &&
              e.uncompressedSize > 500 &&
              e.uncompressedSize < 2 * 1024 * 1024,
          )
          .sort((a, b) => b.uncompressedSize - a.uncompressedSize)[0];
        if (cover) {
          const cb = extractZipEntrySafe(buffer, cover);
          if (cb) {
            const le = cover.name.toLowerCase();
            const mime = le.endsWith('.png') ? 'image/png' : le.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
            extractedThumbnail = { buffer: cb, mimeType: mime, source: 'extracted_icon' };
          }
        }
      }

      // 5. ZIP website or app bundle: extract index.html metadata & favicon / logo
      if (ext === 'zip' && !extractedThumbnail) {
        const indexEntry = entries
          .filter((e) => /(^|\/)index\.html?$/i.test(e.name) && e.name.split('/').length <= 2)
          .sort((a, b) => a.name.length - b.name.length)[0];
        if (indexEntry) {
          const htmlBuf = extractZipEntrySafe(buffer, indexEntry);
          if (htmlBuf) {
            const info = parseHtmlMetadataAndFavicon(htmlBuf.toString('utf8'));
            if (info.title && !metadata.title) metadata.title = info.title;
            if (info.description && !metadata.notes) metadata.notes = info.description;
            if (info.favicon) {
              extractedThumbnail = {
                buffer: info.favicon.buffer,
                mimeType: info.favicon.mimeType,
                source: 'extracted_icon',
              };
            }
          }
        }
        if (!extractedThumbnail) {
          const iconEntry = entries
            .filter(
              (e) =>
                /(^|\/)(favicon|apple-touch-icon|icon|logo)[^/]*\.(ico|png|svg|webp)$/i.test(e.name) &&
                e.name.split('/').length <= 3 &&
                e.uncompressedSize > 50 &&
                e.uncompressedSize < 512 * 1024,
            )
            .sort((a, b) => {
              const rank = (n: string) => {
                const l = n.toLowerCase();
                if (l.includes('apple-touch-icon')) return 5;
                if (l.includes('favicon')) return 4;
                if (l.includes('icon')) return 2;
                return 1;
              };
              return rank(b.name) - rank(a.name) || a.name.length - b.name.length;
            })[0];
          if (iconEntry) {
            const ib = extractZipEntrySafe(buffer, iconEntry);
            if (ib) {
              const l = iconEntry.name.toLowerCase();
              const mime = l.endsWith('.ico')
                ? 'image/x-icon'
                : l.endsWith('.svg')
                  ? 'image/svg+xml'
                  : l.endsWith('.webp')
                    ? 'image/webp'
                    : 'image/png';
              extractedThumbnail = { buffer: ib, mimeType: mime, source: 'extracted_icon' };
            }
          }
        }
      }
    }
  }

  metadata.universal = runUniversalMetadataExtraction({
    buffer,
    filename,
    extension: ext,
    claimedMime,
    signature,
    metadata,
    extractedThumbnailMime: extractedThumbnail?.mimeType ?? null,
  });

  return { signature, metadata, extractedThumbnail };
}
