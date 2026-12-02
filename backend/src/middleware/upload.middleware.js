import multer from 'multer';
import path from 'node:path';
import sharp from 'sharp';
import { HttpError } from '../utils/http.js';

export const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 16_000_000;

export const IMAGE_FORMATS = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EXT_MAP = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export const uploadSingleMemory = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES + 1,
    files: 1,
  },
});

function hasMagicBytes(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    if (contentType === 'image/jpeg' && Buffer.isBuffer(buffer) && buffer.length >= 3) {
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    return false;
  }
  if (contentType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (contentType === 'image/png') {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return buffer.subarray(0, 8).equals(sig);
  }
  if (contentType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export async function sanitizeImage(buffer, contentType) {
  const expectedFormat = IMAGE_FORMATS[contentType];
  if (!expectedFormat) {
    throw new HttpError(422, 'Unsupported image type');
  }

  let metadata;
  try {
    metadata = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: true,
    }).metadata();
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit') || msg.includes('exceeds')) {
      throw new HttpError(413, 'Image dimensions are too large');
    }
    throw new HttpError(422, 'Invalid or damaged image');
  }

  if (metadata.format !== expectedFormat) {
    throw new HttpError(422, 'Image content does not match type');
  }

  const width = Number(metadata.width || 0);
  const height = Number(metadata.height || 0);
  if (width <= 0 || height <= 0) {
    throw new HttpError(422, 'Invalid or damaged image');
  }
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new HttpError(413, 'Image exceeds 16 megapixels');
  }
  if ((metadata.pages || 1) > 1) {
    throw new HttpError(422, 'Animated images are not supported');
  }

  let sanitized;
  try {
    const pipeline = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).rotate();

    if (expectedFormat === 'jpeg') {
      sanitized = await pipeline.removeAlpha().jpeg({ quality: 90 }).toBuffer();
    } else if (expectedFormat === 'png') {
      sanitized = await pipeline.png().toBuffer();
    } else {
      sanitized = await pipeline.webp({ quality: 90 }).toBuffer();
    }
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit') || msg.includes('exceeds')) {
      throw new HttpError(413, 'Image dimensions are too large');
    }
    throw new HttpError(422, 'Invalid or damaged image');
  }

  if (sanitized.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, 'Decoded image exceeds 5 MB; resize it and try again');
  }
  return sanitized;
}

export async function validateImageUpload(file) {
  if (!file || !file.buffer) {
    throw new HttpError(422, 'File upload is required');
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
    throw new HttpError(422, 'Unsupported image type');
  }
  if (file.buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, 'Image exceeds 5 MB');
  }
  if (!hasMagicBytes(file.buffer, file.mimetype)) {
    if (
      file.mimetype === 'image/webp' &&
      file.buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    ) {
      throw new HttpError(422, 'Invalid WebP image');
    }
    throw new HttpError(422, 'Image content does not match type');
  }
  return sanitizeImage(file.buffer, file.mimetype);
}

export async function validateTaskAttachmentUpload(file) {
  if (!file || !file.buffer) {
    throw new HttpError(422, 'File upload is required');
  }
  if (file.mimetype === 'application/pdf') {
    if (file.buffer.length > MAX_IMAGE_BYTES) {
      throw new HttpError(413, 'File exceeds 5 MB');
    }
    if (file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new HttpError(422, 'File content does not match PDF type');
    }
    return {
      data: file.buffer,
      extension: '.pdf',
      contentType: 'application/pdf',
    };
  }
  const sanitized = await validateImageUpload(file);
  return {
    data: sanitized,
    extension: EXT_MAP[file.mimetype],
    contentType: file.mimetype,
  };
}

export function safeUploadName(userId, originalName, contentType) {
  const extension = EXT_MAP[contentType] || '';
  const base = path.basename(String(originalName || 'upload'), path.extname(String(originalName || 'upload')));
  const stem = base.slice(0, 30);
  const sanitized = stem.replace(/[^a-zA-Z0-9_-]/g, '');
  return `${userId}-${sanitized || 'upload'}${extension}`;
}
