import path from 'node:path';
import { env } from '../../config/env.js';
import { LocalObjectStorage, localSignature } from './local.storage.js';
import { S3ObjectStorage } from './s3.storage.js';

export { LocalObjectStorage, localSignature, S3ObjectStorage };

export function eventCoverKey(communityId, eventId, filename) {
  const safe = path.basename(String(filename || 'cover'));
  return `communities/${communityId}/events/${eventId}/cover/${safe}`;
}

export function getObjectStorage(config = env) {
  if (config.storageProvider === 's3') {
    return new S3ObjectStorage({
      bucket: config.storageBucket || '',
      region: config.storageRegion || undefined,
      endpoint: config.storageEndpoint || undefined,
      accessKey: config.storageAccessKey || undefined,
      secretKey: config.storageSecretKey || undefined,
      signedUrlTtlSeconds: config.storageSignedUrlTtlSeconds,
    });
  }
  return new LocalObjectStorage(config.storageLocalRoot, config);
}

export function managedCoverKey(identity, communityId, eventId, config = env) {
  if (!identity) return null;
  const prefix =
    config.storageProvider === 's3' ? `s3://${config.storageBucket}/` : '/uploads/';
  let key = null;
  if (identity.startsWith(prefix)) {
    key = identity.slice(prefix.length);
  } else if (config.storageProvider === 's3' && identity.startsWith('https://')) {
    try {
      const parsed = new URL(identity);
      const endpointHost = config.storageEndpoint ? new URL(config.storageEndpoint).hostname : null;
      const bucket = config.storageBucket || '';
      const urlPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
      if (endpointHost && parsed.hostname === endpointHost && urlPath.startsWith(`${bucket}/`)) {
        key = urlPath.slice(bucket.length + 1);
      } else {
        const allowedHosts = new Set([
          `${bucket}.s3.amazonaws.com`,
          `${bucket}.s3.${config.storageRegion}.amazonaws.com`,
          endpointHost ? `${bucket}.${endpointHost}` : '',
        ]);
        if (allowedHosts.has(parsed.hostname)) {
          key = urlPath;
        } else {
          return null;
        }
      }
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const expected = `communities/${communityId}/events/${eventId}/cover/`;
  if (!key.startsWith(expected) || key.split('/').includes('..') || key.includes('\\')) {
    return null;
  }
  return key;
}

export async function coverDeliveryUrl(identity, communityId, eventId, config = env) {
  const key = managedCoverKey(identity, communityId, eventId, config);
  if (key) {
    return getObjectStorage(config).getUrl(key);
  }
  return identity && (identity.startsWith('https://') || identity.startsWith('http://'))
    ? identity
    : null;
}
