---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: nestjs-project/test/videos-stream.e2e-spec.ts
---

# GET /videos/:publicId/stream Test Plan

## Application Overview

Entrega por streaming via redirect 302 para URL pré-assinada; o storage atende Range com 206.

## Test Scenarios

### 1. GET /videos/:publicId/stream

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. redirects-ready-video-to-presigned-url

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Preparar um vídeo `ready` com objeto MP4 real no storage (inserção no banco + PUT do objeto)
  2. GET /videos/:publicId/stream sem token, sem seguir redirect
    - expect: status 302, `Location` no endpoint público do storage, `Cache-Control: no-store`
  3. GET no `Location` com `Range: bytes=0-99`
    - expect: status 206, `Content-Range` iniciando em `bytes 0-99/`, corpo de 100 bytes

#### 1.2. rejects-not-ready-video

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Criar vídeo `processing` e GET /videos/:publicId/stream
    - expect: status 409, `error: "VIDEO_NOT_READY"`

#### 1.3. unknown-public-id

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET /videos/inexistente01/stream
    - expect: status 404, `error: "VIDEO_NOT_FOUND"`
