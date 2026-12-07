---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: nestjs-project/test/videos-download.e2e-spec.ts
---

# GET /videos/:publicId/download Test Plan

## Application Overview

Download do arquivo original via redirect 302 para URL pré-assinada com Content-Disposition attachment.

## Test Scenarios

### 1. GET /videos/:publicId/download

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. redirects-ready-video-as-attachment

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com objeto MP4 real e `original_filename = "meu video.mp4"`
  2. GET /videos/:publicId/download sem token, sem seguir redirect
    - expect: status 302
  3. GET no `Location`
    - expect: status 200, `Content-Disposition` com `attachment` e o nome original, corpo com os mesmos bytes do objeto

#### 1.2. rejects-not-ready-video

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Para vídeos `draft`, `processing` e `error`, GET /videos/:publicId/download
    - expect: status 409, `error: "VIDEO_NOT_READY"` em todos

#### 1.3. unknown-public-id

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET /videos/inexistente01/download
    - expect: status 404, `error: "VIDEO_NOT_FOUND"`
