---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-06T21:09:54-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-06T21:09:54-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-06T21:08:59-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar, no `nestjs-project/`, o armazenamento S3-compatível, a fila de processamento e um worker FFmpeg em containers próprios, mais o módulo `videos`: upload de até 10GB direto ao storage (multipart pré-assinado, sem passar pela API), pré-cadastro automático do vídeo como rascunho, processamento automático (duração, metadados e thumbnail), URL única por vídeo, streaming com suporte a `Range` e download, com o ciclo de status `draft → processing → ready | error`.

---

## Step Implementations

### SI-03.1 — Infra: dependências, imagens e serviços Compose

**Description:** Instalar as bibliotecas de fila e S3 e subir, via Compose, o Redis, o storage S3-compatível e o container do worker com FFmpeg, para que fila, storage e worker existam de verdade antes de qualquer código de domínio.

**Technical actions:**

1. Instalar no container `npm install bullmq@5.81.6 @nestjs/bullmq@12.0.2 @aws-sdk/client-s3@3.1185.0 @aws-sdk/s3-request-presigner@3.1185.0` e versionar `package.json` + `package-lock.json` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-10`; versões de `library-refs.md`)
2. Adicionar `ffmpeg` (apt) ao `Dockerfile.dev` antes de `USER node`, para que testes e a API tenham `ffprobe`/`ffmpeg`; criar `Dockerfile.worker` (base `node:25.6.0-slim` + `ffmpeg`, `npm ci`, `npm run build`, `CMD ["node", "dist/worker/main.js"]`) e `.dockerignore` com `node_modules` e `dist` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`)
3. Criar `docker/storage/s3.json` com a identidade S3 de desenvolvimento (access key/secret key locais, os mesmos valores de `.env.example`) para o SeaweedFS (per `phase-03-videos/TD-09`)
4. Em `compose.yaml` adicionar os serviços `redis` (`redis:7-alpine`, healthcheck `redis-cli ping`), `storage` (`chrislusf/seaweedfs:4.56`, comando `server -dir=/data -s3 -s3.config=/etc/seaweedfs/s3.json -volume.max=20`, porta `8333`, volume nomeado `storage-data`, `s3.json` montado somente leitura) e `video-worker` (build `Dockerfile.worker`, `env_file: .env`, `depends_on` db e redis `service_healthy` + storage `service_started`, `restart: unless-stopped`); incluir `redis` e `storage` no `depends_on` de `nestjs-api` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-04`, `phase-03-videos/TD-09`)
5. Acrescentar a `.env.example` as chaves `REDIS_HOST=redis`, `REDIS_PORT=6379`, `STORAGE_ENDPOINT=http://storage:8333`, `STORAGE_PUBLIC_ENDPOINT=http://localhost:8333`, `STORAGE_REGION=us-east-1`, `STORAGE_BUCKET=videos`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_CORS_ORIGINS=http://localhost:3001` (hosts = nomes dos serviços Compose, per `CLAUDE.md` Docker Networking; per `phase-03-videos/TD-10`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d redis storage` deixa os dois containers em `running` em `docker compose ps`
- `docker compose exec redis redis-cli ping` responde `PONG`
- `curl -s -o /dev/null -w "%{http_code}" http://localhost:8333/` sem credenciais retorna `403` (autenticação S3 ativa)
- `docker compose build video-worker` conclui e `docker compose run --rm --entrypoint ffprobe video-worker -version` imprime a versão do ffprobe
- `docker compose exec nestjs-api ffmpeg -version` imprime a versão do ffmpeg

---

### SI-03.2 — Configuração e validação de ambiente (storage, queue, videos)

**Description:** Expor storage, Redis e parâmetros de vídeo como namespaces `registerAs` validados por Joi, para que API e worker leiam a mesma configuração e a aplicação falhe cedo quando faltar variável.

**Technical actions:**

1. Criar `src/config/storage.config.ts` com `registerAs('storage', ...)`: `endpoint` (`STORAGE_ENDPOINT`), `publicEndpoint` (`STORAGE_PUBLIC_ENDPOINT`), `region` (`STORAGE_REGION`, default `us-east-1`), `bucket` (`STORAGE_BUCKET`), `accessKey`, `secretKey`, `corsOrigins` (`STORAGE_CORS_ORIGINS`, lista separada por vírgula) (per `phase-03-videos/TD-10`; convenção `registerAs` herdada de `phase-01-configuracao-base`)
2. Criar `src/config/queue.config.ts` com `registerAs('queue', ...)`: `host` (`REDIS_HOST`, default `redis`) e `port` (`REDIS_PORT`, default `6379`) (per `phase-03-videos/TD-01`)
3. Criar `src/config/videos.config.ts` com `registerAs('videos', ...)` e defaults: `maxSizeBytes` (`VIDEO_MAX_SIZE_BYTES`=10737418880), `partSizeBytes` (`VIDEO_PART_SIZE_BYTES`=67108864), `uploadUrlTtlSeconds` (`UPLOAD_URL_TTL_SECONDS`=21600), `streamUrlTtlSeconds` (`STREAM_URL_TTL_SECONDS`=3600), `processingAttempts` (`VIDEO_PROCESSING_ATTEMPTS`=3), `processingBackoffMs` (`VIDEO_PROCESSING_BACKOFF_MS`=5000), `stuckAfterMinutes` (`VIDEO_STUCK_AFTER_MINUTES`=30), `maxReprocess` (`VIDEO_MAX_REPROCESS`=3), `draftAbandonAfterHours` (`VIDEO_DRAFT_ABANDON_AFTER_HOURS`=24), `maintenanceIntervalMs` (`MAINTENANCE_INTERVAL_MS`=300000), `thumbnailMaxSecond` (`THUMBNAIL_MAX_SECOND`=5) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-08`, `phase-03-videos/TD-11`)
4. Estender `src/config/env.validation.ts` com regras Joi: obrigatórias `STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT` (URIs), `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`; numéricas positivas para os demais, com os defaults do item 3 (per `phase-01-configuracao-base` Joi convention)
5. Registrar os três namespaces em `ConfigModule.forRoot({ load })` de `AppModule` (per `phase-01-configuracao-base` convention)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `storageConfig` | Unit: mapeamento de env, split de `corsOrigins` | `src/config/storage.config.spec.ts` |
| `videosConfig` | Unit: defaults e conversão numérica | `src/config/videos.config.spec.ts` |
| `envValidationSchema` | Integration: falha nomeando variável obrigatória ausente, aceita defaults | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 — chaves de ambiente e hosts definidos

**Acceptance criteria:**

- A validação de ambiente sem `STORAGE_BUCKET` falha com mensagem que cita `STORAGE_BUCKET`
- A validação com apenas as chaves obrigatórias aplica `VIDEO_MAX_SIZE_BYTES=10737418880` e `VIDEO_PART_SIZE_BYTES=67108864`
- `VIDEO_PART_SIZE_BYTES` menor que 5242880 (5 MiB, mínimo do S3) é rejeitado pela validação
- `STORAGE_CORS_ORIGINS="http://a.test,http://b.test"` resulta em duas origens no namespace `storage`

---

### SI-03.3 — Exceções de domínio, constantes e identificador público

**Description:** Criar o vocabulário de erros do módulo de vídeos, as constantes de domínio (status, MIME permitidos, limites) e o gerador do identificador público curto da URL única.

**Technical actions:**

1. Criar `src/videos/videos.constants.ts` com `VIDEO_STATUS = { DRAFT: 'draft', PROCESSING: 'processing', READY: 'ready', ERROR: 'error' } as const`, `ALLOWED_VIDEO_CONTENT_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'] as const`, `VIDEO_FAILURE_REASON = { INVALID_MEDIA, PROCESSING_FAILED, PROCESSING_TIMEOUT } as const` e `VIDEO_TITLE_MAX_LENGTH = 100` (per `phase-03-videos/TD-08`)
2. Acrescentar a `src/common/exceptions/domain.exception.ts` as subclasses de `DomainException` do Error Catalog: `VideoNotFoundException` (404), `VideoNotReadyException` (409), `InvalidVideoStateException` (409), `UnsupportedVideoTypeException` (422), `VideoTooLargeException` (422), `UploadSizeMismatchException` (422), `UploadIncompleteException` (422), `StorageUnavailableException` (503), com o `errorCode` exatamente como no Error Catalog (per `phase-02-auth/TD-07`)
3. Criar `src/videos/public-id.util.ts` com `generatePublicId(): string` = `randomBytes(9).toString('base64url').slice(0, 11)` (11 caracteres URL-safe) (per `phase-03-videos/TD-07`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: 11 caracteres, apenas `[A-Za-z0-9_-]`, 1000 chamadas sem repetição | `src/videos/public-id.util.spec.ts` |
| Exceções de vídeo | Unit: cada classe expõe `errorCode` e `httpStatus` do Error Catalog | `src/common/exceptions/video-exceptions.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Cada identificador gerado tem exatamente 11 caracteres do alfabeto `A-Z a-z 0-9 _ -`
- `VideoNotFoundException` expõe `errorCode: 'VIDEO_NOT_FOUND'` e `httpStatus: 404`
- `StorageUnavailableException` expõe `errorCode: 'STORAGE_UNAVAILABLE'` e `httpStatus: 503`
- `ALLOWED_VIDEO_CONTENT_TYPES` contém exatamente os quatro tipos do Error Catalog

---

### SI-03.4 — StorageService S3 com upload multipart e URLs pré-assinadas

**Description:** Encapsular o acesso ao storage S3-compatível (multipart, HEAD, GET pré-assinado, PUT, remoção) com cliente interno e cliente público, e provisionar bucket e CORS na subida.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` com providers dos dois `S3Client` (interno em `storage.endpoint`, público em `storage.publicEndpoint`), ambos com `forcePathStyle: true`, `region`, credenciais e `requestChecksumCalculation: 'WHEN_REQUIRED'` + `responseChecksumValidation: 'WHEN_REQUIRED'` (sem isso o SDK embute `x-amz-checksum-crc32` nas URLs de parte e o storage responde `BadDigest`; per `phase-03-videos/TD-09` Revisions, `phase-03-videos/TD-10`)
2. Criar `src/storage/storage.service.ts` com `createMultipartUpload`, `presignUploadParts(key, uploadId, partCount, ttl)` (cliente público), `completeMultipartUpload`, `abortMultipartUpload`, `headObject`, `presignGetUrl(key, { ttl, downloadFilename?, internal? })` (usa `ResponseContentDisposition`; `internal: true` assina com o endpoint interno para o worker), `putObject` e `deleteByPrefix` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-05`, `phase-03-videos/TD-06`)
3. Mapear erros do SDK: `InvalidPart`/`InvalidPartOrder`/`EntityTooSmall` → `UploadIncompleteException`; falha de conexão/timeout → `StorageUnavailableException`; `NoSuchUpload`/`NotFound` repassados como resultado tipado para o chamador decidir (per `phase-03-videos/TD-03`)
4. Criar `src/storage/storage.constants.ts` com tokens dos clientes e construtores de chave `originalKey(videoId, ext)` = `videos/{videoId}/original.{ext}` e `thumbnailKey(videoId)` = `videos/{videoId}/thumbnail.jpg` (per `phase-03-videos/TD-10`)
5. Criar `src/storage/storage-provisioner.service.ts` (`OnApplicationBootstrap`) que cria o bucket se ausente e aplica CORS (origens de `storage.corsOrigins`; métodos `GET`, `PUT`, `HEAD`; headers permitidos `*`; `ExposeHeaders`: `ETag`, `Content-Range`, `Accept-Ranges`, `Content-Length`), de forma idempotente (per `phase-03-videos/TD-02`, `phase-03-videos/TD-09`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration (SeaweedFS real): multipart 2 partes, `headObject`, `Range` → 206, disposition de download | `src/storage/storage.service.integration-spec.ts` |
| `StorageService` | Unit: mapeamento de erros do SDK (mock do client) | `src/storage/storage.service.spec.ts` |
| `StorageProvisioner` | Integration: bucket criado, CORS expõe `ETag`, segunda execução não falha | `src/storage/storage-provisioner.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação do módulo com config | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1, SI-03.2, SI-03.3 — storage no ar, configuração e exceções existentes

**Acceptance criteria:**

- Um upload multipart de 2 partes (≥ 5 MiB cada) por URLs pré-assinadas retorna `ETag` em cada parte e `completeMultipartUpload` produz um objeto cujo `headObject` informa `ContentLength` igual à soma das partes
- Um GET na URL pré-assinada com `Range: bytes=100-199` retorna `206` com `Content-Range` iniciando em `bytes 100-199/`
- Uma URL pré-assinada de download com nome de arquivo responde com `Content-Disposition: attachment; filename="<nome>"`
- A URL assinada para o endpoint público é rejeitada com `403` quando acessada por outro host
- Executar o provisionamento duas vezes não gera erro e o CORS do bucket expõe `ETag`
- Uma lista de partes inválida em `completeMultipartUpload` lança `UploadIncompleteException`

---

### SI-03.5 — Entidade Video e migration

**Description:** Persistir o vídeo com status, metadados de mídia e chaves de storage, com `public_id` único e índices de varredura, via migration gerada pelo TypeORM CLI.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` (`@Entity('videos')`) com todos os campos, tipos e constraints de `### Data Model → Video`; `status` como enum `video_status_enum` baseado em `VIDEO_STATUS`; `size_bytes` com `transformer` bigint↔number; `@ManyToOne(() => Channel)` + `@JoinColumn({ name: 'channel_id' })`; `@Index(['status', 'updated_at'])` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-08`)
2. Gerar a migration com o TypeORM CLI (`typeorm migration:generate -d src/database/data-source.ts src/database/migrations/CreateVideos`) a partir da entidade e executá-la; nunca editar migrations já executadas (per `.claude/rules/typeorm-migrations.md`)
3. Atualizar `src/test/create-test-data-source.ts` (`cleanAllTables` remove `videos` antes de `channels`) e `src/database/migrations.integration-spec.ts` (inclui `Video`, a nova classe de migration, a tabela `videos` e `DROP TYPE IF EXISTS "public"."video_status_enum" CASCADE`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: `status` default `draft`, `public_id` único, FK de `channel_id`, `size_bytes` como number, enum rejeita valor inválido | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: `runMigrations` cria `videos` e `undoLastMigration` remove tabela e enum, banco restaurado em `afterAll` | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.3 — constantes de status

**Acceptance criteria:**

- Após `runMigrations`, a tabela `videos` existe com índice único em `public_id` e índice em `(status, updated_at)`
- Inserir dois vídeos com o mesmo `public_id` viola a constraint de unicidade
- Um vídeo inserido sem `status` é persistido com `status = 'draft'` e `reprocess_count = 0`
- Inserir `status = 'published'` é rejeitado pelo banco (enum)
- Inserir um vídeo com `channel_id` inexistente viola a FK
- `undoLastMigration` remove a tabela `videos` e o tipo `video_status_enum`

---

### SI-03.6 — Módulo de fila BullMQ e produtor de processamento

**Description:** Configurar a conexão BullMQ/Redis e as filas, e expor o produtor idempotente que enfileira o processamento de um vídeo.

**Technical actions:**

1. Criar `src/queue/queue.constants.ts` com `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `VIDEO_MAINTENANCE_QUEUE = 'video-maintenance'` e os nomes de job `process-video`, `sweep-stuck-videos`, `cleanup-abandoned-drafts` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-11`)
2. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync` (conexão `host`/`port` de `queue.config`, service name `redis`) e `BullModule.registerQueue` das duas filas, exportando `BullModule` (per `phase-03-videos/TD-01`)
3. Criar `src/videos/video-processing.producer.ts` com `enqueue(videoId)` → `queue.add('process-video', { videoId }, { jobId: videoId, attempts, backoff: { type: 'exponential', delay }, removeOnComplete: { age: 3600 }, removeOnFail: { age: 604800 } })` com valores de `videos.config`, e `requeue(videoId)` que remove um job terminal (`completed`/`failed`) de mesmo id antes de enfileirar de novo; falha de conexão vira `StorageUnavailableException` (per `phase-03-videos/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` | Integration (Redis real): `enqueue` duas vezes com o mesmo id gera 1 job; opções de retry/backoff; `requeue` re-enfileira job `failed` | `src/videos/video-processing.producer.integration-spec.ts` |
| `QueueModule` | Unit: compilação do módulo com config | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.1, SI-03.2, SI-03.3 — Redis, configuração e exceções

**Acceptance criteria:**

- Enfileirar o mesmo `videoId` duas vezes deixa exatamente um job na fila `video-processing` com `jobId` igual ao `videoId`
- O job criado tem `attempts = 3` e backoff exponencial de 5000 ms com a configuração padrão
- `requeue` sobre um job em `failed` resulta em um novo job aguardando processamento com o mesmo `jobId`
- Com o Redis indisponível, `enqueue` lança `StorageUnavailableException`

---

### SI-03.7 — VideosService: rascunho, conclusão de upload e resolução de URLs

**Description:** Implementar as regras de negócio do módulo: pré-cadastro do vídeo como `draft` com upload multipart aberto, conclusão verificada do upload com enfileiramento, consulta do dono e URLs de entrega, e registrar o `VideosModule`.

**Technical actions:**

1. Adicionar `ChannelsService.findByUserId(userId): Promise<Channel | null>` em `src/channels/channels.service.ts` (consulta de canal pertence ao módulo de canais, per `CLAUDE.md` Single Responsibility)
2. Criar `src/videos/videos.service.ts` → `createDraft(userId, input)`: valida `contentType` (`UnsupportedVideoTypeException`) e `sizeBytes` ≤ `videos.maxSizeBytes` (`VideoTooLargeException`); gera `id` com `randomUUID()`, `public_id` com `generatePublicId()` (repete até 5 vezes em violação de unicidade `23505`) e a chave `originalKey(id, ext)`; abre o multipart, calcula `partCount = ceil(sizeBytes / partSizeBytes)`, assina as URLs das partes, grava `status = draft` com `upload_id` e retorna vídeo + instruções de upload; se a gravação falhar, aborta o multipart (compensação) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-07`, `phase-03-videos/TD-08`)
3. No mesmo serviço, `completeUpload(userId, publicId, parts)`: carrega o vídeo do dono (`VideoNotFoundException` para ausente ou de outro canal), exige `draft` (`InvalidVideoStateException`), conclui o multipart (se `NoSuchUpload`, confirma por `headObject` que o objeto já existe), compara o tamanho do objeto com `size_bytes` (`UploadSizeMismatchException`) e com o máximo (`VideoTooLargeException`, removendo o objeto), faz `UPDATE ... SET status='processing', upload_id=NULL, processing_started_at=now() WHERE id=? AND status='draft'` atômico e só então chama `VideoProcessingProducer.enqueue`; falha ao enfileirar é registrada em log e não desfaz a transição (a varredura re-enfileira, per `phase-03-videos/TD-03`)
4. No mesmo serviço, `findOwned(userId, publicId)` (para `GET /videos/:publicId`) e `resolveStreamUrl`, `resolveDownloadUrl`, `resolveThumbnailUrl(publicId)` — exigem `status = ready` (`VideoNotReadyException`), usam `storage.presignGetUrl` com `videos.streamUrlTtlSeconds` e, no download, `downloadFilename = original_filename`; thumbnail ausente → `VideoNotFoundException` (per `phase-03-videos/TD-06`)
5. Criar `src/videos/videos.module.ts` (imports `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule`, `QueueModule`; providers `VideosService`, `VideoProcessingProducer`) e registrá-lo em `AppModule` (per `phase-03-videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ChannelsService.findByUserId` | Integration: canal do usuário e `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` |
| `VideosService` | Unit: validação de tipo/tamanho, retry de `public_id`, compensação do multipart, ramos de estado de `completeUpload` (mock de repo/storage/producer) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration (Postgres + SeaweedFS + Redis reais): rascunho com partes assinadas, conclusão → `processing` + job, tamanho divergente, concorrência de duas conclusões | `src/videos/videos.service.integration-spec.ts` |
| `VideosModule` | Unit: compilação do módulo | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.4, SI-03.5, SI-03.6 — storage, entidade e produtor

**Acceptance criteria:**

- Criar rascunho com `sizeBytes` de 150 MiB e `partSizeBytes` de 64 MiB retorna 3 partes assinadas, `status = draft` e um `public_id` de 11 caracteres
- Criar rascunho com `contentType = 'video/avi'` falha com `UNSUPPORTED_VIDEO_TYPE`
- Criar rascunho com `sizeBytes = 10737418881` falha com `VIDEO_TOO_LARGE`
- Concluir um upload válido muda o vídeo para `processing`, limpa `upload_id` e deixa um job `process-video` com `jobId` igual ao `id`
- Concluir o mesmo vídeo duas vezes concorrentemente enfileira um único job e a segunda chamada falha com `INVALID_VIDEO_STATE`
- Concluir um upload cujo objeto tem tamanho diferente do declarado falha com `UPLOAD_SIZE_MISMATCH` e o vídeo continua `draft`
- Resolver URL de stream de vídeo `processing` falha com `VIDEO_NOT_READY`; de vídeo `ready` retorna URL pré-assinada

---

### SI-03.8 — Endpoint POST /videos

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (JWT); cria o vídeo no canal do usuário

**Description:** Expor o pré-cadastro do vídeo como rascunho e a abertura do upload multipart direto ao storage.

**Technical actions:**

1. Criar `src/videos/dto/create-video.dto.ts` com `title` (`@IsString`, `@Transform` trim, `@Length(1, 100)`), `filename` (`@Length(1, 255)`), `contentType` (`@IsString`, validado no serviço) e `sizeBytes` (`@IsInt`, `@Min(1)`) exatamente como `### API Contracts → POST /videos` (per `phase-02-auth/TD-06`)
2. Criar `src/videos/videos.controller.ts` (`@Controller('videos')`, `@ApiTags('videos')`) com `@Post()`, `@HttpCode(201)`, `@CurrentUser()` e chamada a `VideosService.createDraft`; mapear a resposta para `{ publicId, title, status, upload: { uploadId, partSizeBytes, expiresAt, parts[] } }` (per `phase-03-videos/TD-02`)
3. Documentar com `@ApiOperation`, `@ApiBearerAuth`, `@ApiResponse` (201, 400, 401, 422, 503) usando `ApiErrorEnvelope` de `src/common/openapi/api-error-envelope.dto.ts` (per `openapi-docs-nestjs/TD-01`)
4. Registrar `VideosController` em `VideosModule`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.7 — `VideosService.createDraft`

**Acceptance criteria:**

- `POST /videos` autenticado com título, nome de arquivo, `video/mp4` e `sizeBytes` de 150 MiB retorna `201` com `status: "draft"`, `publicId` de 11 caracteres e 3 itens em `upload.parts`, cada um com `url` pré-assinada
- `PUT` de um corpo na `url` da parte 1 retorna `200` com header `ETag`
- `POST /videos` sem token retorna `401`
- `POST /videos` com `title` vazio retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` com `contentType: "video/avi"` retorna `422` com `error: "UNSUPPORTED_VIDEO_TYPE"`
- `POST /videos` com `sizeBytes: 10737418881` retorna `422` com `error: "VIDEO_TOO_LARGE"`

---

### SI-03.9 — Endpoint POST /videos/:publicId/upload-completions

**Route:** POST /videos/:publicId/upload-completions
**Test Specs:** see `nestjs-project/specs/videos-upload-completions.plan.md`
**Authorization:** Owner (dono do vídeo)

**Description:** Expor a conclusão do upload multipart, que valida o objeto no storage, move o vídeo para `processing` e dispara o processamento.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` com `parts` (`@IsArray`, `@ArrayMinSize(1)`, `@ArrayMaxSize(10000)`, `@ValidateNested`) e `UploadPartDto` (`partNumber` `@IsInt @Min(1)`, `etag` `@IsString @IsNotEmpty`); rejeitar números de parte duplicados com `VALIDATION_ERROR` (per `phase-02-auth/TD-06`)
2. Acrescentar a `VideosController` o handler `@Post(':publicId/upload-completions')` com `@HttpCode(202)` chamando `VideosService.completeUpload` e retornando `{ publicId, status }`
3. Documentar com `@ApiOperation`, `@ApiBearerAuth`, `@ApiParam('publicId')` e `@ApiResponse` (202, 400, 401, 404, 409, 422, 503) com `ApiErrorEnvelope`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.8 — controller e DTO de criação

**Acceptance criteria:**

- Depois de enviar as partes pelas URLs pré-assinadas, `POST /videos/:publicId/upload-completions` do dono com os `ETag` recebidos retorna `202` com `status: "processing"`
- A mesma chamada repetida retorna `409` com `error: "INVALID_VIDEO_STATE"`
- A chamada por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- A chamada sem token retorna `401`
- `parts: []` retorna `400` com `error: "VALIDATION_ERROR"`
- Com uma parte faltando ou `etag` errado retorna `422` com `error: "UPLOAD_INCOMPLETE"` e o vídeo continua `draft`
- Quando o tamanho enviado difere do declarado retorna `422` com `error: "UPLOAD_SIZE_MISMATCH"`

---

### SI-03.10 — Endpoint GET /videos/:publicId

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner (dono do vídeo)

**Description:** Permitir que o dono consulte status, motivo de falha e metadados extraídos do vídeo, para acompanhar o processamento.

**Technical actions:**

1. Criar `src/videos/dto/video-response.dto.ts` com os campos de `### API Contracts → GET /videos/:publicId` (`publicId`, `title`, `status`, `failureReason`, `originalFilename`, `contentType`, `sizeBytes`, `durationSeconds`, `width`, `height`, `videoCodec`, `audioCodec`, `bitrateBps`, `formatName`, `hasThumbnail`, `createdAt`, `updatedAt`), convertendo `numeric`/`bigint` para `number`
2. Acrescentar a `VideosController` o handler `@Get(':publicId')` chamando `VideosService.findOwned` e mapeando para `VideoResponseDto`
3. Documentar com `@ApiOperation`, `@ApiBearerAuth`, `@ApiParam('publicId')`, `@ApiResponse` (200, 401, 404) com `ApiErrorEnvelope`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.8 — controller

**Acceptance criteria:**

- `GET /videos/:publicId` do dono de um vídeo recém-criado retorna `200` com `status: "draft"` e `durationSeconds: null`
- Depois do processamento concluído, retorna `status: "ready"` com `durationSeconds`, `width`, `height`, `videoCodec` preenchidos e `hasThumbnail: true`
- Para um vídeo em `error`, retorna `failureReason` não nulo (ex.: `"INVALID_MEDIA"`)
- Outro usuário autenticado recebe `404` com `error: "VIDEO_NOT_FOUND"`
- Sem token retorna `401`

---

### SI-03.11 — Endpoint GET /videos/:publicId/stream

**Route:** GET /videos/:publicId/stream
**Test Specs:** see `nestjs-project/specs/videos-stream.plan.md`
**Authorization:** Anonymous (Phase 03; permissionamento na Fase 04)

**Description:** Entregar o vídeo por streaming redirecionando para uma URL pré-assinada do storage, que atende `Range` com `206`, sem a API trafegar os bytes.

**Technical actions:**

1. Acrescentar a `VideosController` o handler `@Public() @Get(':publicId/stream')` com `@Redirect()`/`res.redirect(302, url)` usando `VideosService.resolveStreamUrl` e o header `Cache-Control: no-store` (per `phase-03-videos/TD-06`)
2. Documentar com `@ApiOperation`, `@ApiParam('publicId')`, `@ApiResponse` (302, 404, 409) com `ApiErrorEnvelope`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.8 — controller; SI-03.7 — `resolveStreamUrl`

**Acceptance criteria:**

- `GET /videos/:publicId/stream` sem token, para vídeo `ready`, retorna `302` com `Location` apontando para o endpoint público do storage e `Cache-Control: no-store`
- Seguindo o `Location` com `Range: bytes=0-99`, o storage retorna `206` com `Content-Range` e 100 bytes
- Para vídeo `processing` retorna `409` com `error: "VIDEO_NOT_READY"`
- Para `publicId` inexistente retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.12 — Endpoint GET /videos/:publicId/download

**Route:** GET /videos/:publicId/download
**Test Specs:** see `nestjs-project/specs/videos-download.plan.md`
**Authorization:** Anonymous (Phase 03; permissionamento na Fase 04)

**Description:** Permitir o download do arquivo original redirecionando para uma URL pré-assinada com `Content-Disposition: attachment` e o nome original.

**Technical actions:**

1. Acrescentar a `VideosController` o handler `@Public() @Get(':publicId/download')` com redirect 302 usando `VideosService.resolveDownloadUrl` e `Cache-Control: no-store` (per `phase-03-videos/TD-06`)
2. Documentar com `@ApiOperation`, `@ApiParam('publicId')`, `@ApiResponse` (302, 404, 409) com `ApiErrorEnvelope`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.8 — controller; SI-03.7 — `resolveDownloadUrl`

**Acceptance criteria:**

- `GET /videos/:publicId/download` sem token, para vídeo `ready`, retorna `302`; seguir o `Location` responde `200` com `Content-Disposition: attachment; filename="<nome original>"` e o conteúdo completo do arquivo enviado
- Para vídeo `draft`, `processing` ou `error` retorna `409` com `error: "VIDEO_NOT_READY"`
- Para `publicId` inexistente retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.13 — Endpoint GET /videos/:publicId/thumbnail

**Route:** GET /videos/:publicId/thumbnail
**Test Specs:** see `nestjs-project/specs/videos-thumbnail.plan.md`
**Authorization:** Anonymous (Phase 03; permissionamento na Fase 04)

**Description:** Expor a thumbnail gerada sem tornar o bucket público, redirecionando para uma URL pré-assinada da imagem.

**Technical actions:**

1. Acrescentar a `VideosController` o handler `@Public() @Get(':publicId/thumbnail')` com redirect 302 usando `VideosService.resolveThumbnailUrl` e `Cache-Control: no-store` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-10`)
2. Documentar com `@ApiOperation`, `@ApiParam('publicId')`, `@ApiResponse` (302, 404, 409) com `ApiErrorEnvelope`

**Tests:** _(empty — controller E2E authored in /plan-test-specs spec)_

**Dependencies:** SI-03.8 — controller; SI-03.7 — `resolveThumbnailUrl`

**Acceptance criteria:**

- `GET /videos/:publicId/thumbnail` sem token, para vídeo `ready` com thumbnail, retorna `302`; seguir o `Location` responde `200` com `Content-Type: image/jpeg`
- Para vídeo que não está `ready` retorna `409` com `error: "VIDEO_NOT_READY"`
- Para `publicId` inexistente retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.14 — Runtime do worker: entrypoint e módulo

**Description:** Criar o segundo ponto de entrada do projeto Nest (contexto de aplicação sem HTTP) que roda no container `video-worker`, compartilhando configuração e conexão de banco com a API sem duplicação.

**Technical actions:**

1. Extrair as opções de `ConfigModule.forRoot` para `src/config/config-module.options.ts` e a conexão para `src/database/database.module.ts` (`TypeOrmModule.forRootAsync` com `databaseConfig`, `autoLoadEntities: true`, `synchronize: false`), e usar ambos em `AppModule`, mantendo a convenção de `databaseConfig` único (per `phase-01-configuracao-base` convention)
2. Criar `src/worker/worker.module.ts` importando `ConfigModule`, `DatabaseModule`, `StorageModule` e `QueueModule` (os providers de processamento entram nas SIs seguintes) (per `phase-03-videos/TD-04`)
3. Criar `src/worker/main.ts`: `NestFactory.createApplicationContext(WorkerModule)` + `app.enableShutdownHooks()` + log de inicialização, sem listener HTTP (per `phase-03-videos/TD-04`)
4. Adicionar a `package.json` os scripts `start:worker` (`node dist/worker/main`) e `start:worker:dev` (`nest start --entryFile worker/main --watch`) e conferir que `npm run build` emite `dist/worker/main.js`, caminho usado pelo `CMD` do `Dockerfile.worker`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Integration (Postgres + Redis reais): o contexto de aplicação sobe e fecha sem erro | `src/worker/worker.module.integration-spec.ts` |
| `AppModule` (regressão) | E2E: a API continua subindo e respondendo após a extração de config/banco | `test/app.e2e-spec.ts` |

**Dependencies:** SI-03.4, SI-03.6 — storage e fila

**Acceptance criteria:**

- `docker compose up -d --build video-worker` deixa o container `running` e `docker compose logs video-worker` mostra a mensagem de inicialização do worker
- `docker compose stop video-worker` encerra o container com código de saída `0` em até 10 segundos
- `GET /` da API continua retornando `200` após a refatoração de config e banco
- O worker sem `REDIS_HOST` alcançável permanece tentando reconectar e registra o erro, sem encerrar o processo

---

### SI-03.15 — Serviços de mídia: ffprobe e thumbnail via FFmpeg

**Description:** Extrair duração e metadados e gerar a thumbnail executando `ffprobe`/`ffmpeg` diretamente sobre a URL pré-assinada do storage, sem baixar o arquivo.

**Technical actions:**

1. Criar `src/worker/process-runner.ts` com `runProcess(command, args, { timeoutMs, maxStdoutBytes })` baseado em `child_process.spawn` (sem shell, argumentos em array), que coleta stdout/stderr truncados, mata o processo no timeout e retorna `{ code, stdout, stderr }` (per `phase-03-videos/TD-05`; `fluent-ffmpeg` não é usado)
2. Criar `src/worker/media-probe.service.ts` → `probe(url)`: `ffprobe -v error -print_format json -show_format -show_streams <url>`; retorna `{ durationSeconds, width, height, videoCodec, audioCodec, bitrateBps, formatName }` e lança `InvalidMediaError` (permanente) quando o código de saída é diferente de 0 ou não há stream de vídeo; timeout e falha ao iniciar o processo lançam `MediaProcessingError` (transitório) (per `phase-03-videos/TD-05`, `phase-03-videos/TD-08`)
3. Criar `src/worker/thumbnail.service.ts` → `generate(url, durationSeconds)`: instante `min(durationSeconds * 0.1, thumbnailMaxSecond)`, `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale=640:-2 -q:v 3 -f image2 pipe:1` e retorna o `Buffer` JPEG (per `phase-03-videos/TD-05`)
4. Criar `src/test/media-fixtures.ts` com helper que gera, via `ffmpeg -f lavfi -i testsrc=...`, um MP4 válido de poucos segundos num diretório temporário (sem arquivos binários no repositório)
5. Registrar `MediaProbeService` e `ThumbnailService` em `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `runProcess` | Unit: timeout mata o processo, truncamento de saída, código de saída propagado | `src/worker/process-runner.spec.ts` |
| `MediaProbeService` | Integration (ffprobe real): metadados de MP4 gerado, arquivo de texto → `InvalidMediaError`, arquivo sem vídeo → `InvalidMediaError` | `src/worker/media-probe.service.integration-spec.ts` |
| `ThumbnailService` | Integration (ffmpeg real): retorna JPEG (magic bytes `FFD8FF`), instante limitado por `thumbnailMaxSecond` | `src/worker/thumbnail.service.integration-spec.ts` |

**Dependencies:** SI-03.14, SI-03.2 — módulo do worker e configuração

**Acceptance criteria:**

- `probe` de um MP4 gerado de 3 segundos e 320x240 retorna `durationSeconds` próximo de 3, `width: 320`, `height: 240` e `videoCodec: "h264"`
- `probe` de um arquivo de texto lança `InvalidMediaError`
- `probe` de um arquivo apenas de áudio lança `InvalidMediaError`
- `generate` retorna um buffer que começa com os bytes `FF D8 FF` (JPEG) e não vazio
- `runProcess` com timeout de 100 ms sobre um processo de 5 segundos encerra o processo e rejeita por timeout

---

### SI-03.16 — Processamento do vídeo: serviço e consumidor da fila

**Description:** Consumir os jobs `process-video`, extrair metadados, gerar e gravar a thumbnail e levar o vídeo a `ready` ou `error`, com retentativas para falhas transitórias.

**Technical actions:**

1. Criar `src/worker/video-processing.service.ts` → `process(videoId, { isLastAttempt })`: carrega o vídeo e retorna sem efeito se `status !== processing`; assina a URL de leitura com o endpoint interno (`storage.presignGetUrl(key, { internal: true })`); chama `MediaProbeService.probe` e `ThumbnailService.generate`; grava `thumbnail.jpg` (`thumbnailKey`) e atualiza metadados + `status = ready`, `processed_at`, `thumbnail_key` com `UPDATE ... WHERE id=? AND status='processing'` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-10`)
2. No mesmo serviço, tratar erros: `InvalidMediaError` → `status = error`, `failure_reason = INVALID_MEDIA`, `processed_at` e relançar como `UnrecoverableError` do BullMQ (sem retry); erro transitório → relançar para o backoff exponencial, e na última tentativa gravar `status = error`, `failure_reason = PROCESSING_FAILED` (per `phase-03-videos/TD-08`)
3. Criar `src/worker/video-processing.processor.ts` (`@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost`, `process(job)` chama o serviço com `isLastAttempt = job.attemptsMade + 1 >= job.opts.attempts`) (per `phase-03-videos/TD-01`)
4. Registrar `TypeOrmModule.forFeature([Video])`, o serviço e o processor em `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit: ramos (status ≠ processing ignora, mídia inválida, erro transitório, última tentativa) com mocks | `src/worker/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration (Postgres + SeaweedFS + ffmpeg reais): MP4 válido → `ready` com metadados e thumbnail no storage; texto → `error`/`INVALID_MEDIA` | `src/worker/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Unit: calcula `isLastAttempt` a partir de `attemptsMade` e `opts.attempts` | `src/worker/video-processing.processor.spec.ts` |

**Dependencies:** SI-03.15, SI-03.5 — mídia e entidade

**Acceptance criteria:**

- Um vídeo `processing` com objeto MP4 válido no storage passa a `ready` com `duration_seconds`, `width`, `height`, `video_codec`, `format_name` preenchidos e `thumbnail_key` apontando para um objeto JPEG existente
- Um vídeo `processing` cujo objeto não é mídia passa a `error` com `failure_reason = "INVALID_MEDIA"` e o job não é retentado
- Uma falha transitória na primeira tentativa mantém o vídeo em `processing` e o job é reagendado com backoff
- Na última tentativa com falha transitória, o vídeo passa a `error` com `failure_reason = "PROCESSING_FAILED"`
- Processar novamente um vídeo já `ready` não altera seus dados nem regrava a thumbnail

---

### SI-03.17 — Manutenção agendada: varredura de travados e limpeza de rascunhos

**Description:** Garantir a consistência entre banco e fila e a limpeza de uploads abandonados com jobs recorrentes registrados pelo worker.

**Technical actions:**

1. Criar `src/worker/video-maintenance.service.ts` → `sweepStuckVideos()`: seleciona `status = processing` com `updated_at` anterior a `stuckAfterMinutes`; se `reprocess_count >= maxReprocess` marca `error`/`PROCESSING_TIMEOUT`, senão incrementa `reprocess_count` e chama `VideoProcessingProducer.requeue` (per `phase-03-videos/TD-03`)
2. No mesmo serviço, `cleanupAbandonedDrafts()`: seleciona `status = draft` com `created_at` anterior a `draftAbandonAfterHours`; aborta o multipart (ignora `NoSuchUpload`), apaga os objetos de `videos/{id}/` e remove a linha (per `phase-03-videos/TD-08`)
3. Criar `src/worker/video-maintenance.processor.ts` (`@Processor(VIDEO_MAINTENANCE_QUEUE)`, despacha por `job.name` para `sweep-stuck-videos` e `cleanup-abandoned-drafts`; nome desconhecido lança erro)
4. Criar `src/worker/maintenance-scheduler.service.ts` (`OnApplicationBootstrap`) que chama `queue.upsertJobScheduler('video-sweep', { every: maintenanceIntervalMs }, { name: 'sweep-stuck-videos' })` e `upsertJobScheduler('video-draft-cleanup', ..., { name: 'cleanup-abandoned-drafts' })` (per `phase-03-videos/TD-11`)
5. Registrar serviço, processor e scheduler em `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoMaintenanceService` | Integration (Postgres + Redis + SeaweedFS reais): re-enfileira vídeo travado, marca timeout após o limite, remove rascunho abandonado com seu multipart, preserva rascunho recente | `src/worker/video-maintenance.service.integration-spec.ts` |
| `MaintenanceSchedulerService` | Integration (Redis real): dois schedulers registrados e segunda execução não duplica | `src/worker/maintenance-scheduler.service.integration-spec.ts` |
| `VideoMaintenanceProcessor` | Unit: despacho por `job.name` e erro para nome desconhecido | `src/worker/video-maintenance.processor.spec.ts` |

**Dependencies:** SI-03.16, SI-03.6 — worker de processamento e produtor

**Acceptance criteria:**

- Um vídeo `processing` parado há mais que `VIDEO_STUCK_AFTER_MINUTES` é re-enfileirado e tem `reprocess_count` incrementado para 1
- Um vídeo `processing` parado com `reprocess_count = 3` passa a `error` com `failure_reason = "PROCESSING_TIMEOUT"`
- Um vídeo `processing` recente (dentro do limite) não é tocado pela varredura
- Um rascunho com mais de `VIDEO_DRAFT_ABANDON_AFTER_HOURS` horas é removido do banco e seu upload multipart não aparece mais em `ListMultipartUploads`
- Um rascunho recente permanece no banco
- Registrar os schedulers duas vezes mantém exatamente dois schedulers na fila `video-maintenance`

---

### SI-03.18 — Teste ponta a ponta do pipeline de vídeo

**Description:** Provar o fluxo completo com infraestrutura real: upload multipart direto ao storage, conclusão, processamento pelo worker, status `ready`, streaming com `Range` e download.

**Technical actions:**

1. Criar `test/videos-pipeline.e2e-spec.ts` que sobe `AppModule` (HTTP via supertest) e o `WorkerModule` como contexto de aplicação no mesmo processo, usando Postgres, Redis e SeaweedFS reais do Compose, com `VIDEO_PART_SIZE_BYTES=5242880` para forçar upload em 2 partes (per `phase-03-videos/TD-04`)
2. No fluxo feliz: registrar e confirmar usuário, autenticar, `POST /videos`, enviar as partes com `fetch` direto às URLs pré-assinadas, `POST /videos/:publicId/upload-completions`, aguardar `GET /videos/:publicId` chegar a `ready` (polling com timeout), e validar stream (302 → `Range` 206), download (200 + `Content-Disposition`) e thumbnail (200 `image/jpeg`) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`)
3. No fluxo de erro: enviar um arquivo que não é vídeo, concluir e aguardar `status = error` com `failureReason = "INVALID_MEDIA"`
4. Garantir limpeza de dados entre testes (`cleanAllTables`, objetos do bucket e fila) e bloco `afterAll` que fecha app, worker e conexões

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline de vídeo | E2E (supertest + Postgres, Redis, SeaweedFS e ffmpeg reais): fluxo feliz e fluxo de mídia inválida | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.13, SI-03.17 — endpoints e worker completos

**Acceptance criteria:**

- Um MP4 de ~6 MiB enviado em 2 partes pelas URLs pré-assinadas, sem passar pela API, chega a `status: "ready"` em até 60 segundos após a conclusão, com `durationSeconds` maior que 0 e `hasThumbnail: true`
- `GET /videos/:publicId/stream` sem token retorna `302` e o `Location` atende `Range: bytes=0-99` com `206` e 100 bytes
- `GET /videos/:publicId/download` sem token retorna `302` e o `Location` entrega o arquivo com os mesmos bytes enviados
- Um arquivo de texto enviado como `video/mp4` termina em `status: "error"` com `failureReason: "INVALID_MEDIA"`
- Durante todo o fluxo nenhum corpo de upload trafega pelas rotas da API (as partes vão ao endpoint do storage)

---

### SI-03.19 — Documentação: CLAUDE.md, OpenAPI e exemplos HTTP

**Description:** Manter a documentação do repositório consistente com o código real da fase: seção de vídeos nos `CLAUDE.md`, contrato OpenAPI regenerado e exemplos de requisição.

**Technical actions:**

1. Atualizar o `CLAUDE.md` raiz: na seção Architecture trocar "Message Queue (TBD)" por BullMQ + Redis (`phase-03-videos/TD-01`) e "Object Storage (S3/MinIO)" por S3-compatível rodando SeaweedFS (`phase-03-videos/TD-09`), e adicionar a seção `## Videos` descrevendo upload multipart direto ao storage (10 GiB), ciclo de status `draft → processing → ready | error`, `public_id`, endpoints de stream/download e o worker
2. Atualizar `nestjs-project/CLAUDE.md`: serviços do Compose (`redis`, `storage`, `video-worker`), comando para rodar/ver logs do worker, `ffmpeg` nos containers, requisito de `requestChecksumCalculation: 'WHEN_REQUIRED'` no cliente S3 e as variáveis de ambiente de vídeo
3. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export` e conferir que os endpoints de `videos` constam (per `openapi-docs-nestjs/TD-02`)
4. Adicionar a `nestjs-project/api.http` as requisições do fluxo de vídeo (criar, enviar parte, concluir, consultar, stream, download, thumbnail)
5. Atualizar `docs/diagrams/software-arch.mermaid` com os nomes reais (Redis/BullMQ, SeaweedFS)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| OpenAPI exportado | Integration: novo caso afirma que a spec exportada contém as seis rotas `/videos` | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.13 — endpoints documentados

**Acceptance criteria:**

- `openapi.json` contém os caminhos `/videos`, `/videos/{publicId}`, `/videos/{publicId}/upload-completions`, `/videos/{publicId}/stream`, `/videos/{publicId}/download` e `/videos/{publicId}/thumbnail`
- O `CLAUDE.md` raiz contém uma seção `Videos` cujas afirmações (nomes de serviços, endpoints, status, limites) coincidem com `compose.yaml` e com o código
- Nenhum `CLAUDE.md` ainda cita MinIO ou "Message Queue (TBD)" como estado atual
- `api.http` contém uma requisição para cada endpoint de vídeo

---

## Technical Specifications

### Data Model

#### Video

Table `videos` (migration generated by the TypeORM CLI; enum type `video_status_enum`). Status model per `phase-03-videos/TD-08`; public id per `phase-03-videos/TD-07`; storage keys per `phase-03-videos/TD-10`.

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated (`uuid_generate_v4()`); immutable internal id, also the BullMQ `jobId` (`phase-03-videos/TD-03`) |
| public_id | varchar(11) | unique, not null; 11 URL-safe chars from `crypto.randomBytes` (`phase-03-videos/TD-07`) |
| channel_id | uuid | not null, FK → `channels.id` (owner channel) |
| title | varchar(100) | not null; client-supplied at upload init (`phase-03-videos/TD-08` Revisions, AMB-2) |
| original_filename | varchar(255) | not null |
| content_type | varchar(100) | not null; one of the MIME allowlist (`phase-03-videos/TD-08` Revisions, AMB-1) |
| size_bytes | bigint | not null; declared size, ≤ 10 GiB (10 × 1024³ = 10737418880); transformed to `number` in the entity |
| status | video_status_enum | not null, default `draft`; values `draft`, `processing`, `ready`, `error` |
| failure_reason | varchar(100) | nullable; set only when `status = error` (e.g. `INVALID_MEDIA`, `PROCESSING_FAILED`, `PROCESSING_TIMEOUT`) |
| storage_key | varchar(255) | not null; `videos/{id}/original.<ext>` (`phase-03-videos/TD-10`) |
| thumbnail_key | varchar(255) | nullable; `videos/{id}/thumbnail.jpg`, set when thumbnail is generated |
| upload_id | varchar(255) | nullable; S3 multipart `UploadId`, cleared after completion |
| duration_seconds | numeric(10,3) | nullable; filled by the worker (ffprobe) |
| width | integer | nullable |
| height | integer | nullable |
| video_codec | varchar(50) | nullable |
| audio_codec | varchar(50) | nullable; null when the file has no audio stream |
| bitrate_bps | bigint | nullable |
| format_name | varchar(100) | nullable; ffprobe `format.format_name` |
| reprocess_count | integer | not null, default 0; incremented by the sweep when it re-enqueues a stuck video (`phase-03-videos/TD-03`, `phase-03-videos/TD-11`) |
| processing_started_at | timestamptz | nullable; set when the video enters `processing` |
| processed_at | timestamptz | nullable; set when the video becomes `ready` or `error` |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now(), updated on every change |

**Relations:** `Video` many-to-one `Channel` (`channel_id`; a channel has many videos).
**Indexes:** unique on `public_id`; index on `channel_id`; composite index on `(status, updated_at)` (sweep and abandoned-draft cleanup queries, `phase-03-videos/TD-11`).
**State transitions:** `draft → processing` (upload completion), `processing → ready` (worker success), `processing → error` (invalid media, retries exhausted, or sweep timeout); no other transition is valid. Phase 03's `draft` is a processing-lifecycle state only; visibility belongs to Phase 04.

### API Contracts

Error envelope inherited from `phase-02-auth/TD-07`: `{ statusCode, error, message }` where `error` is the errorCode (see Error Catalog) and `message` is a string (or string array for `VALIDATION_ERROR`). All endpoints live under the `videos` resource and are documented with `@nestjs/swagger` decorators (`openapi-docs-nestjs/TD-01`). Upload bytes never pass through these endpoints: they go straight to storage via the presigned URLs (`phase-03-videos/TD-02`).

#### POST /videos (SI-03.8)

Pre-registers the video as `draft` and opens the S3 multipart upload (`phase-03-videos/TD-02`, `phase-03-videos/TD-08`).

**Request headers:**
- Authorization: Bearer access token (JWT, `phase-02-auth`)
- Content-Type: application/json

**Request body:**
- title: string, required — 1 to 100 characters, trimmed
- filename: string, required — 1 to 255 characters
- contentType: string, required — one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`
- sizeBytes: integer, required — min 1, max 10737418880 (10 GiB)

**Response 201:**
- publicId: string — 11 URL-safe characters
- title: string
- status: string — always `draft`
- upload.uploadId: string
- upload.partSizeBytes: integer — 67108864 (64 MiB, last part may be smaller)
- upload.expiresAt: string (ISO-8601) — presigned URLs TTL
- upload.parts: array of `{ partNumber: integer (1-based), url: string (presigned PUT, public storage endpoint) }`; count = `ceil(sizeBytes / partSizeBytes)`
- Clients PUT each part body to its `url` (no extra headers required) and keep the `ETag` response header of every part (the bucket CORS exposes `ETag`)

**Error responses:**
- 400 VALIDATION_ERROR: when the body fails validation (missing/blank title, filename too long, sizeBytes not a positive integer)
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 422 UNSUPPORTED_VIDEO_TYPE: when `contentType` is not in the allowlist
- 422 VIDEO_TOO_LARGE: when `sizeBytes` exceeds 10737418880
- 503 STORAGE_UNAVAILABLE: when the storage server cannot open the multipart upload

---

#### POST /videos/:publicId/upload-completions (SI-03.9)

Completes the multipart upload, verifies size in storage and enqueues processing (`phase-03-videos/TD-03`).

**Request headers:**
- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**
- parts: array, required — 1 to 10000 items, each `{ partNumber: integer (min 1), etag: string (the ETag header returned for that part, quotes allowed) }`; every part number from 1 to N exactly once

**Response 202:**
- publicId: string
- status: string — `processing`

**Error responses:**
- 400 VALIDATION_ERROR: when `parts` is empty, malformed or has duplicate part numbers
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another channel
- 409 INVALID_VIDEO_STATE: when the video is not in `draft`
- 422 UPLOAD_INCOMPLETE: when storage rejects the part list (missing part, wrong ETag, undersized non-final part)
- 422 UPLOAD_SIZE_MISMATCH: when the stored object size differs from the declared `sizeBytes`
- 422 VIDEO_TOO_LARGE: when the stored object exceeds 10737418880 bytes (the multipart upload is aborted/object removed)
- 503 STORAGE_UNAVAILABLE: when the storage server is unreachable (a queue failure after the `draft → processing` update does not fail the request; the sweep re-enqueues, `phase-03-videos/TD-03`)

---

#### GET /videos/:publicId (SI-03.10)

Owner view of the video, used to poll the processing status.

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- publicId: string
- title: string
- status: string — `draft | processing | ready | error`
- failureReason: string or null — set only when `status` is `error`
- originalFilename: string
- contentType: string
- sizeBytes: integer
- durationSeconds: number or null
- width: integer or null
- height: integer or null
- videoCodec: string or null
- audioCodec: string or null
- bitrateBps: integer or null
- formatName: string or null
- hasThumbnail: boolean
- createdAt: string (ISO-8601)
- updatedAt: string (ISO-8601)

**Error responses:**
- 401 INVALID_TOKEN: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another channel

---

#### GET /videos/:publicId/stream (SI-03.11)

Anonymous in Phase 03 (`phase-03-videos/TD-06` Revisions; permissioning belongs to Phase 04). Redirects to a short-lived presigned GET URL; the player follows the redirect and sends `Range` requests straight to storage, which answers `206 Partial Content` with `Content-Range` and `Accept-Ranges: bytes`.

**Response 302:**
- Location: presigned storage URL (public endpoint, TTL 3600 s, inline disposition)
- Cache-Control: no-store

**Error responses:**
- 404 VIDEO_NOT_FOUND: when no video has that `publicId`
- 409 VIDEO_NOT_READY: when the status is not `ready`

---

#### GET /videos/:publicId/download (SI-03.12)

Anonymous in Phase 03 (same rule as stream).

**Response 302:**
- Location: presigned storage URL with `response-content-disposition=attachment; filename="<original_filename>"`
- Cache-Control: no-store

**Error responses:**
- 404 VIDEO_NOT_FOUND: when no video has that `publicId`
- 409 VIDEO_NOT_READY: when the status is not `ready`

---

#### GET /videos/:publicId/thumbnail (SI-03.13)

Anonymous in Phase 03; exposes the generated thumbnail without making the bucket public.

**Response 302:**
- Location: presigned storage URL of `videos/{id}/thumbnail.jpg` (TTL 3600 s)
- Cache-Control: no-store

**Error responses:**
- 404 VIDEO_NOT_FOUND: when no video has that `publicId` or the video has no thumbnail
- 409 VIDEO_NOT_READY: when the status is not `ready`

---

#### Validation Rules — videos

- `title`: required string, trimmed, 1 to 100 characters
- `filename`: required string, 1 to 255 characters
- `contentType`: required, enum `video/mp4 | video/quicktime | video/webm | video/x-matroska`
- `sizeBytes`: required integer, ≥ 1 (the 10 GiB upper bound is a domain rule raising `VIDEO_TOO_LARGE`, not a DTO error)
- `parts[].partNumber`: integer ≥ 1; `parts[].etag`: non-empty string
- Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` and `ValidationExceptionFilter` (400 `VALIDATION_ERROR`) are inherited from `phase-02-auth/TD-06`

### Authorization Matrix

"Owner" is the authenticated user whose channel owns the video. A non-owner receives the same `404 VIDEO_NOT_FOUND` as a missing video so the existence of a `publicId` is not leaked. Stream, download and thumbnail are anonymous in Phase 03 (`phase-03-videos/TD-06` Revisions) and only work when `status = ready`.

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ | ✓ (creates under own channel) | ✓ |
| POST /videos/:publicId/upload-completions | ✗ | ✗ | ✓ |
| GET /videos/:publicId | ✗ | ✗ | ✓ |
| GET /videos/:publicId/stream | ✓ | ✓ | ✓ |
| GET /videos/:publicId/download | ✓ | ✓ | ✓ |
| GET /videos/:publicId/thumbnail | ✓ | ✓ | ✓ |

### Error Catalog

Envelope `{ statusCode, error, message }` is inherited from `phase-02-auth/TD-07`; each code below is a `DomainException` subclass handled by the existing `DomainExceptionFilter`. `INVALID_TOKEN` and `VALIDATION_ERROR` already exist from `phase-02-auth`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | `publicId` unknown, video belongs to another channel (owner endpoints), or video has no thumbnail |
| VIDEO_NOT_READY | 409 | Stream, download or thumbnail requested while `status` is not `ready` |
| INVALID_VIDEO_STATE | 409 | Upload completion requested for a video that is not in `draft` |
| UNSUPPORTED_VIDEO_TYPE | 422 | `contentType` outside `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` |
| VIDEO_TOO_LARGE | 422 | Declared `sizeBytes` or stored object size above 10737418880 bytes (10 GiB) |
| UPLOAD_SIZE_MISMATCH | 422 | Stored object size differs from the size declared at init |
| UPLOAD_INCOMPLETE | 422 | Storage rejects the multipart part list at completion (missing part, wrong ETag, part below 5 MiB) |
| STORAGE_UNAVAILABLE | 503 | S3 server unreachable while opening/completing the upload; also raised by the producer when Redis is unreachable, but `VideosService.completeUpload` logs that case instead of failing the request |

Worker-side failure reasons (stored in `videos.failure_reason`, never returned as HTTP errors): `INVALID_MEDIA` (ffprobe fails or finds no video stream; not retried), `PROCESSING_FAILED` (retries exhausted on transient errors), `PROCESSING_TIMEOUT` (sweep gave up after `VIDEO_MAX_REPROCESS` re-enqueues).

### Events/Messages

Queue technology is BullMQ on Redis (`phase-03-videos/TD-01`); Redis host is the Compose service name `redis`. Delivery is at-least-once everywhere; handlers are idempotent because they check `videos.status` before acting.

#### video.process

**Queue:** `video-processing`; job name `process-video`.

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId = videoId` (idempotent enqueue, `phase-03-videos/TD-03`); `attempts` from `VIDEO_PROCESSING_ATTEMPTS` (default 3); `backoff: { type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS }` (default 5000); `removeOnComplete: { age: 3600 }`; `removeOnFail: { age: 604800 }`.

**Producer:** `VideoProcessingProducer`, called by `VideosService` after the `draft → processing` update commits, and by the sweep (per `phase-03-videos/TD-03`)
**Consumer:** `VideoProcessingProcessor` in the worker process (per `phase-03-videos/TD-04`)
**Trigger:** upload completion verified (`POST /videos/:publicId/upload-completions`) or sweep re-enqueue of a stuck video
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); consumer returns without effect when the video is not in `processing`. Permanent media errors raise BullMQ `UnrecoverableError` (no retry) and set `status = error`, `failure_reason = INVALID_MEDIA` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-08`)

#### video.maintenance.sweep

**Queue:** `video-maintenance`; job name `sweep-stuck-videos`; scheduler id `video-sweep`, registered with `upsertJobScheduler` at worker boot, repeating every `MAINTENANCE_INTERVAL_MS` (default 300000).

**Payload:**

```json
{}
```

**Producer:** BullMQ job scheduler owned by the worker (per `phase-03-videos/TD-11`)
**Consumer:** `VideoMaintenanceProcessor` in the worker process
**Trigger:** every scheduler tick; selects videos with `status = processing` and `updated_at` older than `VIDEO_STUCK_AFTER_MINUTES` (default 30). For each: if `reprocess_count >= VIDEO_MAX_REPROCESS` (default 3) → `status = error`, `failure_reason = PROCESSING_TIMEOUT`; else increment `reprocess_count`, remove a leftover terminal job with the same id and re-enqueue `video.process`
**Delivery semantics:** at-least-once; safe to run concurrently (per `phase-03-videos/TD-03`, `phase-03-videos/TD-11`)

#### video.maintenance.cleanup-drafts

**Queue:** `video-maintenance`; job name `cleanup-abandoned-drafts`; scheduler id `video-draft-cleanup`, same interval setting.

**Payload:**

```json
{}
```

**Producer:** BullMQ job scheduler owned by the worker (per `phase-03-videos/TD-11`)
**Consumer:** `VideoMaintenanceProcessor` in the worker process
**Trigger:** every scheduler tick; selects videos with `status = draft` and `created_at` older than `VIDEO_DRAFT_ABANDON_AFTER_HOURS` (default 24); for each: abort the S3 multipart upload (ignore `NoSuchUpload`), delete any stored objects under `videos/{id}/`, delete the row
**Delivery semantics:** at-least-once; idempotent (per `phase-03-videos/TD-08`, `phase-03-videos/TD-11`)

---

## Dependency Map

SI-03.1 (root — infra: deps, imagens, Compose)
├── SI-03.2 — depends on SI-03.1 (chaves de ambiente e hosts)
│   ├── SI-03.4 — depends on SI-03.1, SI-03.2, SI-03.3 (storage precisa de config e exceções)
│   └── SI-03.6 — depends on SI-03.1, SI-03.2, SI-03.3 (fila precisa de Redis, config e exceções)
SI-03.3 (root, independente — exceções, constantes, public id)
├── SI-03.5 — depends on SI-03.3 (entidade usa constantes de status)
└── SI-03.7 — depends on SI-03.4, SI-03.5, SI-03.6 (serviço usa storage, entidade e produtor)
    └── SI-03.8 — depends on SI-03.7 (POST /videos)
        ├── SI-03.9 — depends on SI-03.8 (upload-completions)
        ├── SI-03.10 — depends on SI-03.8 (GET /videos/:publicId)
        ├── SI-03.11 — depends on SI-03.8, SI-03.7 (stream)
        ├── SI-03.12 — depends on SI-03.8, SI-03.7 (download)
        └── SI-03.13 — depends on SI-03.8, SI-03.7 (thumbnail)
SI-03.14 — depends on SI-03.4, SI-03.6 (runtime do worker)
└── SI-03.15 — depends on SI-03.14, SI-03.2 (ffprobe/ffmpeg)
    └── SI-03.16 — depends on SI-03.15, SI-03.5 (processamento e consumidor)
        └── SI-03.17 — depends on SI-03.16, SI-03.6 (varredura e limpeza)
SI-03.18 — depends on SI-03.13, SI-03.17 (teste ponta a ponta com API e worker)
SI-03.19 — depends on SI-03.13 (documentação e OpenAPI)

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, imagens e serviços Compose
- [ ] SI-03.2 — Configuração e validação de ambiente (storage, queue, videos)
- [ ] SI-03.3 — Exceções de domínio, constantes e identificador público
- [ ] SI-03.4 — StorageService S3 com upload multipart e URLs pré-assinadas
- [ ] SI-03.5 — Entidade Video e migration
- [ ] SI-03.6 — Módulo de fila BullMQ e produtor de processamento
- [ ] SI-03.7 — VideosService: rascunho, conclusão de upload e resolução de URLs
- [ ] SI-03.8 — Endpoint POST /videos
- [ ] SI-03.9 — Endpoint POST /videos/:publicId/upload-completions
- [ ] SI-03.10 — Endpoint GET /videos/:publicId
- [ ] SI-03.11 — Endpoint GET /videos/:publicId/stream
- [ ] SI-03.12 — Endpoint GET /videos/:publicId/download
- [ ] SI-03.13 — Endpoint GET /videos/:publicId/thumbnail
- [ ] SI-03.14 — Runtime do worker: entrypoint e módulo
- [ ] SI-03.15 — Serviços de mídia: ffprobe e thumbnail via FFmpeg
- [ ] SI-03.16 — Processamento do vídeo: serviço e consumidor da fila
- [ ] SI-03.17 — Manutenção agendada: varredura de travados e limpeza de rascunhos
- [ ] SI-03.18 — Teste ponta a ponta do pipeline de vídeo
- [ ] SI-03.19 — Documentação: CLAUDE.md, OpenAPI e exemplos HTTP

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Compose sobe `db`, `redis`, `storage` e `video-worker` e o fluxo de upload → `ready` → stream funciona de ponta a ponta (`cd nestjs-project && docker compose up -d --build`)
