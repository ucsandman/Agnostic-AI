export type Receipt = {
  version: 1
  provider: 'codex' | 'claude-desktop' | 'claude-cloud'
  session: string
  turn: string
  revision: string
  observed: number
  updated: number
  runtime: 'starting' | 'running' | 'warning' | 'limit' | 'handing_off' | 'waiting' | 'handed_off' | 'ended' | 'lost'
  archived: boolean
  personal: boolean
  pinned: boolean
  unread: boolean
  activeTask: boolean
  workers: boolean
  decision: boolean
  uniqueArtifacts: boolean
  holds: string[]
  disposition: 'shipped' | 'failed-experiment' | 'unknown'
  repo: {
    owner: string, name: string, path: string, base: string, head: string, tip: string,
    baseAncestor: boolean, headAncestor: boolean
  }
  tree: {
    error: boolean, noUpstream: boolean, dirtyCount: number, untrackedCount: number,
    unpushedCount: number, goneCount: number
  }
  pr: null | { number: number, head: string, merged: boolean, merge: string, mergeAncestor: boolean }
  ci: { head: string, status: 'success' | 'pending' | 'failure' | 'unknown' }
  task: {
    id: string, tip: string, verdict: 'pass' | 'fail' | 'insufficient_spec' | 'malformed',
    ran: number, test_tier: number, accepted: boolean, required: string[]
  }
  artifacts: { path: string, blob: string, currentBlob: string | null }[]
}
export type Batch = { previous?: Receipt[], current: Receipt[] }
export type Result = {
  sessionKey: string | null
  status: 'ACTIVE' | 'WAITING' | 'BLOCKED' | 'CANDIDATE' | 'ARCHIVED'
  reason: string
  operation?: string
  disposition?: Receipt['disposition']
}
type Target = Readonly<Pick<Receipt,'provider'|'session'|'turn'|'revision'> & { operation: string }>
type Checkpoint = Target & Pick<Receipt,'repo'|'disposition'|'artifacts'> & { taskId: string, reopen: string }
type MaybePromise<T> = T | Promise<T>
export interface Authority {
  publicKey: import('node:crypto').KeyObject
  lookup(query: Pick<Receipt,'provider'|'session'|'turn'|'observed'>):
    { payload: string, signature: import('node:buffer').Buffer }
}
export interface Sandbox {
  sandbox: true
  reserve(checkpoint: Checkpoint): MaybePromise<boolean>
  read(target: Target): MaybePromise<Receipt>
  archiveIfUnchanged(target: Target, fingerprint: string, deadline: number): MaybePromise<void>
  restore(target: Target): MaybePromise<void>
}
export function validReceipt(value: unknown): value is Receipt
export function inventory(batch: Batch & { now: number }, authority?: Authority): Result[]
export function sandboxArchive(batch: Batch, sessionKey: string, adapter: Sandbox, clock?: () => number, authority?: Authority, monotonic?: () => number): Promise<Result>
