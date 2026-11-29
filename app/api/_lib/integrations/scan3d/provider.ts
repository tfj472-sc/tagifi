/**
 * 3D scan services: a few photos of an item -> a coloured point cloud (GLB). One interface, two adapters: modal.ts
 * (VGGT on Modal, modal/vggt_service.py) and mock.ts (the simulator's generated shape). registry.ts picks one from
 * the environment (integrations/config.ts scan3dSelection). The provider's job id stays on the server: the app only
 * ever sees TagiFi's own scan id (app/api/_lib/scan3d.ts).
 */
import type { Scan3dKind, Scan3dStatus } from '../types.js'

export type Scan3dMime = 'image/jpeg' | 'image/webp' | 'image/png'

/** One photo, already checked by the API (data URL shape, size, magic bytes). */
export interface Scan3dImage {
  mime: Scan3dMime
  /** Canonical base64 of the image bytes, without the data: prefix. */
  b64: string
  bytes: number
  /** sha256 hex of the decoded bytes (what the uploader signed). */
  sha256: string
}

export interface Scan3dJob {
  /** The provider's job id. Never sent to a browser. */
  jobId: string
  status: Scan3dStatus
}

/** A job as the provider reports it. status 'done' comes with the GLB's sha256 and size. */
export interface Scan3dJobStatus {
  status: Scan3dStatus
  sha256?: string
  bytes?: number
  points?: number
  /** status 'error': a short reason, already free of provider URLs. */
  error?: string
}

export interface Scan3dProvider {
  kind: Scan3dKind
  start(images: Scan3dImage[]): Promise<Scan3dJob>
  status(jobId: string): Promise<Scan3dJobStatus>
  /** The GLB bytes. Refuses (MODEL_TOO_LARGE) a model over maxBytes without reading all of it. */
  fetchModel(jobId: string, maxBytes: number): Promise<Buffer>
}
