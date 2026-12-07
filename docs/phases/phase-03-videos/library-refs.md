---
libs:
  "bullmq":
    version: "5.81.6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-06T21:09:54-03:00"
  "@nestjs/bullmq":
    version: "12.0.2"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-06T21:09:54-03:00"
  "@aws-sdk/client-s3":
    version: "3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T21:09:54-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "3.1185.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-06T21:09:54-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T21:08:59-03:00"
---

# Library References — phase-03-videos

Versions are the registry versions checked on 2026-12-06 (`npm view`); none is installed in `nestjs-project/` yet (installed during implementation). `bullmq` is pinned to the 5.x line (`5.81.6`, dist-tag `release-v5.x`) to match the documentation Context7 served (v5.81.5); `@nestjs/bullmq@12.0.2` declares peers `bullmq ^3 || ^4 || ^5 || ^6`, `@nestjs/core`/`common` `^10 || ^11 || ^12`, so it works with the project's NestJS 11. The registry `latest` of bullmq is 6.x — not used because its docs were not verified. Re-check with Context7 if the pin changes.

### bullmq

Used by TD-01, TD-03, TD-11.

- Custom job id for idempotent enqueue (TD-03): `queue.add(name, data, { jobId })`. A job with an existing id is ignored; the id must not contain `:` and must not be only digits (video UUIDs are fine). Caveat: if `removeOnComplete`/`removeOnFail` removes the job, the same id can be added again — keep completed/failed jobs for a bounded time or guard in the worker by DB status.
- Retries with exponential backoff (TD-01/TD-08): `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })` (delay = 2^(attempts-1) × delay; optional `jitter` 0..1).
- Recurring jobs (TD-11): `queue.upsertJobScheduler('scheduler-id', { every: 60000 }, { name, data, opts })` — idempotent upsert, safe to call at every worker boot; a `Worker` on the same queue processes the repeated jobs.
- Types: `import type { Job, Queue } from 'bullmq'`.

### @nestjs/bullmq

Used by TD-01, TD-04.

- Consumer: `@Processor('queue-name') export class X extends WorkerHost { async process(job: Job<T>) { ... } }` (call `super()` in constructors that inject dependencies).
- Producer: inject with `@InjectQueue('queue-name') private readonly queue: Queue`; the name must match `BullModule.registerQueue({ name })`.
- Redis connection configured once via `BullModule.forRoot`/`forRootAsync` (use the Compose service name as host, per CLAUDE.md Docker networking).
- Worker entrypoint (TD-04): `const app = await NestFactory.createApplicationContext(WorkerModule); app.enableShutdownHooks();` — no HTTP listener, SIGTERM closes the BullMQ worker gracefully.

### @aws-sdk/client-s3

Used by TD-02, TD-09, TD-10.

- Client for an S3-compatible server: `new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } })`.
- **Required for presigned uploads on this stack (found in the SeaweedFS spike):** set `requestChecksumCalculation: 'WHEN_REQUIRED'` and `responseChecksumValidation: 'WHEN_REQUIRED'`. With the default `WHEN_SUPPORTED` the SDK signs `x-amz-checksum-crc32` (of an empty body) into presigned `UploadPart` URLs and the storage answers `BadDigest` (400); `WHEN_REQUIRED` leaves the checksum out (and avoids `x-amz-checksum-mode=ENABLED` in presigned GET URLs).
- Multipart flow (TD-02): `CreateMultipartUploadCommand` → N presigned `UploadPartCommand` (part 5 MiB–5 GiB, max 10,000 parts, last part may be smaller) → client sends each part with `PUT` and collects the `ETag` response header → `CompleteMultipartUploadCommand` with `{ PartNumber, ETag }[]`. Verify the final size with `HeadObjectCommand` (`ContentLength`) against the 10 GiB limit. Cleanup with `AbortMultipartUploadCommand`; `ListMultipartUploadsCommand` for abandoned uploads.
- Two clients/endpoints (TD-10): presign with the **public** endpoint (browser-reachable) and operate (Head/Complete/Abort) with the **internal** Compose-service endpoint; the signature is bound to the host (a URL signed for another host returns 403, verified in the spike).

### @aws-sdk/s3-request-presigner

Used by TD-02, TD-06.

- `getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn })` for part uploads; `getSignedUrl(client, new GetObjectCommand({ Bucket, Key, ResponseContentDisposition }), { expiresIn })` for stream/download. `Range` is sent by the client on the GET (verified: 206 + `Content-Range`, `Accept-Ranges: bytes`).
- `ResponseContentDisposition: 'attachment; filename="..."'` on the command makes the storage return `Content-Disposition` (download endpoint, TD-06).
- Browser uploads need bucket CORS exposing `ETag` (verified: `PutBucketCors` with `ExposeHeaders: ['ETag','Content-Range','Accept-Ranges']`).

### Non-npm components (no Context7 entry)

- **SeaweedFS** — image `chrislusf/seaweedfs:4.56`, command `server -dir=/data -s3 -s3.config=<identities.json>`, S3 on port 8333; smoke test passed (see TD-09 Revisions).
- **FFmpeg / ffprobe** — installed in the worker image (not npm), executed with `child_process.spawn` (TD-05); `fluent-ffmpeg` is not used.
