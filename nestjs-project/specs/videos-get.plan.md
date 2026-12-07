---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: nestjs-project/test/videos-get.e2e-spec.ts
---

# GET /videos/:publicId Test Plan

## Application Overview

Visão do dono para acompanhar status, motivo de falha e metadados extraídos.

## Test Scenarios

### 1. GET /videos/:publicId

**Setup:** `beforeEach` limpa as tabelas (`cleanAllTables`) e o bucket; sobe `AppModule` com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` (como em `main.ts`) contra Postgres, Redis e SeaweedFS reais do Compose; registra e confirma um usuário (com canal) e obtém o access token; um segundo usuário serve de não-dono.

#### 1.1. owner-sees-draft

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Criar rascunho e GET /videos/:publicId com o token do dono
    - expect: status 200, `status: "draft"`, `durationSeconds: null`

#### 1.2. owner-sees-ready-metadata

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Inserir diretamente no banco um vídeo `ready` com duração, dimensões, codec e `thumbnail_key`, do canal do dono
  2. GET /videos/:publicId
    - expect: status 200, `status: "ready"`, `durationSeconds`, `width`, `height`, `videoCodec` preenchidos, `hasThumbnail: true`

#### 1.3. owner-sees-failure-reason

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. Inserir um vídeo `error` com `failure_reason = "INVALID_MEDIA"` e GET como dono
    - expect: status 200, `failureReason: "INVALID_MEDIA"`

#### 1.4. hides-video-from-non-owner

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET /videos/:publicId com o token do segundo usuário
    - expect: status 404, `error: "VIDEO_NOT_FOUND"`

#### 1.5. rejects-without-token

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-07T00:19:00Z

**Steps:**
  1. GET sem Authorization
    - expect: status 401
