import type { CrawlHook, SyncCrawlHook, TraverseParams } from "./types.ts"
import { mergeRules } from "./rules.ts"
import { type EngineParams, normalizeHooks, runCrawl, runSyncCrawl } from "./internal.ts"
import { runReuseCrawl } from "./reuse.ts"
import { isArray } from "./utils.ts"

type Hooks<T extends {}, R extends {}> = CrawlHook<T, R> | CrawlHook<T, R>[] | SyncCrawlHook<T, R> | SyncCrawlHook<T, R>[]

const engineParams = <T extends {}, R extends {}>(params: TraverseParams<T, R>): EngineParams<T, R> => ({
  state: params.state!,
  // rules for a `resolveRules` resolver are not path-key rule sets: they are passed as given, an array is not merged
  rules: isArray(params.rules) && params.resolveRules === undefined ? mergeRules(params.rules) : params.rules as never,
  circular: params.circular,
  lazy: params.lazyPath === true || params.reuseContext === true,
  resolve: params.resolveRules,
  onCycle: params.onCycle,
  onFollowSkip: params.onFollowSkip,
})

// async, so that an error while preparing the crawl (e.g. a rule merge conflict) rejects the promise instead of throwing.
// `reuseContext` runs the general loop with lazy contexts: a fresh context per node meets the reuseContext contract.
export const crawl = async <T extends {}, R extends {} = {}>(data: any, hooks: Hooks<T, R>, params: TraverseParams<T, R> = {}): Promise<void> =>
  runCrawl<T, R>(data, normalizeHooks<CrawlHook<T, R> | SyncCrawlHook<T, R>>(hooks), engineParams(params))

// `reuseContext` runs the dedicated loop of reuse.ts
export const syncCrawl = <T extends {}, R extends {} = {}>(data: any, hooks: SyncCrawlHook<T, R> | SyncCrawlHook<T, R>[], params: TraverseParams<T, R> = {}): void =>
  params.reuseContext === true
    ? runReuseCrawl<T, R>(data, normalizeHooks(hooks), engineParams(params))
    : runSyncCrawl<T, R>(data, normalizeHooks(hooks), engineParams(params))
