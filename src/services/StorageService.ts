import { S3Client } from 'bun';

export interface UploadParams {
  key: string;
  body: Uint8Array;
  contentType: string;
}

export interface StorageService {
  upload(params: UploadParams): Promise<{ url: string }>;
}

export interface S3StorageConfig {
  bucket: string;
  endpoint?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Base URL objects are served from; defaults to `<endpoint>/<bucket>`. */
  publicUrl?: string;
}

/** Uses Bun's built-in S3 client, so no AWS SDK dependency is needed. */
export class S3StorageService implements StorageService {
  private readonly client: S3Client;
  private readonly publicUrl: string;

  constructor(config: S3StorageConfig) {
    this.client = new S3Client({
      bucket: config.bucket,
      endpoint: config.endpoint,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    });
    const base =
      config.publicUrl ??
      (config.endpoint
        ? `${config.endpoint}/${config.bucket}`
        : `https://${config.bucket}.s3.${config.region ?? 'us-east-1'}.amazonaws.com`);
    this.publicUrl = base.replace(/\/+$/, '');
  }

  async upload({ key, body, contentType }: UploadParams): Promise<{ url: string }> {
    await this.client.write(key, body, { type: contentType });
    return { url: `${this.publicUrl}/${key}` };
  }
}

/** Keeps uploads in memory, for tests and for running without object storage. */
export class InMemoryStorageService implements StorageService {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();

  async upload({ key, body, contentType }: UploadParams): Promise<{ url: string }> {
    this.objects.set(key, { body, contentType });
    return { url: `memory://${key}` };
  }
}
