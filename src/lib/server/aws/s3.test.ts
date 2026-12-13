import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Mock the AWS SDK so these tests never touch a real bucket.
const { send, getSignedUrl } = vi.hoisted(() => ({
  send: vi.fn(),
  getSignedUrl: vi.fn(),
}));

vi.mock('@aws-sdk/client-s3', () => {
  class Command {
    constructor(public input: unknown) {}
  }
  return {
    S3Client: class {
      send = send;
    },
    DeleteObjectCommand: class extends Command {},
    GetObjectCommand: class extends Command {},
    HeadObjectCommand: class extends Command {},
    PutObjectCommand: class extends Command {},
  };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl }));

const headObjectResponse = (metadata: Record<string, string>) => ({
  $metadata: { httpStatusCode: 200, requestId: 'req' },
  ContentLength: 1234,
  ContentType: 'image/png',
  Metadata: metadata,
});

// Re-import for every test so each one starts with empty caches.
async function loadS3() {
  vi.resetModules();
  return await import('./s3');
}

beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  getSignedUrl.mockReset();
  let n = 0;
  getSignedUrl.mockImplementation(async () => `https://signed.example/${++n}`);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getMetadata', () => {
  test('returns the same Metadata shape on a miss and on a cache hit', async () => {
    const s3 = await loadS3();
    send.mockResolvedValue(headObjectResponse({ width: '48', height: '48' }));

    const first = await s3.getMetadata('k');
    const second = await s3.getMetadata('k');

    expect(first).toEqual({ width: '48', height: '48' });
    expect(second).toEqual(first);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('caches objects without metadata too', async () => {
    const s3 = await loadS3();
    send.mockResolvedValue({ $metadata: {}, Metadata: undefined });

    expect(await s3.getMetadata('k')).toBeUndefined();
    expect(await s3.getMetadata('k')).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('refetches after the entry expires', async () => {
    const s3 = await loadS3();
    send.mockResolvedValue(headObjectResponse({ width: '1' }));

    await s3.getMetadata('k');
    vi.advanceTimersByTime(60 * 60 * 1000);
    await s3.getMetadata('k');

    expect(send).toHaveBeenCalledTimes(2);
  });

  test('holds at most 1000 entries', async () => {
    const s3 = await loadS3();
    send.mockResolvedValue(headObjectResponse({ width: '1' }));

    for (let i = 0; i < 1001; i++) await s3.getMetadata(`k${i}`);
    expect(send).toHaveBeenCalledTimes(1001);

    // The newest is still cached; the oldest was evicted.
    await s3.getMetadata('k1000');
    expect(send).toHaveBeenCalledTimes(1001);
    await s3.getMetadata('k0');
    expect(send).toHaveBeenCalledTimes(1002);
  });

  test('uploadFile invalidates the cached metadata', async () => {
    const s3 = await loadS3();
    send.mockResolvedValueOnce(headObjectResponse({ width: '1' }));
    await s3.getMetadata('k');

    send.mockResolvedValueOnce({}); // PutObject
    await s3.uploadFile('k', new File(['x'], 'x.png'), { width: '2' });

    send.mockResolvedValueOnce(headObjectResponse({ width: '2' }));
    expect(await s3.getMetadata('k')).toEqual({ width: '2' });
  });
});

describe('getPresignedUrl', () => {
  test('returns the cached URL until the cache TTL, which is shorter than the URL expiry', async () => {
    const s3 = await loadS3();

    const first = await s3.getPresignedUrl('k');
    vi.advanceTimersByTime(6 * 60 * 60 * 1000 - 1);
    expect(await s3.getPresignedUrl('k')).toBe(first);
    vi.advanceTimersByTime(1);
    expect(await s3.getPresignedUrl('k')).not.toBe(first);

    // URLs are signed for 12 hours; the cache keeps them for 6.
    expect(getSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 43200 });
    expect(getSignedUrl).toHaveBeenCalledTimes(2);
  });

  test('holds at most 1000 entries', async () => {
    const s3 = await loadS3();
    for (let i = 0; i < 1001; i++) await s3.getPresignedUrl(`k${i}`);
    await s3.getPresignedUrl('k0');
    expect(getSignedUrl).toHaveBeenCalledTimes(1002);
  });
});

describe('getSignedUrlsAndMetadata', () => {
  test('returns Metadata for every key on repeat calls', async () => {
    const s3 = await loadS3();
    send.mockResolvedValue(headObjectResponse({ width: '48', height: '48' }));

    const a = await s3.getSignedUrlsAndMetadata(['k']);
    const b = await s3.getSignedUrlsAndMetadata(['k']);

    expect(a.s3ObjectMetadatas.k).toEqual({ width: '48', height: '48' });
    expect(b.s3ObjectMetadatas.k).toEqual(a.s3ObjectMetadatas.k);
    expect(b.s3ObjectUrls.k).toBe(a.s3ObjectUrls.k);
  });
});
