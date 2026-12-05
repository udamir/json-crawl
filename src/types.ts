import type { JSON_ROOT_KEY } from "./constants.ts"

export type JsonPath = (string | number)[]

export interface CrawlParams<T extends {}, R extends {} = {}> {
  state?: T
  rules?: CrawlRules<R> | CrawlRules<R>[]
  /**
   * `crawl`, `syncCrawl`, `transform`: guard against cycles (default `false`). A node whose value is one of its own
   * ancestors is visited but its children are not, as if a hook had returned `done`. Without it a cyclic document
   * never finishes unless a hook stops the descent.
   */
  circular?: boolean
  /**
   * `true`: build each node's `path` only when a hook reads it (default `false`). Faster when hooks read the path at few nodes or none
   * (about 10% on a large OpenAPI document, 5× on very deep documents), slower when every node reads it. Read
   * `ctx.path` where it is needed: destructuring `({ path })` reads it at every node. In lazy mode `path` is not an own
   * property of the context (spreading a context leaves it out). The gain needs a process whose crawls use lazy paths:
   * crawling with the default paths in the same process costs most of it.
   */
  lazyPath?: boolean
}

/**
 * Parameters of `crawl` and `syncCrawl`: the common parameters and the options that only a crawl has (all optional).
 * `X` is the type of the rules of a `resolveRules` crawl (default: path-key rule sets), for example a typed rule tree:
 * `rules`, `ctx.rules`, a hook's `rules`, `follow.rules` and the resolver's arguments then have that type.
 */
export interface TraverseParams<T extends {}, R extends {} = {}, X extends {} = CrawlRules<R>> extends Omit<CrawlParams<T, R>, "rules"> {
  /**
   * Rules of the root: path-key rule sets (an array of them is merged), or with `resolveRules` any object of the
   * resolver's rules type, passed as given (an array is not merged).
   */
  rules?: X | X[]
  /**
   * Custom rule resolution (default: path keys). Called for every child of a node that has rules, with the node's rules,
   * the child's key and its value; the result is the child's `rules`. It replaces the path-key resolution (`/key`,
   * `/x-*`, `/*`, `/**`), so rules can be any object (a typed rule tree, a state machine): the crawler never reads,
   * resolves or merges them, it hands them to the resolver and to the hooks. `rules` is passed as given (an array is
   * not merged).
   */
  resolveRules?: RulesResolver<X>
  /**
   * `true`: below a node that has rules, a child whose rules resolve to `undefined` (no path key matches it, or
   * `resolveRules` returns `undefined`) is skipped with its subtree: no context, no hook call (default `false`). Children
   * of a node without rules are visited as usual. A rule-driven crawl over a document whose rules cover a small part of
   * it then pays nothing for the rest.
   */
  prune?: boolean
  /**
   * `true`: one context object is reused for every node, and `syncCrawl` runs a loop that allocates no context, frame or
   * path node per node (default `false`). A hook must not keep the context or read it after it returns: an exit hook or
   * a callback must copy what it needs (`const { value, key } = ctx`) while the hook runs. Values read from the context,
   * `ctx.path` included, are safe to keep. Implies `lazyPath`; `path`, `parent` and `depth` are accessors on the
   * context's prototype (spreading a context leaves them out). `crawl` accepts it and gives every node its own lazy
   * context, which meets the same contract.
   */
  reuseContext?: boolean
  /**
   * With `circular: true`: called for a node whose children the cycle guard skipped (its value is one of its own
   * ancestors), after the node's hooks ran and before its exit hooks.
   */
  onCycle?: (ctx: CrawlContext<T, R, X>) => void
  /** Called instead of visiting a `follow` target whose (target, `memo`) pair was already followed in this crawl. */
  onFollowSkip?: (follow: CrawlFollow<T, R, X>) => void
}

/**
 * Child rule resolution of `resolveRules`: `rules` are the rules of the parent node, the result is the child's rules.
 * `X` is the type of the rules (default: path-key rule sets), for example a typed rule tree.
 */
export type RulesResolver<X extends {} = CrawlRules> = (rules: X, key: string | number, value: unknown) => X | undefined

/**
 * A node to visit where it is written instead of where it was reached, returned by a hook as `follow` (for example the
 * target of a `$ref`): the value `parent[key]`, visited right after the current node and before the current node's
 * children, with the path `path` (which ends with `key`, or with `key` as a string) and the paths below it for its
 * descendants; the current node's exit hooks run after it. `state` and
 * `rules` are those of the target (default: the state the current node's children get, and no rules). With `memo`,
 * a (target, memo) pair is followed at most once per crawl (memo values are compared with `===`, e.g. a kind or a
 * scope): a repeat calls `onFollowSkip` instead. Without `memo`, cyclic references end through the hook's own
 * bookkeeping or through `circular: true`. The crawler reads `path` while the target and its subtree are visited and
 * copies it into the paths it hands out: don't change the array until then.
 */
export interface CrawlFollow<T extends {} = {}, R extends {} = {}, X extends {} = CrawlRules<R>> {
  parent: object
  key: string | number
  path: readonly (string | number)[]
  state?: T
  rules?: X
  memo?: unknown
}

export interface CloneParams<T extends {}, R extends {} = {}> extends CrawlParams<T, R> {
  /**
   * `clone`, `syncClone`: preserve cycles and shared references (default `true`). With `false` the input is treated as
   * a tree: every reference is copied separately, which is faster, and a cyclic input never finishes.
   */
  circular?: boolean
}

export interface CrawlContext<T extends {}, R extends {} = {}, X extends {} = CrawlRules<R>> {
  readonly value: unknown                     // current node value
  readonly path: JsonPath                     // path to current node ([] for the root)
  readonly key: string | number | undefined   // current node key (undefined for the root)
  state: T                                    // crawl state
  rules?: X                                   // current node rules
  readonly parent?: unknown                   // object or array the node was read from (undefined for the root)
  /** Path length (0 for the root), without building the path. With `lazyPath` and `reuseContext` only. */
  readonly depth?: number
}

export type ExitHook = () => void

export interface CrawlHookResponse<T extends {}, R extends {}, X extends {} = CrawlRules<R>> {
  value?: unknown,                        // updated value of current node for crawl
  state?: T                               // state for next crawl step
  rules?: X                               // rules for next crawl step
  exitHook?: ExitHook                     // on exit hook for current node
  terminate?: boolean                     // crawl should be terminated
  done?: boolean                          // crawl of current node should be terminated
  /**
   * The children of the current node to visit, in this order, instead of all its own enumerable keys (objects) or all
   * its indexes (arrays). Each child's value is read as `value[key]` when it is visited.
   */
  keys?: readonly (string | number)[]
  /** `crawl`, `syncCrawl`: visit this node next, at its written path (see `CrawlFollow`). */
  follow?: CrawlFollow<T, R, X>
}

export type CloneState<T extends {} = {}> = {
  root: { [JSON_ROOT_KEY]: any }
  node: Record<string | number, unknown>
} & T

export type CloneHook<T extends {} = {}, R extends {} = {}> = CrawlHook<CloneState<T>, R>
export type CrawlHook<T extends {} = {}, R extends {} = {}, X extends {} = CrawlRules<R>> =
  (ctx: CrawlContext<T, R, X>) => Promise<CrawlHookResponse<T, R, X> | void> | CrawlHookResponse<T, R, X> | void

export type SyncCloneHook<T extends {} = {}, R extends {} = {}> = SyncCrawlHook<CloneState<T>, R>
export type SyncCrawlHook<T extends {} = {}, R extends {} = {}, X extends {} = CrawlRules<R>> = (ctx: CrawlContext<T, R, X>) => CrawlHookResponse<T, R, X> | void

export type CrawlRulesContext = {
  key: string | number
  path: JsonPath
  value: unknown
}
export type CrawlRulesFunc<R extends {}> = (ctx: CrawlRulesContext) => CrawlRules<R> | undefined
export type CrawlRulesKey = `/${string | number}`
export type CrawlChildType<R extends {}> = CrawlRules<R> | CrawlRulesFunc<R>

// Path keys of a rule set: `/<key>` exact key, `/<prefix>*` any string key starting with `<prefix>` (prefix rule,
// longest prefix wins, array indexes never match), `/*` any key, `/**` any key at any depth.
export type CrawlRules<R extends {} = {}> = {
  [key: CrawlRulesKey | "/*" | "/**"]: CrawlChildType<R | {}>
} & R
