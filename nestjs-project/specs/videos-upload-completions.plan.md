---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: nestjs-project/test/videos-upload-completions.e2e-spec.ts
---

# POST /videos/:publicId/upload-completions Test Plan

## Application Overview

Conclui o multipart, valida o objeto no storage, move o vídeo para processing e enfileira o job.

## Test Scenarios

### 1. POST /videos/:publicId/upload-completions

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. completes-upload-and-starts-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Criar rascunho de ~6 MiB (`VIDEO_PART_SIZE_BYTES=5242880`, 2 partes), enviar as partes por PUT às URLs e guardar os ETags
  2. POST /videos/:publicId/upload-completions do dono com `parts` (partNumber + etag)
    - expect: status 202, `status: "processing"`

#### 1.2. rejects-second-completion

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Repetir a conclusão do cenário 1.1
    - expect: status 409, `error: "INVALID_VIDEO_STATE"`

#### 1.3. hides-video-from-non-owner

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos/:publicId/upload-completions com o token do segundo usuário
    - expect: status 404, `error: "VIDEO_NOT_FOUND"`

#### 1.4. rejects-without-token

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST sem Authorization
    - expect: status 401

#### 1.5. rejects-empty-parts

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST com `parts: []`
    - expect: status 400, `error: "VALIDATION_ERROR"`

#### 1.6. rejects-incomplete-parts

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Enviar só a parte 1 e concluir informando a parte 2 com ETag inválido
    - expect: status 422, `error: "UPLOAD_INCOMPLETE"`
  2. GET /videos/:publicId do dono
    - expect: `status: "draft"`

#### 1.7. rejects-size-mismatch

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Criar rascunho declarando `sizeBytes` de 6 MiB, enviar 5 MiB numa única parte e concluir
    - expect: status 422, `error: "UPLOAD_SIZE_MISMATCH"`
