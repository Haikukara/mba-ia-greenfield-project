---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: nestjs-project/test/videos-create.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

Pré-cadastra o vídeo como rascunho e devolve as URLs pré-assinadas do upload multipart direto ao storage (10 GiB máx.).

## Test Scenarios

### 1. POST /videos

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. creates-draft-with-presigned-parts

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos com Authorization válido e body `{ title, filename: "a.mp4", contentType: "video/mp4", sizeBytes: 157286400 }` (150 MiB)
    - expect: status 201, `status: "draft"`, `publicId` com 11 caracteres `[A-Za-z0-9_-]`, `upload.parts` com 3 itens, cada um com `url`
  2. PUT de um corpo de 5 MiB na `url` da parte 1 (fetch direto ao storage, sem passar pela API)
    - expect: status 200 e header `ETag` presente

#### 1.2. rejects-without-token

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos sem Authorization com body válido
    - expect: status 401

#### 1.3. rejects-blank-title

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos com `title: ""`
    - expect: status 400, `error: "VALIDATION_ERROR"`

#### 1.4. rejects-unsupported-type

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos com `contentType: "video/avi"`
    - expect: status 422, `error: "UNSUPPORTED_VIDEO_TYPE"`

#### 1.5. rejects-oversized-declaration

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. POST /videos com `sizeBytes: 10737418881`
    - expect: status 422, `error: "VIDEO_TOO_LARGE"`
