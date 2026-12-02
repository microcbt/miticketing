import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';
import { hmacSha256Hex } from '../../utils/crypto.js';

export function localSignature(key, expires, config = env) {
  return hmacSha256Hex(config.secretKey, `event-cover:${key}:${expires}`);
}

export class LocalObjectStorage {
  constructor(root = env.storageLocalRoot, config = env) {
    this.root = path.resolve(root);
    this.config = config;
  }

  resolveSafePath(key) {
    const cleanKey = String(key || '').replace(/^\/+/, '');
    const target = path.resolve(this.root, cleanKey);
    const rel = path.relative(this.root, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Unsafe storage key');
    }
    return { target, cleanKey };
  }

  async put(key, data, _contentType) {
    const { target, cleanKey } = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    return { key: cleanKey, url: `/uploads/${cleanKey}` };
  }

  async delete(key) {
    const { target } = this.resolveSafePath(key);
    await fs.rm(target, { force: true });
  }

  async getUrl(key) {
    const expires = Math.floor(Date.now() / 1000) + this.config.storageSignedUrlTtlSeconds;
    const params = new URLSearchParams({
      key,
      expires: String(expires),
      signature: localSignature(key, expires, this.config),
    });
    return `${this.config.apiV1Prefix}/events/media/local?${params.toString()}`;
  }
}
