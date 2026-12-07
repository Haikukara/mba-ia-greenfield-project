---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-06
scope_description: "Backend and infrastructure foundation for video upload and processing: job queue, 10GB upload strategy, S3-compatible storage layout, completion trigger and DB/queue consistency, worker runtime, FFmpeg execution, unique URL, streaming/download and status lifecycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — hosts the new `videos` module, the S3 storage service, the queue producer, the video worker entrypoint, the migration and the new Compose services.
- `next-frontend/` — no TD in this document: the video UI is explicitly out of scope for this phase (challenge statement: "a interface de vídeo não faz parte do escopo desta fase"). The upload/stream contract is exposed to the frontend through the OpenAPI spec already decided in `openapi-docs-nestjs/TD-02`.

Inherited decisions (not reopened): stack NestJS 11 + TypeORM + PostgreSQL 17 (`project-plan.md`), `@nestjs/config` + Joi + `registerAs` namespaces (`phase-01-configuracao-base/TD-01..04`), custom JWT guards, global domain exception filter, class-validator DTOs, `@nestjs/throttler` (`phase-02-auth/TD-02, TD-06..08`), `@nestjs/swagger` (`openapi-docs-nestjs/TD-01`). Object storage family is fixed as S3-compatible by the challenge statement and `docs/diagrams/software-arch.mermaid`; what is decided here is how to use it and which server runs it locally.

Research evidence used (primary sources): AWS S3 multipart limits ([docs.aws.amazon.com](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html): part 5 MiB to 5 GiB, max 10,000 parts, last part has no minimum), Context7 docs for BullMQ (`/taskforcesh/bullmq`), pg-boss (`/timgit/pg-boss`), AWS SDK v3 (`/aws/aws-sdk-js-v3`) and NestJS (`/nestjs/docs.nestjs.com`), plus a registry check run on 2026-12-06 (see TD-09).

---

## TD-01: Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `docs/diagrams/software-arch.mermaid` and `CLAUDE.md` leave the queue as "TBD". The API publishes a job after upload completes and a separate worker consumes it. The queue must give retries with backoff, recovery of jobs whose worker died mid-processing (FFmpeg on a 10GB file can take long) and a visible Compose service, since the challenge requires queue, worker and storage to run for real in Compose. This choice also fixes the Events/Messages contract.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- Redis-backed queue with first-class NestJS integration (`@Processor` + `WorkerHost`, `BullModule.registerQueue`). Supports `attempts` + `backoff` (fixed/exponential), stalled-job recovery (stalled check every 30s by default) and graceful shutdown of the worker.
- **Pros:** de facto standard for Nest; documented in the official NestJS docs; retries, backoff and stalled recovery built in; keeps job traffic out of PostgreSQL; clear "queue" container in Compose matching the diagram.
- **Cons:** adds Redis as a new stateful dependency; job state is not in the same transaction as the video row (needs TD-03); Redis persistence (AOF) must be enabled to survive restarts.

### Option B: pg-boss (queue inside PostgreSQL)
- Jobs live in the existing PostgreSQL 17 (`send`, `work`, `retryLimit`, `retryBackoff`, dead-letter queue, `singletonKey`).
- **Pros:** zero new infrastructure; a job can be created in the same database as the video row; retries, backoff and dead-letter built in.
- **Cons:** no official Nest integration (custom provider/lifecycle needed); no distinct queue service in Compose (the diagram's "Message Queue" container would be the `db` service, which weakens the "queue subindo via Compose" criterion); job polling adds load and schema objects to the application database.

### Option C: RabbitMQ (AMQP) via `@nestjs/microservices`
- Broker with durable queues, acks and dead-letter exchanges; consumed through the Nest RMQ transport.
- **Pros:** real broker with strong delivery guarantees; native dead-lettering.
- **Cons:** retry/backoff has to be modeled with DLX + TTL queues by hand; heavier operationally; the Nest RMQ transport is request/event oriented, not a job-queue API (no stalled-job concept, no per-job state).

**Recommendation:** **Option A (BullMQ + Redis)** — it is the only option that gives retries, exponential backoff and stalled-job recovery out of the box with an official Nest integration, and it yields a visible queue service in Compose as the architecture diagram and the grading criteria expect. Its main cost (no shared transaction with PostgreSQL) is handled in TD-03. Exact `bullmq`/`@nestjs/bullmq` versions must be pinned in `library-refs.md` during `plan-resolve`.

**Decision:** A (BullMQ + Redis)
**Libraries:** bullmq, @nestjs/bullmq

---

## TD-02: Large-File Upload Strategy (up to 10GB)

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** The file must never flow through the API process. A single S3 `PUT` is capped at 5 GiB (S3 limits above), so a 10GB file cannot use a single presigned PUT. The handshake spans API and client (frontend is out of scope, but the contract is fixed here and published in OpenAPI). Starting the upload must also pre-register the video as a draft (the row exists before the first byte is sent). The size limit cannot be enforced by the storage on presigned parts, so the API must verify it at completion. Interpretation to confirm: "10GB" = 10 GiB (10 × 1024³ bytes).

**Options:**

### Option A: Presigned S3 multipart upload (client uploads parts directly to storage)
- `POST /videos` creates the draft row, calls `CreateMultipartUpload` and returns `uploadId` + part size; the client asks the API for presigned `UploadPart` URLs (batched), uploads parts in parallel straight to storage, then calls the API to complete (`CompleteMultipartUpload` with ETags). Parts are resumable/retryable individually.
- **Pros:** zero upload bytes through the API; resumable per part; uses plain S3 API available on every S3-compatible server; with a 64 MiB part size a 10 GiB file is 160 parts (limit 10,000); fits "upload direto ao storage" named in the challenge.
- **Cons:** more API calls (init, sign parts, complete, abort); client must handle part retries and expose the `ETag` header (storage CORS config required); size enforcement only at completion (`HeadObject` after complete, abort/delete if above limit); orphaned incomplete multipart uploads need a cleanup rule.

### Option B: Single presigned PUT
- API returns one presigned `PUT` URL.
- **Pros:** simplest contract.
- **Cons:** not viable: S3 single PUT is limited to 5 GiB, below the 10GB requirement; no resume.

### Option C: Resumable protocol (tus) with an S3 backend
- A tus server (e.g. `@tus/server` with S3 store) receives chunks and forwards them to storage.
- **Pros:** standard resumable protocol with ready client libraries.
- **Cons:** upload bytes pass through a tus server process that must be built, deployed and scaled; adds a component not in the architecture diagram; duplicates what S3 multipart already gives.

### Option D: API-proxied streaming multipart (busboy/multer-streaming to S3)
- Client sends `multipart/form-data` to the API, which streams to S3 with `@aws-sdk/lib-storage`.
- **Pros:** single endpoint; server-side size control while streaming.
- **Cons:** holds API connections and bandwidth for the whole 10GB transfer (the exact failure mode the challenge lists as automatic rejection: "passar o arquivo de 10GB pela API"); no resume.

**Recommendation:** **Option A** — the only option that is both viable above 5 GiB and keeps the API out of the data path, using the S3 API that every S3-compatible server implements. Parameters to fix in the plan: part size (suggested 64 MiB), presigned URL TTL, max size 10 GiB verified with `HeadObject` before moving to processing.

**Decision:** A (Presigned S3 multipart upload; max size 10 GiB = 10 × 1024³ bytes)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Upload-Completion Trigger and DB/Queue Consistency

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** After the upload finishes, the video must move `draft → processing` and a job must be enqueued. Writing to PostgreSQL and publishing to Redis cannot share a transaction (if TD-01 = A), so a crash between the two can leave a video in `processing` with no job. Also, how the API learns that the upload finished must work on any S3-compatible server.

**Options:**

### Option A: Client-driven completion + enqueue after commit + reconciliation
- Client calls `POST /videos/:id/upload/complete`; the API completes the multipart upload, verifies size (`HeadObject`), commits `status=processing` and then enqueues the job using the video id as `jobId` (idempotent). A periodic reconciliation (or startup sweep) re-enqueues videos stuck in `processing` without a job.
- **Pros:** no dependency on storage event notifications; simple to test end to end; idempotent `jobId` makes re-enqueue safe.
- **Cons:** a crash between commit and enqueue is only repaired by the sweep; the sweep is extra code to write and test.

### Option B: Transactional outbox
- Same endpoint, but the job intent is written to an `outbox` table in the same transaction as the status change; a relay publishes it to the queue.
- **Pros:** no lost job by construction.
- **Cons:** new table, relay process and polling for a single event type; more moving parts than the phase needs.

### Option C: Storage event notifications (S3 event → queue/webhook)
- Storage emits `ObjectCreated` and a consumer starts processing.
- **Pros:** API is not involved after the last part.
- **Cons:** event notification support and configuration differ between S3-compatible servers (not portable to AWS S3 in production without rework); harder to test deterministically in Compose.

**Recommendation:** **Option A** — the explicit completion call is already required by multipart upload (TD-02), so it is the natural trigger; idempotent `jobId` plus a reconciliation sweep covers the dual-write gap without introducing an outbox. The failure semantics (what the sweep re-enqueues and after how long) belong to TD-08.

**Decision:** A (Client-driven completion + idempotent enqueue + reconciliation)
**Libraries:** bullmq

---

## TD-04: Video Worker Runtime

**Scope:** Repo-wide

**Capability:** Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The architecture diagram defines a separate "Video Worker (FFmpeg)" container that consumes jobs, reads/writes storage and updates the database. The worker needs FFmpeg/ffprobe binaries, the same TypeORM entities and S3 client as the API, and must not run inside the API process (long CPU/IO work).

**Options:**

### Option A: Second entrypoint of the same NestJS project, separate Compose service
- A `worker` entrypoint boots `NestFactory.createApplicationContext` (no HTTP server) with a `WorkerModule` that registers the BullMQ `@Processor`; shares entities, config and storage service with the API. Compose runs it as its own service from an image that includes FFmpeg.
- **Pros:** reuses entities, config validation and the S3 service; one `package.json`, one test setup; matches the Nest docs pattern for processes without HTTP; FFmpeg is installed only in the worker image.
- **Cons:** the project's `Dockerfile.dev` (single image) must be split or extended for the worker; shared code makes it easy to couple API and worker modules if boundaries are not kept.

### Option B: Independent worker package (own `package.json` and Dockerfile)
- A separate Node project under the repo that talks to the same DB/queue/storage.
- **Pros:** hard isolation of dependencies and deploys.
- **Cons:** duplicates entity definitions and config or requires a shared package (monorepo tooling the repo does not have); more setup for the same behavior.

### Option C: Processor inside the API process
- `@Processor` registered in the API.
- **Pros:** no new container.
- **Cons:** violates the diagram (Video Worker is a separate container) and the "sem travar a API" intent; FFmpeg load competes with request handling.

**Recommendation:** **Option A** — keeps entities, config and S3 code in one place while still running worker and API as separate containers, as the diagram requires; FFmpeg lives only in the worker image. The compose structure (service names, how the worker image is built) is a planning detail resolved in `plan-build`.

**Decision:** A (Second entrypoint of the same Nest project, separate Compose service)

---

## TD-05: FFmpeg Execution and Media Input

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must extract duration and metadata and produce a thumbnail frame from a file that can be 10GB. Downloading the whole object to local disk first costs time and disk; wrapping libraries add a dependency.

**Options:**

### Option A: `ffprobe`/`ffmpeg` via `child_process.spawn`, reading the input from a presigned GET URL
- `ffprobe -print_format json -show_format -show_streams <url>` for metadata; `ffmpeg -ss <t> -i <url> -frames:v 1 <out.jpg>` for the thumbnail (seek via HTTP range), then upload the JPEG to storage. Timeouts and exit-code handling in our code.
- **Pros:** no wrapper dependency; does not copy 10GB to disk when the container is seekable over HTTP; easy to unit-test the command builder and to integration-test against real files.
- **Cons:** depends on the storage serving HTTP `Range`; for some containers (e.g. MP4 with `moov` atom at the end) seeking over HTTP issues extra range requests; presigned URL TTL must outlive the job.

### Option B: Download to a temporary volume, then run FFmpeg on the local file
- Stream the object to disk, process, delete.
- **Pros:** most robust against odd containers.
- **Cons:** up to 10GB of scratch disk per concurrent job and a full read before any result; slower.

### Option C: `fluent-ffmpeg` wrapper
- Fluent API over the same binaries.
- **Pros:** friendlier API.
- **Cons:** extra dependency over a CLI we can call directly; its maintenance status must be verified before adopting (to check during `plan-resolve` with Context7).

**Recommendation:** **Option A** — avoids copying 10GB and needs no wrapper; Option B stays the documented fallback if the chosen storage server (TD-09) does not serve ranges reliably. Thumbnail instant (suggestion: a fixed fraction of duration or a fixed second, whichever is smaller) and the metadata fields persisted are Data Model details for `plan-build`.

**Decision:** A (spawn ffprobe/ffmpeg on presigned URL)

---

## TD-06: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Players need HTTP `Range` and `206 Partial Content`. The architecture diagram shows the frontend streaming from object storage. The same object serves playback and download (`Content-Disposition: attachment`). Access rules beyond ownership (public/unlisted visibility) belong to Phase 04, so the phase-3 contract must leave a place to enforce them later.

**Options:**

### Option A: Stable API endpoint that redirects (302) to a short-lived presigned GET URL
- `GET /videos/:publicId/stream` and `/download` check the video exists and is `ready`, then redirect to a presigned URL (download adds `ResponseContentDisposition=attachment`). The storage serves `Range`/`206` itself.
- **Pros:** API never carries video bytes; stable public URL; a single place (the endpoint) to add visibility rules in Phase 04; matches the diagram (frontend streams from storage).
- **Cons:** presigned URL expires mid-playback if TTL is short; relies on the player re-sending `Range` after the redirect (to be verified in tests); storage must be reachable by the client (see TD-10 endpoint note).

### Option B: API proxies the object with `Range` support
- API reads `GetObject` with the requested range and pipes it back with `206`.
- **Pros:** one URL, no signed-URL expiry, full control of headers.
- **Cons:** all playback and download traffic crosses the API (the main bottleneck the phase is trying to avoid); must implement `Range` parsing correctly.

### Option C: Public-read bucket with direct object URLs
- Bucket policy makes objects public; the video record stores the URL.
- **Pros:** simplest delivery.
- **Cons:** no access control point for Phase 04 visibility (unlisted/public) and no revocation; unique URL would depend on a guessable/permanent storage path.

**Recommendation:** **Option A** — keeps bytes off the API while preserving a stable, controllable endpoint; use a TTL long enough for playback and verify Range-after-redirect with a real storage in integration/e2e tests. Whether the endpoint is anonymous in Phase 03 is an open question (see Notes).

**Decision:** A (API endpoint → 302 to presigned GET; anonymous access in Phase 03, permissioning deferred to Phase 04)
**Libraries:** @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-06 — Fixes the open question left in the Recommendation: `GET /videos/:publicId/stream` and `/download` are **anonymous** in Phase 03; access permissioning/visibility is defined in Phase 04. _Rationale:_ user decision during plan-resolve; the Recommendation prose ("an open question") is superseded by this revision.

---

## TD-07: Unique Public Video Identifier (URL Único)

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a public identifier used in its URL, distinct from the internal primary key. The existing entities (`users`, `channels`) use `uuid` primary keys (`@PrimaryGeneratedColumn('uuid')`). Collisions must be impossible or handled.

**Options:**

### Option A: Reuse the UUID primary key as the public identifier
- URL is `/videos/<uuid>`.
- **Pros:** no extra column; collision-free by construction.
- **Cons:** long URL; couples the public URL to the internal key.

### Option B: Separate short random id (e.g. 11 URL-safe chars from `crypto.randomBytes`) with a UNIQUE index
- A `public_id` column generated at draft creation; on unique-violation, regenerate (bounded retries).
- **Pros:** short, shareable, non-sequential, independent of the PK; uniqueness enforced by the database constraint, not by probability alone.
- **Cons:** extra column, index and a retry path to implement and test.

### Option C: Slug derived from the title
- **Pros:** readable URLs.
- **Cons:** the title is optional/editable (editing is Phase 04), requires collision suffixes and changes the URL on edit; not "unique per video" in a stable way.

**Recommendation:** **Option B** — short, stable and enforced by a UNIQUE constraint; independent of the title, which Phase 04 makes editable. Option A is an acceptable fallback if the plan prefers zero extra code.

**Decision:** B (Short random id + UNIQUE index)

---

## TD-08: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The statement defines the cycle "rascunho → processando → pronto/erro" and requires it to be reflected in the database. Phase 04 introduces a separate "rascunho → publicação" flow and visibility, so the status chosen now must not collide with it. Failure cases: processing job fails after retries; upload started but never completed (orphaned multipart upload and draft row).

**Options:**

### Option A: Single `status` enum (`draft`, `processing`, `ready`, `error`) + `failure_reason`
- Transitions: `draft → processing` at completion; `processing → ready` on worker success; `processing → error` after retries are exhausted, with the reason stored. Queue retries use BullMQ `attempts` + exponential backoff (TD-01); state moves to `error` only when attempts are exhausted. Abandoned drafts are handled by a bounded cleanup (abort multipart upload + delete row) after a configurable age.
- **Pros:** matches the statement literally; simple to query and to test; one column.
- **Cons:** mixes upload/processing state with the "draft" name that Phase 04 reuses for publication; Phase 04 may need a second column or a rename.

### Option B: Two orthogonal fields: processing status (`pending_upload`, `processing`, `ready`, `error`) and publication state added later
- Phase 03 only models processing status; "draft" as a publication concept arrives in Phase 04.
- **Pros:** no semantic collision with Phase 04.
- **Cons:** diverges from the statement's wording ("rascunho"); the pre-registration requirement then has to be expressed as a processing state.

**Recommendation:** **Option A** — mirrors the phase requirement exactly and is the smallest model that satisfies it; the potential overlap with Phase 04 is recorded as a note for that phase rather than designed around now. Retry count, backoff delay and abandoned-draft age are parameters to fix in `plan-build`.

**Decision:** A (Single status enum + failure_reason)

**Revisions:**

- 2026-12-06 — Resolves AMB-1: upload init accepts only the MIME allowlist `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` (otherwise 422); a file that passes the allowlist but fails `ffprobe` (not decodable, no video stream) moves the video to `error` with a `failure_reason`, without retries beyond the queue's transient-failure policy. _Rationale:_ makes the supported formats and the error path explicit and testable.
- 2026-12-06 — Resolves AMB-2: `title` is a required client-supplied field on the upload-init request (draft pre-registration). In Phase 03, `draft` is the processing-lifecycle state only (record created, bytes not yet processed); publication/visibility semantics belong to Phase 04 and may be added as a separate field. _Rationale:_ avoids pre-empting Phase 04 and gives the draft record a meaningful minimal metadata.

---

## TD-09: S3-Compatible Server for the Compose Stack

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The statement says to run MinIO locally. A registry check on 2026-12-06 (`docker manifest inspect`) returned **not available** for `minio/minio:latest`, `quay.io/minio/minio:latest` and the pinned tag `minio/minio:RELEASE.2025-04-22T22-12-26Z`; while `rustfs/rustfs:latest` and `chrislusf/seaweedfs:latest` were available. Web reports state the MinIO community edition entered maintenance mode in December 2025 and the repository was archived on 2026-04-25, with Docker images no longer published (sources differ on dates). The storage must support multipart upload, presigned URLs, CORS exposing `ETag` and HTTP `Range`; none of these were verified on any candidate yet.

**Options:**

### Option A: MinIO (as stated in the challenge)
- **Pros:** the server named in the statement and in most examples.
- **Cons:** official images could not be pulled today; an unmaintained, archived project gets no security fixes; a Compose file that cannot pull its storage image fails the "storage subindo via Compose" criterion.

### Option B: SeaweedFS (`weed server -s3`)
- Apache-2.0 distributed store with an S3 gateway; can run as a single container.
- **Pros:** image available; described in sources as more production-proven than RustFS and with broad S3 coverage; AWS SDK works with a custom endpoint and `forcePathStyle`.
- **Cons:** more internal components (master, volume, filer, S3 gateway); behavior for presigned multipart, CORS and Range is unverified here.

### Option C: RustFS
- Single-binary, MinIO-style S3 server (Apache-2.0).
- **Pros:** image available; simplest Compose service; closest drop-in to MinIO operationally.
- **Cons:** sources disagree on maturity (alpha vs GA); S3 coverage is a "tested subset"; same unverified behaviors as Option B.

**Recommendation:** **Option B (SeaweedFS)** as the working choice, **conditional on a smoke test** (presigned multipart upload with ETag exposure, presigned GET with `Range` → 206) run in the first implementation step; if it fails, fall back to Option C. This differs from the statement's wording ("MinIO") only in the server binary — the S3 API, SDK code and bucket layout do not change — and the user should confirm the substitution.

**Decision:** B (SeaweedFS, conditional on smoke test; fallback C RustFS)

**Revisions:**

- 2026-12-06 — Smoke test passed, so SeaweedFS is confirmed and RustFS fallback is not needed. Image pinned to `chrislusf/seaweedfs:4.56` (digest `sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d`), run as `weed server -dir=/data -s3 -s3.config=<identities.json>`. Verified against it with AWS SDK v3 (`@aws-sdk/client-s3@3.1185.0`, path-style): presigned `UploadPart` PUTs (2×64 MiB + 5 MiB tail) return a quoted `ETag`; `CompleteMultipartUpload` and `HeadObject` report the exact size; presigned GET with `Range` returns 206 with `Content-Range` (also across part boundaries and open-ended); `ResponseContentDisposition` is honored; `ListMultipartUploads`/`AbortMultipartUpload` work; `PutBucketCors` is accepted and preflight/GET responses expose `ETag`, `Content-Range`, `Accept-Ranges`; a URL signed for one host returns 403 on another host (confirms TD-10's internal vs public endpoint). _Rationale:_ closes the condition of the Decision. The user accepted the MinIO → SeaweedFS substitution.
- 2026-12-06 — Implementation constraint found by the spike: AWS SDK v3 client must be created with `requestChecksumCalculation: 'WHEN_REQUIRED'` (and `responseChecksumValidation: 'WHEN_REQUIRED'`); otherwise presigned `UploadPart` URLs embed `x-amz-checksum-crc32` of an empty body and the storage rejects the upload with `BadDigest` (HTTP 400).

---

## TD-10: Bucket/Key Layout and Presigning Endpoint Configuration

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The statement says the layout and how presigned upload is used are ours to decide. Two points are cross-component (env schema, Compose, signing code): (1) how objects are keyed, and (2) presigned URLs embed the host they were signed for. Inside Docker the API/worker reach storage by service name (project rule: never `localhost`), but the client uploading or playing a video runs outside Docker and cannot resolve that name, so the host used for signing must be a client-reachable endpoint while server-side calls use the internal one.

**Options:**

### Option A: One bucket, key prefix per video (`videos/{videoId}/original.<ext>`, `videos/{videoId}/thumbnail.jpg`), two endpoint settings
- A single bucket for originals and thumbnails; keys derived from the internal video id. Config carries an internal endpoint (service name) for server calls and a public endpoint used only to presign.
- **Pros:** all assets of a video share a prefix (simple deletion, lifecycle rules per prefix); one bucket to provision; keys never contain user-supplied names.
- **Cons:** originals and thumbnails cannot have different bucket-level policies; two endpoint env vars to keep consistent.

### Option B: Two buckets (`videos`, `thumbnails`)
- **Pros:** separate policies/lifecycle per asset type (e.g. future public thumbnails).
- **Cons:** two buckets to provision and configure; per-video operations span buckets.

### Option C: Key from the public id or original filename
- **Pros:** readable keys.
- **Cons:** the public id can be regenerated/changed policy-wise and filenames are user-controlled (collisions, unsafe characters).

**Recommendation:** **Option A** — one bucket with per-video prefixes, keyed by the immutable internal id, plus separate internal and public endpoint settings. The exact env variable names belong to the canonical env key set resolved in `plan-build` (Joi schema + `compose.yaml` + `.env.example` must agree).

**Decision:** A (One bucket, per-video prefix, internal + public endpoints)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-11: Scheduler for Recurring Maintenance Jobs (Reconciliation Sweep and Abandoned-Draft Cleanup)

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** TD-03 needs a periodic reconciliation that re-enqueues videos stuck in `processing` without a job, and TD-08 needs a cleanup that aborts the multipart upload and deletes drafts abandoned for longer than a configurable age. Both are recurring work with no request that triggers them, and the validation report (MD-1) found no decision on how they are scheduled or which process owns them. With the API and the worker as separate containers (TD-04), running the same schedule in more than one replica must not duplicate the work.

**Options:**

### Option A: BullMQ job scheduler on a maintenance queue, owned by the worker
- The worker upserts named job schedulers (`queue.upsertJobScheduler(id, { pattern }, template)`) at startup; the produced jobs are consumed by the worker like any other job, with the same `attempts`/backoff settings. `upsert` is idempotent, so restarts and replicas do not create duplicate schedules.
- **Pros:** no new dependency (BullMQ is already chosen in TD-01); one schedule per scheduler id regardless of replica count; retries and failure visibility come with the queue.
- **Cons:** schedule definition lives in Redis, so it must be re-upserted at every worker boot (cheap, but it must be written and tested); maintenance logic becomes queue job handlers.

### Option B: `@nestjs/schedule` (`@Cron`) inside the worker process
- Declarative cron methods in a worker module (`ScheduleModule.forRoot()` imported once).
- **Pros:** simplest code; official NestJS package.
- **Cons:** new dependency; every worker replica runs its own cron, so work is duplicated unless a lock is added; no retry/backoff or job history by default.

### Option C: External scheduler calling an internal API endpoint
- A cron container (or host cron) calls a protected endpoint on the API.
- **Pros:** schedule is independent of the app processes.
- **Cons:** an extra component and an extra authenticated endpoint that is not part of the product API; harder to test in Compose.

**Recommendation:** **Option A** — it reuses the queue chosen in TD-01 and gives idempotent, replica-safe schedules plus retries without a new dependency; the sweep and cleanup then run in the worker, which already has the database, storage and queue clients. The interval and the abandoned-draft age are parameters to fix in `plan-build`.

**Decision:** A (BullMQ job scheduler on a maintenance queue, owned by the worker)
**Libraries:** bullmq

---

## Libraries Note

Library versions were checked on 2026-12-06 against the npm registry: `bullmq@6.7.13`, `@nestjs/bullmq@12.0.2` (peers: `@nestjs/core`/`common` `^10 || ^11 || ^12`, `bullmq ^3..^6`), `@aws-sdk/client-s3@3.1185.0`, `@aws-sdk/s3-request-presigner@3.1185.0`. FFmpeg/ffprobe are OS binaries installed in the worker image (not npm; `fluent-ffmpeg` is not used, TD-05). Documentation lookup for each library happens in plan-resolve (`library-refs.md`).

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Job Queue Technology | A (BullMQ + Redis) | **A** |
| TD-02 | Cross-layer | Large-File Upload Strategy (10GB) | A (Presigned S3 multipart) | **A** |
| TD-03 | Backend | Upload-Completion Trigger and DB/Queue Consistency | A (Client-driven completion + idempotent enqueue + reconciliation) | **A** |
| TD-04 | Repo-wide | Video Worker Runtime | A (Second entrypoint of the same Nest project, separate Compose service) | **A** |
| TD-05 | Backend | FFmpeg Execution and Media Input | A (spawn ffprobe/ffmpeg on presigned URL) | **A** |
| TD-06 | Cross-layer | Streaming and Download Delivery | A (API endpoint → 302 to presigned GET) | **A** |
| TD-07 | Backend | Unique Public Video Identifier | B (Short random id + UNIQUE index) | **B** |
| TD-08 | Backend | Video Status Lifecycle and Failure Handling | A (Single status enum + failure_reason) | **A** |
| TD-09 | Repo-wide | S3-Compatible Server for the Compose Stack | B (SeaweedFS, conditional on smoke test) | **B** |
| TD-10 | Backend | Bucket/Key Layout and Presigning Endpoint | A (One bucket, per-video prefix, internal + public endpoints) | **A** |
| TD-11 | Backend | Scheduler for Recurring Maintenance Jobs | A (BullMQ job scheduler owned by the worker) | **A** |

---

## Notes for downstream pipeline

- **Dependencies between TDs:** TD-03 depends on TD-01 (A) and TD-02 (A); TD-05 depends on TD-09 (range support) and TD-10 (presigned GET host); TD-06 depends on TD-10; TD-08 depends on TD-01 (retry parameters) and TD-03 (sweep).
- **Resolved by the user (2026-12-06):** `GET /videos/:publicId/stream` and `/download` are anonymous in Phase 03; access permissioning/visibility is defined in Phase 04.
- **Resolved by the user (2026-12-06):** maximum size is 10 GiB (10 × 1024³ bytes); all recommendations accepted, including the MinIO → SeaweedFS substitution (TD-09, conditional on the smoke test).
- **Baseline observation (not a TD):** `npm test` runs `*.spec.ts` and `*.integration-spec.ts` in parallel against the same database, and 5 suites failed in a first baseline run on 2026-12-06; `npm run lint` reported 150 errors in existing Phase 02 code. Both pre-date this phase and must be understood before the Definition of Done can be claimed.
