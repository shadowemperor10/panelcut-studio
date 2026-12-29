/**
 * Pure zero-dependency Store-mode (method 0) ZIP archive builder.
 * PNG/JPEG/WebP images are already compressed, so Store mode produces
 * optimal speed and virtually identical archive size with full spec compliance.
 */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate =
    ((year - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  const dosTime =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

/**
 * @param {Array<{ name: string, data: Uint8Array }>} entries
 * @param {Date} [timestamp]
 * @returns {Uint8Array}
 */
export function buildZipBytes(entries, timestamp = new Date()) {
  const encoder = new TextEncoder();
  const { dosDate, dosTime } = getDosDateTime(timestamp);

  const prepared = [];
  let localOffset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBytes = encoder.encode(cleanName);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const checksum = crc32(data);
    const localHeaderSize = 30 + nameBytes.length;
    const centralHeaderSize = 46 + nameBytes.length;

    prepared.push({
      nameBytes,
      data,
      checksum,
      offset: localOffset,
    });

    localOffset += localHeaderSize + data.length;
    centralSize += centralHeaderSize;
  }

  const totalSize = localOffset + centralSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  let pos = 0;
  for (const item of prepared) {
    // Local file header
    view.setUint32(pos, 0x04034b50, true); pos += 4; // Signature
    view.setUint16(pos, 20, true); pos += 2;         // Version needed (2.0)
    view.setUint16(pos, 0x0800, true); pos += 2;     // UTF-8 filename flag
    view.setUint16(pos, 0, true); pos += 2;          // Method: STORE
    view.setUint16(pos, dosTime, true); pos += 2;
    view.setUint16(pos, dosDate, true); pos += 2;
    view.setUint32(pos, item.checksum, true); pos += 4;
    view.setUint32(pos, item.data.length, true); pos += 4;
    view.setUint32(pos, item.data.length, true); pos += 4;
    view.setUint16(pos, item.nameBytes.length, true); pos += 2;
    view.setUint16(pos, 0, true); pos += 2;          // Extra length
    output.set(item.nameBytes, pos); pos += item.nameBytes.length;
    output.set(item.data, pos); pos += item.data.length;
  }

  const centralOffset = pos;
  for (const item of prepared) {
    // Central directory header
    view.setUint32(pos, 0x02014b50, true); pos += 4; // Signature
    view.setUint16(pos, 20, true); pos += 2;         // Version made by
    view.setUint16(pos, 20, true); pos += 2;         // Version needed
    view.setUint16(pos, 0x0800, true); pos += 2;     // UTF-8 flag
    view.setUint16(pos, 0, true); pos += 2;          // Method: STORE
    view.setUint16(pos, dosTime, true); pos += 2;
    view.setUint16(pos, dosDate, true); pos += 2;
    view.setUint32(pos, item.checksum, true); pos += 4;
    view.setUint32(pos, item.data.length, true); pos += 4;
    view.setUint32(pos, item.data.length, true); pos += 4;
    view.setUint16(pos, item.nameBytes.length, true); pos += 2;
    view.setUint16(pos, 0, true); pos += 2;          // Extra length
    view.setUint16(pos, 0, true); pos += 2;          // Comment length
    view.setUint16(pos, 0, true); pos += 2;          // Disk start
    view.setUint16(pos, 0, true); pos += 2;          // Internal attrs
    view.setUint32(pos, 0, true); pos += 4;          // External attrs
    view.setUint32(pos, item.offset, true); pos += 4;
    output.set(item.nameBytes, pos); pos += item.nameBytes.length;
  }

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true); pos += 4;
  view.setUint16(pos, 0, true); pos += 2;
  view.setUint16(pos, 0, true); pos += 2;
  view.setUint16(pos, prepared.length, true); pos += 2;
  view.setUint16(pos, prepared.length, true); pos += 2;
  view.setUint32(pos, centralSize, true); pos += 4;
  view.setUint32(pos, centralOffset, true); pos += 4;
  view.setUint16(pos, 0, true); pos += 2;

  return output;
}

/**
 * Helper to create a Blob from zip entries in browser contexts.
 * @param {Array<{ name: string, data: Uint8Array }>} entries
 * @returns {Blob}
 */
export function buildZipBlob(entries) {
  return new Blob([buildZipBytes(entries)], { type: 'application/zip' });
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress deflated ZIP entries. Please extract the archive first.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }
  return out;
}

/**
 * Extracts image File objects from a .zip or .cbz comic chapter archive.
 * Supports STORE (0) and DEFLATE (8) compression with natural numeric sorting.
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {Promise<Array<{ name: string, data: Uint8Array, type: string }>>}
 */
export async function extractZipImages(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();

  // Locate End of Central Directory (EOCD) scanning backward from EOF (up to 64KB comment)
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let p = bytes.length - 22; p >= minPos; p--) {
    if (view.getUint32(p, true) === 0x06054b50) {
      eocdPos = p;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('Invalid or unsupported ZIP/CBZ archive.');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const entries = [];
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip macOS metadata and folders
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || name.includes('/._') || !IMAGE_EXT_RE.test(name)) {
      continue;
    }

    entries.push({ name, method, compSize, localHeaderOffset });
  }

  entries.sort((a, b) => naturalCompare(a.name, b.name));

  const results = [];
  for (const e of entries) {
    const lh = e.localHeaderOffset;
    if (lh + 30 > bytes.length || view.getUint32(lh, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(lh + 26, true);
    const lExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + lNameLen + lExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + e.compSize);

    let data;
    if (e.method === 0) {
      data = rawSlice.slice();
    } else if (e.method === 8) {
      data = await inflateRaw(rawSlice);
    } else {
      continue;
    }

    const ext = e.name.split('.').pop().toLowerCase();
    const baseName = e.name.split('/').pop() || e.name;
    results.push({
      name: baseName,
      data,
      type: MIME_BY_EXT[ext] || 'image/jpeg',
    });
  }

  if (results.length === 0) {
    throw new Error('No supported comic images found inside this archive.');
  }
  return results;
}
