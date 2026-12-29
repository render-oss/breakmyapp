export const VALID_STATUSES = new Set(['todo', 'in_progress', 'done']);
export const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB

export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

export function isValidEmail(email) {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function validateTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  const candidate = tz.trim();
  try {
    // Reject non-canonical garbage while allowing standard IANA identifiers including UTC
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate });
    return true;
  } catch {
    return false;
  }
}

export function getTodayInTimezone(tz) {
  const safeTz = validateTimezone(tz) ? tz.trim() : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

export function validateDueDate(raw) {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  const str = String(raw).trim();
  if (str === '') {
    return { ok: true, value: null };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) {
    return { ok: false, error: 'Due date must be in YYYY-MM-DD format.' };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { ok: false, error: `Invalid calendar date: ${str}.` };
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return { ok: false, error: `Invalid calendar date: ${str}.` };
  }

  return { ok: true, value: str };
}

export function normalizeTags(raw) {
  if (raw === null || raw === undefined) return '';
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  const seen = new Set();
  const cleaned = [];
  for (const item of list) {
    const t = String(item).trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(t);
    }
  }
  return cleaned.join(', ');
}

export function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

export function validateAvatarUpload(buffer, declaredMime = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Please select a PNG or JPEG image file.' };
  }
  if (buffer.length > MAX_AVATAR_BYTES) {
    return { ok: false, error: 'Avatar image must be 2 MB or smaller.' };
  }
  const detected = detectImageMime(buffer);
  if (!detected) {
    return { ok: false, error: 'Unsupported file type. Only PNG and JPEG images are allowed.' };
  }
  if (
    declaredMime &&
    declaredMime !== 'application/octet-stream' &&
    declaredMime !== 'image/png' &&
    declaredMime !== 'image/jpeg' &&
    declaredMime !== 'image/jpg'
  ) {
    return { ok: false, error: 'Unsupported file type. Only PNG and JPEG images are allowed.' };
  }
  return { ok: true, mime: detected };
}

export function escapeCsvCell(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function slugifyFilename(name) {
  const slug = String(name || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'project';
}

export function parseMultipartFormData(bodyBuffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!match) return null;
  const boundary = match[1] || match[2];
  const boundaryBuf = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');

  const parts = [];
  let pos = bodyBuffer.indexOf(boundaryBuf);
  if (pos === -1) return parts;

  while (pos !== -1) {
    pos += boundaryBuf.length;
    // Check end marker "--"
    if (bodyBuffer[pos] === 0x2d && bodyBuffer[pos + 1] === 0x2d) {
      break;
    }
    // Skip CRLF after boundary
    if (bodyBuffer[pos] === 0x0d && bodyBuffer[pos + 1] === 0x0a) {
      pos += 2;
    }
    const nextPos = bodyBuffer.indexOf(boundaryBuf, pos);
    if (nextPos === -1) break;

    const partBuf = bodyBuffer.subarray(pos, nextPos);
    const sepIdx = partBuf.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerText = partBuf.subarray(0, sepIdx).toString('utf8');
      let dataBuf = partBuf.subarray(sepIdx + 4);
      // Trim trailing CRLF before next boundary
      if (dataBuf.length >= 2 && dataBuf[dataBuf.length - 2] === 0x0d && dataBuf[dataBuf.length - 1] === 0x0a) {
        dataBuf = dataBuf.subarray(0, dataBuf.length - 2);
      }
      const dispLineMatch = /content-disposition:([^\r\n]+)/i.exec(headerText);
      const mimeMatch = /content-type:\s*([^\r\n;]+)/i.exec(headerText);
      if (dispLineMatch) {
        const dispLine = dispLineMatch[1];
        const nameMatch = /(?:^|;\s*)name="([^"]+)"/i.exec(dispLine);
        const filenameMatch = /(?:^|;\s*)filename="([^"]*)"/i.exec(dispLine);
        if (nameMatch) {
          parts.push({
            name: nameMatch[1],
            filename: filenameMatch ? filenameMatch[1] : null,
            contentType: mimeMatch ? mimeMatch[1].trim().toLowerCase() : '',
            data: dataBuf,
          });
        }
      }
    }
    pos = nextPos;
  }

  return parts;
}
