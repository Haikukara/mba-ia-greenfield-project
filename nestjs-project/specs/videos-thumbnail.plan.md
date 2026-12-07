---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.13
target_file: nestjs-project/test/videos-thumbnail.e2e-spec.ts
---

# GET /videos/:publicId/thumbnail Test Plan

## Application Overview

Expõe a thumbnail gerada via redirect 302 para URL pré-assinada, sem bucket público.

## Test Scenarios

### 1. GET /videos/:publicId/thumbnail

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. redirects-ready-video-to-thumbnail

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com objeto `thumbnail.jpg` real no storage
  2. GET /videos/:publicId/thumbnail sem token, sem seguir redirect
    - expect: status 302
  3. GET no `Location`
    - expect: status 200, `Content-Type: image/jpeg`

#### 1.2. rejects-not-ready-video

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET /videos/:publicId/thumbnail de vídeo `processing`
    - expect: status 409, `error: "VIDEO_NOT_READY"`

#### 1.3. unknown-public-id

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET /videos/inexistente01/thumbnail
    - expect: status 404, `error: "VIDEO_NOT_FOUND"`
