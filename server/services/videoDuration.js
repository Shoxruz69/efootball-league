/**
 * Pure Node.js ISO-BMFF (MP4 / MOV / M4V) Duration Parser via `mvhd` atom.
 * Zero external dependencies — reads box headers directly using fs.readSync so
 * even 20MB videos don't need to be loaded into RAM.
 *
 * Supports:
 * - `moov` box at the beginning OR end of the file (fast-start & phone recordings)
 * - 32-bit standard box size & 64-bit extended box size (`size === 1`) & EOF box (`size === 0`)
 * - `mvhd` version 0 (32-bit timescale & duration) AND version 1 (64-bit BigInt duration)
 */
const fs = require('fs');

function readUInt64BE(buf, offset) {
  const hi = buf.readUInt32BE(offset);
  const lo = buf.readUInt32BE(offset + 4);
  return hi * 4294967296 + lo;
}

/**
 * Parse `mvhd` box payload starting at `payloadOffset` inside a Buffer.
 * Returns duration in seconds (float) or null if invalid.
 */
function parseMvhdBuffer(buf, payloadOffset, payloadLength) {
  if (!buf || payloadLength < 20 || payloadOffset + 20 > buf.length) return null;
  const version = buf.readUInt8(payloadOffset);
  if (version === 0) {
    // version(1) + flags(3) + creation(4) + modification(4) + timescale(4) + duration(4)
    if (payloadOffset + 20 > buf.length) return null;
    const timescale = buf.readUInt32BE(payloadOffset + 12);
    const duration = buf.readUInt32BE(payloadOffset + 16);
    if (!timescale || timescale <= 0) return null;
    return duration / timescale;
  }
  if (version === 1) {
    // version(1) + flags(3) + creation(8) + modification(8) + timescale(4) + duration(8)
    if (payloadOffset + 32 > buf.length) return null;
    const timescale = buf.readUInt32BE(payloadOffset + 20);
    const duration = readUInt64BE(buf, payloadOffset + 24);
    if (!timescale || timescale <= 0) return null;
    return duration / timescale;
  }
  return null;
}

/**
 * Search child boxes inside a `moov` buffer for `mvhd`.
 */
function parseMoovBuffer(moovBuf) {
  let pos = 0;
  while (pos + 8 <= moovBuf.length) {
    let size = moovBuf.readUInt32BE(pos);
    const type = moovBuf.toString('ascii', pos + 4, pos + 8);
    let headerSize = 8;

    if (size === 1) {
      if (pos + 16 > moovBuf.length) break;
      size = readUInt64BE(moovBuf, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = moovBuf.length - pos;
    }

    if (!size || size < headerSize || pos + size > moovBuf.length) break;

    if (type === 'mvhd') {
      const dur = parseMvhdBuffer(moovBuf, pos + headerSize, size - headerSize);
      if (dur !== null && Number.isFinite(dur) && dur >= 0) {
        return dur;
      }
    }
    pos += size;
  }
  return null;
}

/**
 * Parse duration (in seconds) of an MP4/MOV file by locating the `moov` -> `mvhd` atom.
 * Returns float seconds (e.g., 18.42) or null if format is not ISO-BMFF (e.g., WebM).
 */
function parseMp4DurationSec(filePath) {
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    if (!fileSize || fileSize < 16) return null;

    fd = fs.openSync(filePath, 'r');
    const headerBuf = Buffer.alloc(16);
    let offset = 0;
    let steps = 0;

    while (offset + 8 <= fileSize && steps < 256) {
      steps++;
      const bytesRead = fs.readSync(fd, headerBuf, 0, Math.min(16, fileSize - offset), offset);
      if (bytesRead < 8) break;

      let boxSize = headerBuf.readUInt32BE(0);
      const boxType = headerBuf.toString('ascii', 4, 8);
      let headerSize = 8;

      if (boxSize === 1) {
        if (bytesRead < 16) break;
        boxSize = readUInt64BE(headerBuf, 8);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }

      if (!boxSize || boxSize < headerSize || offset + boxSize > fileSize) {
        break;
      }

      if (boxType === 'moov') {
        const payloadSize = Math.min(boxSize - headerSize, 4 * 1024 * 1024); // cap 4MB safety
        const moovBuf = Buffer.alloc(payloadSize);
        fs.readSync(fd, moovBuf, 0, payloadSize, offset + headerSize);
        const dur = parseMoovBuffer(moovBuf);
        if (dur !== null) return dur;
      }

      offset += boxSize;
    }

    // Fallback linear scan for `mvhd` in first/last 512KB (handles uncommon wrapper atoms)
    const scanChunk = (startPos, len) => {
      const actualLen = Math.min(len, fileSize - startPos);
      if (actualLen < 32) return null;
      const chunk = Buffer.alloc(actualLen);
      fs.readSync(fd, chunk, 0, actualLen, startPos);
      let idx = chunk.indexOf('mvhd', 4, 'ascii');
      while (idx !== -1 && idx >= 4) {
        const atomSize = chunk.readUInt32BE(idx - 4);
        if (atomSize >= 28 && atomSize <= 256) {
          const dur = parseMvhdBuffer(chunk, idx + 4, Math.min(atomSize - 8, chunk.length - (idx + 4)));
          if (dur !== null && Number.isFinite(dur) && dur > 0 && dur < 86400) {
            return dur;
          }
        }
        idx = chunk.indexOf('mvhd', idx + 4, 'ascii');
      }
      return null;
    };

    const headDur = scanChunk(0, 512 * 1024);
    if (headDur !== null) return headDur;
    if (fileSize > 512 * 1024) {
      const tailDur = scanChunk(Math.max(0, fileSize - 512 * 1024), 512 * 1024);
      if (tailDur !== null) return tailDur;
    }

    return null;
  } catch (err) {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) {}
    }
  }
}

module.exports = {
  parseMp4DurationSec,
  parseMoovBuffer,
  parseMvhdBuffer
};
