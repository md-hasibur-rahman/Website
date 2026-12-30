import type {
  FileCategory,
  FileMetadataRecord,
  UniversalMetadata,
  UniversalMetadataField,
  UniversalMetadataSection,
} from './types.ts';

export interface SignatureAnalysis {
  detectedMime: string;
  detectedSignature: string;
  signatureVerified: boolean;
  category: FileCategory;
  extensionMismatch: boolean;
}

export interface UniversalExtractionContext {
  buffer: Buffer;
  filename: string;
  extension: string;
  claimedMime: string;
  signature: SignatureAnalysis;
  metadata: FileMetadataRecord;
  extractedThumbnailMime?: string | null;
}

interface MetadataExtractorPlugin {
  readonly id: string;
  match(ctx: UniversalExtractionContext): boolean;
  extract(ctx: UniversalExtractionContext): {
    sections: UniversalMetadataSection[];
    tags?: string[];
  };
}

function fmtBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtDurationShort(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function pushField(list: UniversalMetadataField[], key: string, value: string | number | undefined | null, mono = false) {
  if (value === undefined || value === null) return;
  const s = String(value).trim();
  if (!s) return;
  list.push({ key, value: s.slice(0, 240), mono });
}

// Fast Shannon entropy sampled up to 64 KB (head + middle + tail)
function computeEntropyAndEncoding(buffer: Buffer): {
  entropy: number;
  isBinary: boolean;
  encoding: string;
  lineEnding?: 'LF' | 'CRLF' | 'CR' | 'mixed';
} {
  if (buffer.length === 0) {
    return { entropy: 0, isBinary: false, encoding: 'empty' };
  }
  const MAX_SAMPLE = 65536;
  let sample: Buffer;
  if (buffer.length <= MAX_SAMPLE) {
    sample = buffer;
  } else {
    const chunk = Math.floor(MAX_SAMPLE / 3);
    const mid = Math.floor(buffer.length / 2 - chunk / 2);
    sample = Buffer.concat([
      buffer.subarray(0, chunk),
      buffer.subarray(mid, mid + chunk),
      buffer.subarray(buffer.length - chunk),
    ]);
  }

  const freq = new Uint32Array(256);
  let nullCount = 0;
  let controlCount = 0;
  let highCount = 0;
  let lfCount = 0;
  let crlfCount = 0;
  let crCount = 0;

  for (let i = 0; i < sample.length; i++) {
    const b = sample[i];
    freq[b] += 1;
    if (b === 0) nullCount += 1;
    else if (b < 9 || (b > 13 && b < 32)) controlCount += 1;
    if (b >= 128) highCount += 1;
    if (b === 0x0a) {
      if (i > 0 && sample[i - 1] === 0x0d) crlfCount += 1;
      else lfCount += 1;
    } else if (b === 0x0d && (i + 1 >= sample.length || sample[i + 1] !== 0x0a)) {
      crCount += 1;
    }
  }

  let entropy = 0;
  const len = sample.length;
  for (let i = 0; i < 256; i++) {
    const c = freq[i];
    if (c === 0) continue;
    const p = c / len;
    entropy -= p * Math.log2(p);
  }
  entropy = Math.round(entropy * 100) / 100;

  // Detect BOM
  const hasUtf8Bom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const hasUtf16Le = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe;
  const hasUtf16Be = buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff;

  if (hasUtf16Le || hasUtf16Be) {
    return { entropy, isBinary: false, encoding: hasUtf16Le ? 'utf-16le' : 'utf-16be' };
  }

  const isBinary = nullCount > Math.max(1, len * 0.01) || controlCount > len * 0.08;
  let encoding = isBinary ? 'binary' : hasUtf8Bom ? 'utf-8-bom' : highCount > 0 ? 'utf-8' : 'ascii';

  let lineEnding: 'LF' | 'CRLF' | 'CR' | 'mixed' | undefined;
  if (!isBinary) {
    const kinds = [lfCount > 0, crlfCount > 0, crCount > 0].filter(Boolean).length;
    if (kinds > 1) lineEnding = 'mixed';
    else if (crlfCount > 0) lineEnding = 'CRLF';
    else if (lfCount > 0) lineEnding = 'LF';
    else if (crCount > 0) lineEnding = 'CR';
  }
  return { entropy, isBinary, encoding, lineEnding };
}

// ---------------------------------------------------------------------------
// 1. JPEG EXIF / Camera / GPS Extractor (zero-dependency TIFF IFD reader)
// ---------------------------------------------------------------------------
function parseJpegExif(buffer: Buffer): {
  make?: string;
  model?: string;
  software?: string;
  dateTime?: string;
  orientation?: number;
  iso?: number;
  fNumber?: string;
  exposureTime?: string;
  focalLength?: string;
  gps?: { lat: number; lng: number };
} {
  try {
    if (buffer.length < 16 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return {};
    let pos = 2;
    while (pos + 4 < buffer.length && pos < 512 * 1024) {
      if (buffer[pos] !== 0xff) break;
      const marker = buffer[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const segLen = buffer.readUInt16BE(pos + 2);
      if (segLen < 2 || pos + 2 + segLen > buffer.length) break;

      if (marker === 0xe1 && buffer.subarray(pos + 4, pos + 10).toString('ascii') === 'Exif\0\0') {
        const tiff = pos + 10;
        const endian = buffer.subarray(tiff, tiff + 2).toString('ascii');
        const le = endian === 'II';
        if (!le && endian !== 'MM') return {};

        const r16 = (off: number) => (le ? buffer.readUInt16LE(off) : buffer.readUInt16BE(off));
        const r32 = (off: number) => (le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
        const rRat = (off: number): number | undefined => {
          if (off + 8 > buffer.length) return undefined;
          const num = r32(off);
          const den = r32(off + 4);
          return den > 0 ? num / den : undefined;
        };
        const readStr = (valOff: number, count: number) => {
          if (valOff < 0 || valOff + count > buffer.length) return undefined;
          return buffer.subarray(valOff, valOff + count).toString('utf8').replace(/\0+$/, '').trim() || undefined;
        };

        const out: ReturnType<typeof parseJpegExif> = {};
        let gpsRefLat = 'N';
        let gpsRefLng = 'E';
        let gpsLatArr: number[] | undefined;
        let gpsLngArr: number[] | undefined;

        const readIfd = (ifdOff: number, kind: 'ifd0' | 'exif' | 'gps') => {
          if (ifdOff <= 0 || tiff + ifdOff + 2 > buffer.length) return;
          const count = Math.min(r16(tiff + ifdOff), 120);
          for (let i = 0; i < count; i++) {
            const e = tiff + ifdOff + 2 + i * 12;
            if (e + 12 > buffer.length) break;
            const tag = r16(e);
            const type = r16(e + 2);
            const cnt = r32(e + 4);
            const valBytes = type === 2 || type === 1 ? cnt : type === 3 ? cnt * 2 : type === 4 ? cnt * 4 : type === 5 ? cnt * 8 : 0;
            const dataOff = valBytes <= 4 ? e + 8 : tiff + r32(e + 8);
            if (dataOff < 0 || dataOff + Math.min(valBytes, 4) > buffer.length) continue;

            if (kind === 'ifd0') {
              if (tag === 0x010f && type === 2) out.make = readStr(dataOff, Math.min(cnt, 80));
              else if (tag === 0x0110 && type === 2) out.model = readStr(dataOff, Math.min(cnt, 80));
              else if (tag === 0x0131 && type === 2) out.software = readStr(dataOff, Math.min(cnt, 80));
              else if (tag === 0x0132 && type === 2 && !out.dateTime) out.dateTime = readStr(dataOff, Math.min(cnt, 40));
              else if (tag === 0x0112 && type === 3) out.orientation = r16(e + 8);
              else if (tag === 0x8769) readIfd(r32(e + 8), 'exif');
              else if (tag === 0x8825) readIfd(r32(e + 8), 'gps');
            } else if (kind === 'exif') {
              if (tag === 0x9003 && type === 2) out.dateTime = readStr(dataOff, Math.min(cnt, 40));
              else if (tag === 0x8827 && type === 3) out.iso = r16(e + 8);
              else if (tag === 0x829d && type === 5) {
                const v = rRat(dataOff);
                if (v) out.fNumber = `f/${Math.round(v * 10) / 10}`;
              } else if (tag === 0x829a && type === 5) {
                const v = rRat(dataOff);
                if (v && v > 0) out.exposureTime = v < 1 ? `1/${Math.round(1 / v)}s` : `${v.toFixed(1)}s`;
              } else if (tag === 0x920a && type === 5) {
                const v = rRat(dataOff);
                if (v) out.focalLength = `${Math.round(v * 10) / 10} mm`;
              }
            } else if (kind === 'gps') {
              if (tag === 0x0001 && type === 2) gpsRefLat = readStr(dataOff, Math.min(cnt, 2)) || 'N';
              else if (tag === 0x0003 && type === 2) gpsRefLng = readStr(dataOff, Math.min(cnt, 2)) || 'E';
              else if (tag === 0x0002 && type === 5 && cnt === 3 && dataOff + 24 <= buffer.length) {
                const d = rRat(dataOff) ?? 0;
                const m = rRat(dataOff + 8) ?? 0;
                const s = rRat(dataOff + 16) ?? 0;
                gpsLatArr = [d, m, s];
              } else if (tag === 0x0004 && type === 5 && cnt === 3 && dataOff + 24 <= buffer.length) {
                const d = rRat(dataOff) ?? 0;
                const m = rRat(dataOff + 8) ?? 0;
                const s = rRat(dataOff + 16) ?? 0;
                gpsLngArr = [d, m, s];
              }
            }
          }
        };

        const firstIfd = r32(tiff + 4);
        readIfd(firstIfd, 'ifd0');

        if (gpsLatArr && gpsLngArr) {
          let lat = gpsLatArr[0] + gpsLatArr[1] / 60 + gpsLatArr[2] / 3600;
          let lng = gpsLngArr[0] + gpsLngArr[1] / 60 + gpsLngArr[2] / 3600;
          if (gpsRefLat.toUpperCase() === 'S') lat = -lat;
          if (gpsRefLng.toUpperCase() === 'W') lng = -lng;
          if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
            out.gps = { lat: Math.round(lat * 100000) / 100000, lng: Math.round(lng * 100000) / 100000 };
          }
        }
        return out;
      }
      pos += 2 + segLen;
    }
  } catch {
    return {};
  }
  return {};
}

function parsePngChunks(buffer: Buffer): { bitDepth?: number; colorType?: string; dpi?: string; text: Record<string, string> } {
  const out: { bitDepth?: number; colorType?: string; dpi?: string; text: Record<string, string> } = { text: {} };
  if (buffer.length < 33 || buffer[0] !== 0x89) return out;
  const colorNames: Record<number, string> = { 0: 'Grayscale', 2: 'RGB', 3: 'Indexed', 4: 'Grayscale+Alpha', 6: 'RGBA' };
  out.bitDepth = buffer[24];
  out.colorType = colorNames[buffer[25]] ?? `Type ${buffer[25]}`;

  let pos = 8;
  while (pos + 12 <= buffer.length && pos < 512 * 1024) {
    const len = buffer.readUInt32BE(pos);
    const type = buffer.subarray(pos + 4, pos + 8).toString('ascii');
    if (pos + 12 + len > buffer.length) break;
    if (type === 'pHYs' && len === 9) {
      const ppmX = buffer.readUInt32BE(pos + 8);
      const unit = buffer[pos + 16];
      if (unit === 1 && ppmX > 0) out.dpi = `${Math.round(ppmX * 0.0254)} DPI`;
    } else if (type === 'tEXt' && len > 2 && len < 2048) {
      const data = buffer.subarray(pos + 8, pos + 8 + len);
      const nul = data.indexOf(0);
      if (nul > 0 && Object.keys(out.text).length < 6) {
        const k = data.subarray(0, nul).toString('latin1').trim();
        const v = data.subarray(nul + 1).toString('utf8').trim();
        if (k && v) out.text[k] = v.slice(0, 140);
      }
    } else if (type === 'IDAT' || type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. Video (MP4 / MOV / MKV / WebM) Advanced Container Parser
// ---------------------------------------------------------------------------
function parseMp4Deep(buffer: Buffer): {
  brand?: string;
  faststart?: boolean;
  width?: number;
  height?: number;
  durationSec?: number;
} {
  const out: ReturnType<typeof parseMp4Deep> = {};
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    out.brand = buffer.subarray(8, 12).toString('ascii').trim();
  }
  const moovIdx = buffer.indexOf(Buffer.from('moov', 'ascii'));
  const mdatIdx = buffer.indexOf(Buffer.from('mdat', 'ascii'));
  if (moovIdx >= 0 && mdatIdx >= 0) out.faststart = moovIdx < mdatIdx;

  // Scan tkhd boxes for video dimensions
  let searchFrom = 0;
  for (let i = 0; i < 6; i++) {
    const tkhd = buffer.indexOf(Buffer.from('tkhd', 'ascii'), searchFrom);
    if (tkhd < 0 || tkhd + 96 >= buffer.length) break;
    const ver = buffer[tkhd + 4];
    const widthOff = ver === 1 ? tkhd + 88 : tkhd + 76;
    const heightOff = widthOff + 4;
    if (heightOff + 4 <= buffer.length) {
      const w = Math.round(buffer.readUInt32BE(widthOff) / 65536);
      const h = Math.round(buffer.readUInt32BE(heightOff) / 65536);
      if (w >= 64 && w <= 16384 && h >= 64 && h <= 16384) {
        out.width = w;
        out.height = h;
        break;
      }
    }
    searchFrom = tkhd + 4;
  }

  // mvhd duration
  const mvhd = buffer.indexOf(Buffer.from('mvhd', 'ascii'));
  if (mvhd >= 0 && mvhd + 28 < buffer.length) {
    const ver = buffer[mvhd + 4];
    if (ver === 0 && mvhd + 24 <= buffer.length) {
      const ts = buffer.readUInt32BE(mvhd + 16);
      const dur = buffer.readUInt32BE(mvhd + 20);
      if (ts > 0) out.durationSec = Math.round((dur / ts) * 10) / 10;
    } else if (ver === 1 && mvhd + 36 <= buffer.length) {
      const ts = buffer.readUInt32BE(mvhd + 24);
      const dur = Number(buffer.readBigUInt64BE(mvhd + 28));
      if (ts > 0) out.durationSec = Math.round((dur / ts) * 10) / 10;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Audio (MP3 ID3v1/MPEG frames, FLAC STREAMINFO)
// ---------------------------------------------------------------------------
function parseMp3FrameInfo(buffer: Buffer): { bitrateKbps?: number; sampleRate?: number; mode?: string; durationSec?: number } {
  let offset = 0;
  if (buffer.length >= 10 && buffer.subarray(0, 3).toString('ascii') === 'ID3') {
    offset = 10 + (((buffer[6] & 0x7f) << 21) | ((buffer[7] & 0x7f) << 14) | ((buffer[8] & 0x7f) << 7) | (buffer[9] & 0x7f));
  }
  const bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const sampleRatesV1 = [44100, 48000, 32000];
  const modes = ['Stereo', 'Joint Stereo', 'Dual Channel', 'Mono'];
  const end = Math.min(buffer.length - 4, offset + 16384);
  for (let i = offset; i < end; i++) {
    if (buffer[i] === 0xff && (buffer[i + 1] & 0xe0) === 0xe0) {
      const verBits = (buffer[i + 1] >> 3) & 0x03;
      const layerBits = (buffer[i + 1] >> 1) & 0x03;
      const brIdx = (buffer[i + 2] >> 4) & 0x0f;
      const srIdx = (buffer[i + 2] >> 2) & 0x03;
      const modeIdx = (buffer[i + 3] >> 6) & 0x03;
      if (verBits === 3 && layerBits === 1 && brIdx > 0 && brIdx < 15 && srIdx < 3) {
        const bitrateKbps = bitratesV1L3[brIdx];
        const sampleRate = sampleRatesV1[srIdx];
        const audioBytes = Math.max(0, buffer.length - i);
        const durationSec = bitrateKbps > 0 ? Math.round(((audioBytes * 8) / (bitrateKbps * 1000)) * 10) / 10 : undefined;
        return { bitrateKbps, sampleRate, mode: modes[modeIdx], durationSec };
      }
    }
  }
  return {};
}

function parseFlacInfo(buffer: Buffer): { sampleRate?: number; channels?: number; bitDepth?: number; durationSec?: number } {
  if (buffer.length < 42 || buffer.subarray(0, 4).toString('ascii') !== 'fLaC') return {};
  const blockType = buffer[4] & 0x7f;
  if (blockType !== 0) return {}; // STREAMINFO
  const b10 = buffer.readUInt32BE(18);
  const sampleRate = b10 >>> 12;
  const channels = ((b10 >>> 9) & 0x07) + 1;
  const bitDepth = ((b10 >>> 4) & 0x1f) + 1;
  const totalSamples = (b10 & 0x0f) * 0x100000000 + buffer.readUInt32BE(22);
  const durationSec = sampleRate > 0 && totalSamples > 0 ? Math.round((totalSamples / sampleRate) * 10) / 10 : undefined;
  return { sampleRate, channels, bitDepth, durationSec };
}

// ---------------------------------------------------------------------------
// 4. Executable / Binary Headers (PE32/PE32+, ELF, Mach-O, WASM)
// ---------------------------------------------------------------------------
function parsePeHeaderInfo(buffer: Buffer): {
  arch?: string;
  subsystem?: string;
  compiledAt?: string;
  sections?: string[];
  is64Bit?: boolean;
  isDll?: boolean;
} {
  if (buffer.length < 128 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) return {};
  const peOff = buffer.readUInt32LE(0x3c);
  if (peOff + 24 > buffer.length || buffer.subarray(peOff, peOff + 4).toString('ascii') !== 'PE\0\0') return {};
  const machine = buffer.readUInt16LE(peOff + 4);
  const numSections = buffer.readUInt16LE(peOff + 6);
  const timestamp = buffer.readUInt32LE(peOff + 8);
  const optSize = buffer.readUInt16LE(peOff + 20);
  const characteristics = buffer.readUInt16LE(peOff + 22);
  const optOff = peOff + 24;
  const magic = optOff + 2 <= buffer.length ? buffer.readUInt16LE(optOff) : 0;
  const subsysOff = optOff + 68;
  const subsys = subsysOff + 2 <= buffer.length ? buffer.readUInt16LE(subsysOff) : 0;

  const archMap: Record<number, string> = {
    0x014c: 'x86 (32-bit)',
    0x8664: 'x86_64 (64-bit)',
    0xaa64: 'ARM64',
    0x01c4: 'ARM',
  };
  const subsysMap: Record<number, string> = {
    1: 'Native',
    2: 'Windows GUI',
    3: 'Console (CLI)',
    9: 'Windows CE',
  };

  const sections: string[] = [];
  const secOff = optOff + optSize;
  for (let i = 0; i < Math.min(numSections, 16); i++) {
    const s = secOff + i * 40;
    if (s + 8 > buffer.length) break;
    const name = buffer.subarray(s, s + 8).toString('ascii').replace(/\0+$/, '').trim();
    if (name) sections.push(name);
  }

  return {
    arch: archMap[machine] ?? `0x${machine.toString(16)}`,
    subsystem: subsysMap[subsys],
    is64Bit: magic === 0x20b,
    isDll: (characteristics & 0x2000) !== 0,
    compiledAt: timestamp > 631152000 && timestamp < 2147483647 ? new Date(timestamp * 1000).toISOString().slice(0, 10) : undefined,
    sections,
  };
}

function parseElfInfo(buffer: Buffer): { bits?: string; endian?: string; arch?: string } {
  if (buffer.length < 20 || buffer[0] !== 0x7f) return {};
  const bits = buffer[4] === 2 ? '64-bit' : buffer[4] === 1 ? '32-bit' : undefined;
  const le = buffer[5] === 1;
  const machine = le ? buffer.readUInt16LE(18) : buffer.readUInt16BE(18);
  const archMap: Record<number, string> = { 0x03: 'x86', 0x3e: 'x86_64', 0x28: 'ARM', 0xb7: 'ARM64', 0xf3: 'RISC-V' };
  return { bits, endian: le ? 'Little-Endian' : 'Big-Endian', arch: archMap[machine] ?? `0x${machine.toString(16)}` };
}

// ---------------------------------------------------------------------------
// 5. SQLite Database Header Parser
// ---------------------------------------------------------------------------
function parseSqliteInfo(buffer: Buffer): { pageSize?: number; pageCount?: number; encoding?: string; schemaVersion?: number } {
  if (buffer.length < 100) return {};
  const rawPage = buffer.readUInt16BE(16);
  const pageSize = rawPage === 1 ? 65536 : rawPage;
  const pageCount = buffer.readUInt32BE(28);
  const schemaVersion = buffer.readUInt32BE(40);
  const enc = buffer.readUInt32BE(56);
  const encMap: Record<number, string> = { 1: 'UTF-8', 2: 'UTF-16le', 3: 'UTF-16be' };
  return { pageSize, pageCount, schemaVersion, encoding: encMap[enc] };
}

// ---------------------------------------------------------------------------
// 6. PDF Extended Metadata
// ---------------------------------------------------------------------------
function parsePdfDeep(buffer: Buffer): Record<string, string | undefined> {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4 * 1024 * 1024)).toString('latin1');
  const verMatch = sample.match(/^%PDF-(\d+\.\d+)/);
  const grab = (key: string) => {
    const m = sample.match(new RegExp(`\\/${key}\\s*\\(([^)]{1,180})\\)`));
    return m ? m[1].replace(/\\([()\\])/g, '$1').trim() : undefined;
  };
  return {
    version: verMatch?.[1],
    title: grab('Title'),
    author: grab('Author'),
    subject: grab('Subject'),
    keywords: grab('Keywords'),
    creator: grab('Creator'),
    producer: grab('Producer'),
    encrypted: /\/Encrypt\s+\d+\s+\d+\s+R/.test(sample) ? 'Yes' : 'No',
  };
}

// ---------------------------------------------------------------------------
// 7. HTML OpenGraph / Meta Parser
// ---------------------------------------------------------------------------
function parseHtmlDeep(html: string): {
  title?: string;
  description?: string;
  author?: string;
  keywords?: string;
  ogTitle?: string;
  ogDescription?: string;
  themeColor?: string;
  lang?: string;
  linksCount: number;
  scriptsCount: number;
} {
  const pickMeta = (attr: 'name' | 'property', val: string) => {
    const re1 = new RegExp(`<meta[^>]+${attr}=["']${val}["'][^>]+content=["']([^"']{1,260})["']`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']{1,260})["'][^>]+${attr}=["']${val}["']`, 'i');
    return (html.match(re1)?.[1] ?? html.match(re2)?.[1])?.replace(/\s+/g, ' ').trim();
  };
  const titleMatch = html.match(/<title[^>]*>([\s\S]{1,200}?)<\/title>/i);
  const langMatch = html.match(/<html[^>]+lang=["']([^"']{1,24})["']/i);
  return {
    title: titleMatch?.[1]?.replace(/\s+/g, ' ').trim(),
    description: pickMeta('name', 'description'),
    author: pickMeta('name', 'author'),
    keywords: pickMeta('name', 'keywords'),
    ogTitle: pickMeta('property', 'og:title'),
    ogDescription: pickMeta('property', 'og:description'),
    themeColor: pickMeta('name', 'theme-color'),
    lang: langMatch?.[1],
    linksCount: (html.match(/<a\b/gi) ?? []).length,
    scriptsCount: (html.match(/<script\b/gi) ?? []).length,
  };
}

// ---------------------------------------------------------------------------
// 8. Font (TTF / OTF) Name Table Parser
// ---------------------------------------------------------------------------
function parseFontInfo(buffer: Buffer): { family?: string; subfamily?: string; fullName?: string; version?: string; designer?: string } {
  try {
    if (buffer.length < 16) return {};
    const numTables = buffer.readUInt16BE(4);
    let nameOff = -1;
    let nameLen = 0;
    for (let i = 0; i < Math.min(numTables, 40); i++) {
      const e = 12 + i * 16;
      if (e + 16 > buffer.length) break;
      const tag = buffer.subarray(e, e + 4).toString('ascii');
      if (tag === 'name') {
        nameOff = buffer.readUInt32BE(e + 8);
        nameLen = buffer.readUInt32BE(e + 12);
        break;
      }
    }
    if (nameOff < 0 || nameOff + 6 > buffer.length || nameOff + nameLen > buffer.length) return {};
    const count = buffer.readUInt16BE(nameOff + 2);
    const strOff = nameOff + buffer.readUInt16BE(nameOff + 4);
    const out: Record<string, string> = {};
    const idMap: Record<number, string> = { 1: 'family', 2: 'subfamily', 4: 'fullName', 5: 'version', 9: 'designer' };
    for (let i = 0; i < Math.min(count, 120); i++) {
      const r = nameOff + 6 + i * 12;
      if (r + 12 > buffer.length) break;
      const platformId = buffer.readUInt16BE(r);
      const nameId = buffer.readUInt16BE(r + 6);
      const len = buffer.readUInt16BE(r + 8);
      const off = buffer.readUInt16BE(r + 10);
      const key = idMap[nameId];
      if (!key || (out[key] && platformId !== 3)) continue;
      if (strOff + off + len > buffer.length || len <= 0 || len > 512) continue;
      const raw = buffer.subarray(strOff + off, strOff + off + len);
      const decoded =
        platformId === 3 || platformId === 0
          ? Buffer.from(raw).swap16().toString('utf16le')
          : raw.toString('latin1');
      const clean = decoded.replace(/\0/g, '').trim();
      if (clean) out[key] = clean.slice(0, 140);
    }
    return out;
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// 9. Pluggable Extractor Registry
// ---------------------------------------------------------------------------
const EXTRACTORS: MetadataExtractorPlugin[] = [
  {
    id: 'apk',
    match: (c) => c.extension === 'apk' || c.extension === 'aab',
    extract: (c) => {
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = [c.extension === 'aab' ? 'android-bundle' : 'android-apk'];
      const apk = c.metadata.apk;
      if (apk) {
        pushField(fields, 'App Name', apk.appName);
        pushField(fields, 'Package', apk.packageName, true);
        pushField(fields, 'Version', apk.versionName ? `${apk.versionName}${apk.versionCode ? ` (${apk.versionCode})` : ''}` : undefined, true);
        if (apk.minSdk || apk.targetSdk) pushField(fields, 'SDK Range', `API ${apk.minSdk ?? '?'} → ${apk.targetSdk ?? '?'}`, true);
        if (typeof apk.permissionsCount === 'number') pushField(fields, 'Permissions', `${apk.permissionsCount}`, true);
        if (apk.hasExtractedIcon) {
          pushField(fields, 'Icon Source', apk.iconEntry, true);
          tags.push('has-icon');
        }
      }
      // Inspect ABIs & DEX files from archiveEntries
      const entries = c.metadata.archiveEntries ?? [];
      const abis = new Set<string>();
      let dexCount = 0;
      for (const e of entries) {
        const m = e.name.match(/^lib\/([^/]+)\//);
        if (m) abis.add(m[1]);
        if (/^classes\d*\.dex$/i.test(e.name)) dexCount += 1;
      }
      if (abis.size > 0) {
        pushField(fields, 'ABIs', Array.from(abis).join(', '), true);
        for (const abi of abis) tags.push(abi);
      }
      if (dexCount > 0) pushField(fields, 'DEX Files', String(dexCount), true);
      if (c.metadata.entryCount) pushField(fields, 'Entries', String(c.metadata.entryCount), true);
      return { sections: fields.length ? [{ label: 'Android Package', fields }] : [], tags };
    },
  },
  {
    id: 'pe-executable',
    match: (c) => c.signature.detectedMime === 'application/vnd.microsoft.portable-executable' || ['exe', 'dll', 'sys', 'scr'].includes(c.extension),
    extract: (c) => {
      const pe = parsePeHeaderInfo(c.buffer);
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = [pe.isDll ? 'windows-dll' : 'windows-exe'];
      pushField(fields, 'Architecture', pe.arch, true);
      pushField(fields, 'Subsystem', pe.subsystem);
      pushField(fields, 'Compiled', pe.compiledAt, true);
      if (pe.sections?.length) pushField(fields, 'Sections', pe.sections.slice(0, 8).join(', '), true);
      if (c.extractedThumbnailMime) {
        pushField(fields, 'Embedded Icon', c.extractedThumbnailMime, true);
        tags.push('has-icon');
      }
      if (pe.is64Bit) tags.push('64-bit');
      return { sections: fields.length ? [{ label: 'Windows Executable (PE)', fields }] : [], tags };
    },
  },
  {
    id: 'elf-binary',
    match: (c) => c.signature.detectedMime === 'application/x-elf' || ['so', 'elf'].includes(c.extension),
    extract: (c) => {
      const elf = parseElfInfo(c.buffer);
      const fields: UniversalMetadataField[] = [];
      pushField(fields, 'Architecture', elf.arch, true);
      pushField(fields, 'Bitness', elf.bits);
      pushField(fields, 'Byte Order', elf.endian);
      return { sections: fields.length ? [{ label: 'ELF Binary', fields }] : [], tags: ['linux-binary', elf.arch?.toLowerCase() ?? 'elf'].filter(Boolean) };
    },
  },
  {
    id: 'image-media',
    match: (c) => c.signature.detectedMime.startsWith('image/'),
    extract: (c) => {
      const sections: UniversalMetadataSection[] = [];
      const imgFields: UniversalMetadataField[] = [];
      const tags: string[] = ['image'];

      if (c.metadata.width && c.metadata.height) {
        const g = gcd(c.metadata.width, c.metadata.height);
        const mp = (c.metadata.width * c.metadata.height) / 1_000_000;
        pushField(imgFields, 'Resolution', `${c.metadata.width} × ${c.metadata.height}`, true);
        pushField(imgFields, 'Aspect Ratio', `${Math.round(c.metadata.width / g)}:${Math.round(c.metadata.height / g)}`, true);
        if (mp >= 0.1) pushField(imgFields, 'Megapixels', `${mp.toFixed(mp >= 10 ? 1 : 2)} MP`, true);
        tags.push(c.metadata.width > c.metadata.height ? 'landscape' : c.metadata.height > c.metadata.width ? 'portrait' : 'square');
      }

      if (c.signature.detectedMime === 'image/jpeg') {
        const exif = parseJpegExif(c.buffer);
        const camFields: UniversalMetadataField[] = [];
        pushField(camFields, 'Camera', [exif.make, exif.model].filter(Boolean).join(' '));
        pushField(camFields, 'Captured', exif.dateTime, true);
        pushField(camFields, 'Exposure', [exif.fNumber, exif.exposureTime, exif.iso ? `ISO ${exif.iso}` : undefined, exif.focalLength].filter(Boolean).join(' · '), true);
        pushField(camFields, 'Software', exif.software);
        if (exif.gps) {
          pushField(camFields, 'GPS', `${exif.gps.lat}, ${exif.gps.lng}`, true);
          tags.push('gps');
        }
        if (camFields.length) {
          sections.push({ label: 'Camera & EXIF', fields: camFields });
          tags.push('exif');
        }
      } else if (c.signature.detectedMime === 'image/png') {
        const png = parsePngChunks(c.buffer);
        pushField(imgFields, 'Color', `${png.colorType ?? ''}${png.bitDepth ? ` (${png.bitDepth}-bit)` : ''}`.trim());
        pushField(imgFields, 'Print DPI', png.dpi, true);
        const textFields = Object.entries(png.text).map(([k, v]) => ({ key: k, value: v }));
        if (textFields.length) sections.push({ label: 'PNG Metadata', fields: textFields });
      } else if (c.signature.detectedMime === 'image/svg+xml') {
        const svg = c.buffer.subarray(0, Math.min(c.buffer.length, 64 * 1024)).toString('utf8');
        const vb = svg.match(/viewBox=["']([^"']+)["']/i)?.[1];
        const title = svg.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.trim();
        pushField(imgFields, 'ViewBox', vb, true);
        pushField(imgFields, 'Title', title);
        tags.push('vector');
      } else if (c.signature.detectedMime === 'image/gif') {
        const animated = c.buffer.includes(Buffer.from('NETSCAPE2.0', 'ascii'));
        pushField(imgFields, 'Animation', animated ? 'Animated GIF' : 'Static GIF');
        if (animated) tags.push('animated');
      }

      if (imgFields.length) sections.unshift({ label: 'Image Details', fields: imgFields });
      return { sections, tags };
    },
  },
  {
    id: 'video-media',
    match: (c) => c.signature.detectedMime.startsWith('video/'),
    extract: (c) => {
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['video'];
      if (['mp4', 'mov', 'm4v', '3gp'].includes(c.extension) || c.signature.detectedMime === 'video/mp4') {
        const mp4 = parseMp4Deep(c.buffer);
        if (mp4.durationSec && !c.metadata.durationSec) c.metadata.durationSec = mp4.durationSec;
        if (mp4.width && mp4.height && !c.metadata.width) {
          c.metadata.width = mp4.width;
          c.metadata.height = mp4.height;
        }
        pushField(fields, 'Resolution', mp4.width && mp4.height ? `${mp4.width} × ${mp4.height}` : undefined, true);
        pushField(fields, 'Duration', c.metadata.durationSec ? fmtDurationShort(c.metadata.durationSec) : undefined, true);
        pushField(fields, 'Brand', mp4.brand, true);
        if (mp4.faststart !== undefined) {
          pushField(fields, 'Streaming Ready', mp4.faststart ? 'Yes (faststart)' : 'No (moov at end)');
          if (mp4.faststart) tags.push('faststart');
        }
      } else {
        pushField(fields, 'Duration', c.metadata.durationSec ? fmtDurationShort(c.metadata.durationSec) : undefined, true);
      }
      return { sections: fields.length ? [{ label: 'Video Stream', fields }] : [], tags };
    },
  },
  {
    id: 'audio-media',
    match: (c) => c.signature.detectedMime.startsWith('audio/'),
    extract: (c) => {
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['audio'];
      pushField(fields, 'Title', c.metadata.title);
      pushField(fields, 'Artist', c.metadata.artist);
      pushField(fields, 'Album', c.metadata.album);
      if (c.signature.detectedMime === 'audio/mpeg') {
        const mp3 = parseMp3FrameInfo(c.buffer);
        if (mp3.sampleRate && !c.metadata.sampleRate) c.metadata.sampleRate = mp3.sampleRate;
        if (mp3.durationSec && !c.metadata.durationSec) c.metadata.durationSec = mp3.durationSec;
        pushField(fields, 'Bitrate', mp3.bitrateKbps ? `${mp3.bitrateKbps} kbps` : undefined, true);
        pushField(fields, 'Sample Rate', mp3.sampleRate ? `${mp3.sampleRate} Hz` : undefined, true);
        pushField(fields, 'Mode', mp3.mode);
      } else if (c.signature.detectedMime === 'audio/flac') {
        const flac = parseFlacInfo(c.buffer);
        if (flac.sampleRate && !c.metadata.sampleRate) c.metadata.sampleRate = flac.sampleRate;
        if (flac.channels && !c.metadata.channels) c.metadata.channels = flac.channels;
        if (flac.durationSec && !c.metadata.durationSec) c.metadata.durationSec = flac.durationSec;
        pushField(fields, 'Sample Rate', flac.sampleRate ? `${flac.sampleRate} Hz` : undefined, true);
        pushField(fields, 'Bit Depth', flac.bitDepth ? `${flac.bitDepth}-bit` : undefined, true);
        pushField(fields, 'Channels', flac.channels ? String(flac.channels) : undefined, true);
        tags.push('lossless');
      } else {
        pushField(fields, 'Sample Rate', c.metadata.sampleRate ? `${c.metadata.sampleRate} Hz` : undefined, true);
        pushField(fields, 'Channels', c.metadata.channels ? String(c.metadata.channels) : undefined, true);
      }
      pushField(fields, 'Duration', c.metadata.durationSec ? fmtDurationShort(c.metadata.durationSec) : undefined, true);
      if (c.extractedThumbnailMime) tags.push('has-cover');
      return { sections: fields.length ? [{ label: 'Audio Track', fields }] : [], tags };
    },
  },
  {
    id: 'pdf-document',
    match: (c) => c.signature.detectedMime === 'application/pdf',
    extract: (c) => {
      const pdf = parsePdfDeep(c.buffer);
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['pdf', 'document'];
      pushField(fields, 'PDF Version', pdf.version, true);
      pushField(fields, 'Pages', c.metadata.pageCount, true);
      pushField(fields, 'Title', pdf.title || c.metadata.title);
      pushField(fields, 'Author', pdf.author || c.metadata.author);
      pushField(fields, 'Subject', pdf.subject);
      pushField(fields, 'Creator', pdf.creator);
      pushField(fields, 'Producer', pdf.producer);
      pushField(fields, 'Encrypted', pdf.encrypted);
      if (pdf.encrypted === 'Yes') tags.push('encrypted');
      return { sections: fields.length ? [{ label: 'PDF Document', fields }] : [], tags };
    },
  },
  {
    id: 'html-document',
    match: (c) => c.signature.detectedMime === 'text/html' || ['html', 'htm'].includes(c.extension),
    extract: (c) => {
      const html = c.buffer.subarray(0, Math.min(c.buffer.length, 512 * 1024)).toString('utf8');
      const info = parseHtmlDeep(html);
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['html', 'web'];
      pushField(fields, 'Title', info.title || info.ogTitle);
      pushField(fields, 'Description', info.description || info.ogDescription);
      pushField(fields, 'Author', info.author);
      pushField(fields, 'Language', info.lang, true);
      pushField(fields, 'Theme Color', info.themeColor, true);
      pushField(fields, 'Links / Scripts', `${info.linksCount} links · ${info.scriptsCount} scripts`, true);
      if (c.extractedThumbnailMime) tags.push('has-favicon');
      return { sections: fields.length ? [{ label: 'Web Document (HTML)', fields }] : [], tags };
    },
  },
  {
    id: 'sqlite-db',
    match: (c) => c.buffer.length >= 16 && c.buffer.subarray(0, 15).toString('ascii') === 'SQLite format 3',
    extract: (c) => {
      const db = parseSqliteInfo(c.buffer);
      const fields: UniversalMetadataField[] = [];
      pushField(fields, 'Format', 'SQLite 3', true);
      pushField(fields, 'Page Size', db.pageSize ? fmtBytesShort(db.pageSize) : undefined, true);
      pushField(fields, 'Pages', db.pageCount, true);
      pushField(fields, 'Encoding', db.encoding, true);
      pushField(fields, 'Schema Ver', db.schemaVersion, true);
      return { sections: fields.length ? [{ label: 'SQLite Database', fields }] : [], tags: ['database', 'sqlite'] };
    },
  },
  {
    id: 'font',
    match: (c) => ['ttf', 'otf'].includes(c.extension),
    extract: (c) => {
      const font = parseFontInfo(c.buffer);
      const fields: UniversalMetadataField[] = [];
      pushField(fields, 'Family', font.family);
      pushField(fields, 'Subfamily', font.subfamily);
      pushField(fields, 'Full Name', font.fullName);
      pushField(fields, 'Version', font.version, true);
      pushField(fields, 'Designer', font.designer);
      return { sections: fields.length ? [{ label: 'Font Metadata', fields }] : [], tags: ['font', c.extension] };
    },
  },
  {
    id: 'archive-bundle',
    match: (c) => Boolean(c.metadata.entryCount && c.metadata.entryCount > 0),
    extract: (c) => {
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['archive'];
      pushField(fields, 'Entries', c.metadata.entryCount, true);
      if (c.metadata.totalUncompressedSize) {
        pushField(fields, 'Extracted Size', fmtBytesShort(c.metadata.totalUncompressedSize), true);
        if (c.buffer.length > 0) {
          const ratio = Math.round((1 - c.buffer.length / c.metadata.totalUncompressedSize) * 100);
          if (ratio > -50 && ratio < 100) pushField(fields, 'Compression', `${ratio}% saved`, true);
        }
      }
      if (c.metadata.title) pushField(fields, 'Embedded Title', c.metadata.title);
      if (c.metadata.author) pushField(fields, 'Author', c.metadata.author);

      // Summarize top file types inside the archive
      const extCounts = new Map<string, number>();
      for (const e of c.metadata.archiveEntries ?? []) {
        if (e.isDirectory) continue;
        const dot = e.name.lastIndexOf('.');
        const ex = dot >= 0 ? e.name.slice(dot + 1).toLowerCase() : 'other';
        if (ex.length <= 8) extCounts.set(ex, (extCounts.get(ex) ?? 0) + 1);
      }
      const top = Array.from(extCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([k, v]) => `.${k} (${v})`)
        .join(', ');
      if (top) pushField(fields, 'Top Types', top, true);
      if (c.extractedThumbnailMime) tags.push('has-icon');
      return { sections: fields.length ? [{ label: 'Archive Summary', fields }] : [], tags };
    },
  },
  {
    id: 'text-code',
    match: (c) =>
      c.signature.detectedMime.startsWith('text/') ||
      c.signature.detectedMime === 'application/json' ||
      ['json', 'md', 'txt', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'js', 'ts', 'tsx', 'jsx', 'py', 'java', 'kt', 'css', 'sql', 'sh', 'log'].includes(c.extension),
    extract: (c) => {
      const sample = c.buffer.subarray(0, Math.min(c.buffer.length, 512 * 1024)).toString('utf8');
      const lines = sample.split(/\r\n|\r|\n/).length;
      const words = sample.trim() ? sample.trim().split(/\s+/).length : 0;
      const fields: UniversalMetadataField[] = [];
      const tags: string[] = ['text'];
      pushField(fields, 'Lines', c.buffer.length > 512 * 1024 ? `${lines}+` : String(lines), true);
      pushField(fields, 'Words', c.buffer.length > 512 * 1024 ? `${words}+` : String(words), true);
      if (c.metadata.jsonKeys?.length) {
        pushField(fields, 'JSON Keys', c.metadata.jsonKeys.slice(0, 8).join(', '), true);
        tags.push('json');
      }
      if (c.extension === 'csv' || c.extension === 'tsv') {
        const sep = c.extension === 'tsv' ? '\t' : ',';
        const header = sample.split(/\r?\n/)[0] || '';
        const cols = header.split(sep).map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
        if (cols.length) pushField(fields, 'Columns', cols.slice(0, 8).join(', '), true);
        tags.push('tabular');
      }
      if (c.extension === 'md') {
        const h1 = sample.match(/^#\s+(.{1,120})/m)?.[1]?.trim();
        pushField(fields, 'Heading', h1);
        tags.push('markdown');
      }
      return { sections: fields.length ? [{ label: 'Text & Code', fields }] : [], tags };
    },
  },
];

/**
 * Universal Metadata Extraction entry point.
 * Works on ANY file type via specialized extractors + universal byte/entropy analysis.
 */
export function runUniversalMetadataExtraction(ctx: UniversalExtractionContext): UniversalMetadata {
  const stats = computeEntropyAndEncoding(ctx.buffer);
  const sections: UniversalMetadataSection[] = [];
  const tagSet = new Set<string>();
  const matchedIds: string[] = [];

  for (const plugin of EXTRACTORS) {
    if (!plugin.match(ctx)) continue;
    try {
      const res = plugin.extract(ctx);
      if (res.sections.length > 0) {
        sections.push(...res.sections);
        matchedIds.push(plugin.id);
      }
      for (const t of res.tags ?? []) tagSet.add(t);
    } catch {
      // Never let a single malformed header break universal extraction
    }
  }

  // Always include compact binary/content fingerprint section
  const fpFields: UniversalMetadataField[] = [];
  pushField(fpFields, 'Content Kind', stats.isBinary ? 'Binary' : `Text (${stats.encoding})`);
  if (stats.lineEnding) pushField(fpFields, 'Line Ending', stats.lineEnding, true);
  pushField(fpFields, 'Entropy', `${stats.entropy.toFixed(2)} / 8.00 bits`, true);
  if (stats.entropy >= 7.5) tagSet.add('compressed-or-encrypted');
  sections.push({ label: 'Content Fingerprint', fields: fpFields });

  if (ctx.signature.signatureVerified) tagSet.add('verified');
  if (ctx.signature.extensionMismatch) tagSet.add('ext-mismatch');

  return {
    extractor: matchedIds[0] ?? (stats.isBinary ? 'binary-generic' : 'text-generic'),
    extractedAt: new Date().toISOString(),
    entropy: stats.entropy,
    isBinary: stats.isBinary,
    encoding: stats.encoding,
    lineEnding: stats.lineEnding,
    sections,
    tags: Array.from(tagSet).slice(0, 16),
  };
}
