// Create S3 service object
import { BoundedTtlCache } from '$lib/server/boundedTtlCache';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const client = new S3Client({ region: 'us-west-2' });
const bucket = 'cn-uploads-prod';

// Presigned URLs are valid for 12 hours. Cache them for at most 6, so a
// URL handed out from the cache still has at least 6 hours to live in the
// user's browser.
const presignedUrlExpiresInSeconds = 43200;
const presignedUrlCacheTtlMs = 6 * 60 * 60 * 1000;
const cacheMaxEntries = 1000;

const s3ObjectUrlCache = new BoundedTtlCache<string>({
  max: cacheMaxEntries,
  ttlMs: presignedUrlCacheTtlMs,
});
// Only the object's user metadata is stored, not the whole HeadObject response.
const s3ObjectMetadataCache = new BoundedTtlCache<Record<string, string> | undefined>({
  max: cacheMaxEntries,
  ttlMs: 60 * 60 * 1000,
});

const uploadFile = async (
  key: string,
  file: File,
  metadata: Record<string, string> | undefined,
) => {
  // Invalidate caches
  s3ObjectMetadataCache.delete(key);
  s3ObjectUrlCache.delete(key);

  const fileContents = Buffer.from(await file.arrayBuffer());
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: fileContents,
    Metadata: metadata,
  });
  return await client.send(command);
};

const deleteFile = async (key: string) => {
  // Invalidate caches
  s3ObjectMetadataCache.delete(key);
  s3ObjectUrlCache.delete(key);

  const command = new DeleteObjectCommand({
    Bucket: bucket,
    Key: key,
  });
  return await client.send(command);
};

const getPresignedUrl = async (key: string) => {
  // Attempt to get result from cache
  const cached = s3ObjectUrlCache.get(key);
  if (cached) {
    return cached.value;
  }

  // Get the new value
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const signedUrl = await getSignedUrl(client, command, {
    expiresIn: presignedUrlExpiresInSeconds,
  });

  // Cache the value
  s3ObjectUrlCache.set(key, signedUrl);

  return signedUrl;
};

const getMetadata = async (key: string): Promise<Record<string, string> | undefined> => {
  // Return cached result
  const cached = s3ObjectMetadataCache.get(key);
  if (cached) {
    return cached.value;
  }

  // Fetch
  const command = new HeadObjectCommand({
    Bucket: bucket,
    Key: key,
  });
  const result = await client.send(command);

  // Set cache
  s3ObjectMetadataCache.set(key, result.Metadata);

  return result.Metadata;
};

const getSignedUrlsAndMetadata = async (keys: string[]) => {
  const s3ObjectUrls: { [key: string]: string } = {};
  for (const key of keys) {
    s3ObjectUrls[key] = await getPresignedUrl(key);
  }

  const s3ObjectMetadatas: { [key: string]: Record<string, string> | undefined } = {};
  for (const key of keys) {
    s3ObjectMetadatas[key] = await getMetadata(key);
  }

  return { s3ObjectUrls, s3ObjectMetadatas };
};

const getSignedUrlPromises = (keys: string[]) => {
  const s3ObjectUrls: { [key: string]: Promise<string> } = {};
  for (const key of keys) {
    s3ObjectUrls[key] = getPresignedUrl(key);
  }
  return s3ObjectUrls;
};

export {
  deleteFile,
  getMetadata,
  getPresignedUrl,
  uploadFile,
  getSignedUrlsAndMetadata,
  getSignedUrlPromises,
};
