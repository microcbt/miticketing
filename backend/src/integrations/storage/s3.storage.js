import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export class S3ObjectStorage {
  constructor({
    bucket,
    region = undefined,
    endpoint = undefined,
    accessKey = undefined,
    secretKey = undefined,
    signedUrlTtlSeconds = 900,
    client = null,
  }) {
    if (!bucket) {
      throw new Error('STORAGE_BUCKET is required');
    }
    this.bucket = bucket;
    this.signedUrlTtlSeconds = signedUrlTtlSeconds;
    this.client =
      client ||
      new S3Client({
        region: region || 'us-east-1',
        ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
        ...(accessKey && secretKey
          ? {
              credentials: {
                accessKeyId: accessKey,
                secretAccessKey: secretKey,
              },
            }
          : {}),
      });
  }

  async put(key, data, contentType) {
    const isPdf =
      contentType === 'application/pdf' || String(key || '').toLowerCase().endsWith('.pdf');
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        ...(isPdf ? { ContentDisposition: 'attachment' } : {}),
      })
    );
    return { key, url: `s3://${this.bucket}/${key}` };
  }

  async getUrl(key) {
    const isPdf = String(key || '').toLowerCase().endsWith('.pdf');
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(isPdf ? { ResponseContentDisposition: 'attachment' } : {}),
    });
    return getSignedUrl(this.client, command, {
      expiresIn: this.signedUrlTtlSeconds,
    });
  }

  async delete(key) {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );
  }
}
