import type { CrawlHook, CrawlRules, RulesResolver, SyncCrawlHook, TraverseParams } from "./types.ts"
import { mergeRules } from "./rules.ts"
import { type EngineParams, normalizeHooks, runCrawl, runSyncCrawl } from "./internal.ts"
import { runReuseCrawl } from "./reuse.ts"
import { isArray } from "./utils.ts"

type Hooks<T extends {}, R extends {}, X extends {} = CrawlRules<R>> =
  CrawlHook<T, R, X> | CrawlHook<T, R, X>[] | SyncCrawlHook<T, R, X> | SyncCrawlHook<T, R, X>[]

/** Parameters of a crawl whose rules are resolved by `resolveRules` and have the resolver's type `X`. */
type ResolverParams<T extends {}, X extends {}> = TraverseParams<T, {}, X> & { resolveRules: RulesResolver<X> }

// The engine is typed with path-key rules; rules of a `resolveRules` crawl (`X`) are opaque to it and only handed to the
// resolver and the hooks, so the parameters and hooks are passed through with their rules type erased.
const engineParams = <T extends {}, R extends {}>(params: TraverseParams<T, R, any>): EngineParams<T, R> => ({
  state: params.state!,
  // rules for a `resolveRules` resolver are not path-key rule sets: they are passed as given, an array is not merged
  rules: isArray(params.rules) && params.resolveRules === undefined ? mergeRules(params.rules) : params.rules,
  circular: params.circular,
  lazy: params.lazyPath === true || params.reuseContext === true,
  resolve: params.resolveRules,
  onCycle: params.onCycle,
  onFollowSkip: params.onFollowSkip,
  prune: params.prune === true,
})

// Two signatures: path-key rules typed as in 1.2.0 (`R` is inferred from the rules and the hooks), and rules of any type
// `X` with `resolveRules`, so that a typed rule tree needs no casts in the resolver, the hooks and `follow`.
// async, so that an error while preparing the crawl (e.g. a rule merge conflict) rejects the promise instead of throwing.
// `reuseContext` runs the general loop with lazy contexts: a fresh context per node meets the reuseContext contract.
export function crawl<T extends {}, X extends {}>(data: any, hooks: Hooks<T, {}, X>, params: ResolverParams<T, X>): Promise<void>
export function crawl<T extends {}, R extends {} = {}>(data: any, hooks: Hooks<T, R>, params?: TraverseParams<T, R>): Promise<void>
export async function crawl<T extends {}, R extends {}>(data: any, hooks: Hooks<T, R>, params: TraverseParams<T, R> = {}): Promise<void> {
  return runCrawl<T, R>(data, normalizeHooks<CrawlHook<T, R> | SyncCrawlHook<T, R>>(hooks), engineParams(params))
}

// `reuseContext` runs the dedicated loop of reuse.ts
export function syncCrawl<T extends {}, X extends {}>(data: any, hooks: SyncCrawlHook<T, {}, X> | SyncCrawlHook<T, {}, X>[], params: ResolverParams<T, X>): void
export function syncCrawl<T extends {}, R extends {} = {}>(data: any, hooks: SyncCrawlHook<T, R> | SyncCrawlHook<T, R>[], params?: TraverseParams<T, R>): void
export function syncCrawl<T extends {}, R extends {}>(data: any, hooks: SyncCrawlHook<T, R> | SyncCrawlHook<T, R>[], params: TraverseParams<T, R> = {}): void {
  if (params.reuseContext === true) {
    runReuseCrawl<T, R>(data, normalizeHooks(hooks), engineParams(params))
  } else {
    runSyncCrawl<T, R>(data, normalizeHooks(hooks), engineParams(params))
  }
}
