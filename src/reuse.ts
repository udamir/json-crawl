// The crawl loop of `syncCrawl(..., { reuseContext: true })`. Not part of the public API (index.ts does not export it).
//
// What the general loop allocates per node, and this loop does not:
// - a context object for every visited node (leaves included): one ReuseContext is updated in place;
// - a frame object and a path node for every container: frames are pooled by stack depth and are the path nodes
//   themselves (a frame has the `parent`, `key`, `depth` and `path` fields of a PathNode);
// - a rebuilt context per hook response: a response is applied to the same context.
// A path is built on read from the keys of the open frames, up to the nearest frame with a path: the root, a follow frame
// (its written path), or a container whose hook read its own path (that array is kept on the frame, so its children copy
// it instead of walking up; deep frames drop it when a child container opens, as in lazy mode). Nothing is cached on the
// frames in between: one array per read, linear in the depth, also on very deep documents.
//
// Semantics are those of the general loop (hook order, responses, rules, follow, keys, circular, exit hooks), with
// the differences that are the contract of `reuseContext`: the context passed to hooks is the same object for every node,
// and `path`, `parent` and `depth` are accessors on its prototype (not own properties, as `path` with `lazyPath`).

import type { CrawlContext, CrawlFollow, CrawlRules, CrawlChildType, ExitHook, JsonPath, RulesResolver, SyncCrawlHook } from "./types.ts"
import {
  type CompiledRules, type EngineParams, type PathNode, EAGER_PATH_DEPTH, checkFollow, childPathNode, compileRules, followedBefore, resolveRules,
} from "./internal.ts"
import { isArray, isObject } from "./utils.ts"

type ExitHooks = ExitHook | ExitHook[] | undefined

// One open container; also the path node of that container (parent, key, depth, path).
interface ReuseFrame<T extends {}, R extends {}> {
  parent: ReuseFrame<T, R> | undefined    // frame of the parent container; undefined for the root and follow frames
  key: string | number                    // key of the container in its parent
  depth: number                           // path length of the container
  // path of the container: given for the root ([]), built by a hook, or for a follow frame the follow's own path, of which
  // only the first `depth` keys are read (its last key is the target's)
  path: JsonPath | undefined
  data: Record<string | number, any>
  keys: readonly (string | number)[] | undefined
  length: number
  index: number
  state: T
  rules: CrawlRules<R> | undefined
  globalRule: CrawlChildType<R> | undefined
  localRule: CrawlChildType<R> | undefined
  compiled: CompiledRules | undefined
  mode: number                            // RULES_PATH, RULES_CUSTOM or RULES_FIXED (follow frames)
  base: boolean                           // the path is given (root, follow frame) and never released
  exitHooks: ExitHooks
}

const RULES_PATH = 0
const RULES_CUSTOM = 1
const RULES_FIXED = 2

// The context of every node of a reuseContext crawl. Fields are updated in place for each node; `path` and `depth`
// describe the current node only.
class ReuseContext<T extends {}, R extends {}> {
  declare value: unknown
  declare key: string | number | undefined
  declare state: T
  declare rules: CrawlRules<R> | undefined
  #frame: ReuseFrame<T, R> | undefined = undefined
  #path: JsonPath | undefined = undefined

  constructor(value: unknown, state: T, rules: CrawlRules<R> | undefined) {
    this.value = value
    this.key = undefined
    this.state = state
    this.rules = rules
  }

  // read from the frame the node is a child of, so that moving to the next node stores less
  get parent(): unknown {
    return this.#frame === undefined ? undefined : this.#frame.data
  }

  get depth(): number {
    return this.#frame === undefined ? 0 : this.#frame.depth + 1
  }

  // Built from the keys of the open frames up to the nearest one with a path (the root, a follow frame, or a container
  // whose hook read its path), without caching a path on the frames in between: one array per read, as the own loops of
  // a crawler that keeps a key stack.
  get path(): JsonPath {
    if (this.#path !== undefined) { return this.#path }
    const frame = this.#frame
    if (frame === undefined) { return this.#path = [] }
    let base = frame
    while (base.path === undefined) { base = base.parent! }
    const basePath = base.path
    const baseDepth = base.depth
    const depth = frame.depth + 1
    const path = new Array<string | number>(depth)
    for (let i = 0; i < baseDepth; i++) { path[i] = basePath[i] }
    path[depth - 1] = this.key!
    for (let f: ReuseFrame<T, R> = frame; f !== base; f = f.parent!) { path[f.depth - 1] = f.key }
    return this.#path = path
  }

  // The crawl loop. A static method of the context class, so that it writes the context's private fields itself: helpers
  // for that (a `move`, an `applyResponse`) are inlined into the loop and count against TurboFan's inlining budget,
  // which the hooks inlined into the same loop need (raising the budget made the query walk on this loop 6% faster).
  static crawl<T extends {}, R extends {}>(data: unknown, hooks: SyncCrawlHook<T, R>[], params: EngineParams<T, R>): void {
    const ctx = new ReuseContext<T, R>(data, params.state, params.rules)
    const context = ctx as unknown as CrawlContext<T, R>
    const crawl: ReuseCrawl<T, R> = { pool: [], top: -1, memo: undefined, ones: [] }
    const pool = crawl.pool
    const open = params.circular ? new Set<object>() : undefined
    const resolve = params.resolve
    const prune = params.prune === true
    const single = hooks.length === 1 ? hooks[0] : undefined
    let current: ReuseFrame<T, R> | undefined // the frame whose child the context is at; undefined at the root

    for (;;) {
      // ---- the node at the context: its hooks
      let exitHooks: ExitHooks
      let descend = true
      let childKeys: readonly (string | number)[] | undefined
      let follow: CrawlFollow<T, R> | undefined
      if (single !== undefined) {
        const response = single(context)
        if (response && typeof response === "object") {
          if (typeof (response as PromiseLike<unknown>).then === "function") { throw asyncHookError() }
          if (response.terminate) { return }
          if (response.exitHook) { exitHooks = response.exitHook }
          if (response.keys !== undefined) { childKeys = response.keys }
          if (response.follow !== undefined) { follow = response.follow }
          // response fields override, even with `undefined`; absent fields are kept (as in the general loop)
          if ("value" in response) { ctx.value = response.value }
          if ("state" in response) { ctx.state = response.state! }
          if ("rules" in response) { ctx.rules = response.rules }
          if (response.done) { descend = false }
        }
      } else {
        for (let i = 0; i < hooks.length; i++) {
          const response = hooks[i](context)
          if (!response || typeof response !== "object") { continue }
          if (typeof (response as PromiseLike<unknown>).then === "function") { throw asyncHookError() }
          if (response.terminate) { return }
          if (response.exitHook) { exitHooks = addExitHook(exitHooks, response.exitHook) }
          if (response.keys !== undefined) { childKeys = response.keys }
          if (response.follow !== undefined) { follow = response.follow }
          if ("value" in response) { ctx.value = response.value }
          if ("state" in response) { ctx.state = response.state! }
          if ("rules" in response) { ctx.rules = response.rules }
          if (response.done) {
            descend = false
            break
          }
        }
      }

      // ---- descend into the node, or finish it
      const value = ctx.value
      if (descend && isObject(value) && (open === undefined || !isOpenCycle(open, value, params, context))) {
        const depth = current === undefined ? 0 : current.depth + 1
        // the path a hook built for the node becomes the frame's cached path; deep ancestors drop theirs (as in lazy mode)
        const rules = ctx.rules
        const frame = openFrame(pool, ++crawl.top, current, ctx.key ?? "", depth, current === undefined ? [] : ctx.#path,
          value, childKeys ?? (isArray(value) ? undefined : Object.keys(value)), ctx.state, resolve === undefined ? rules : undefined, exitHooks)
        if (resolve !== undefined && rules !== undefined) { frameRules(frame, rules, resolve) }
        if (current !== undefined && current.depth > EAGER_PATH_DEPTH && !current.base) { current.path = undefined }
        exitHooks = undefined // the frame runs them
      } else if (exitHooks !== undefined && follow === undefined) {
        runExitHooks(exitHooks)
      }
      // the exit hooks of a node that is not descended run after its follow target
      if (follow !== undefined) { pushFollow(crawl, follow, ctx.state, params, exitHooks) }

      // ---- the next node: the next child of the innermost open frame, closing exhausted frames
      for (;;) {
        if (crawl.top < 0) { return }
        const frame = pool[crawl.top]
        if (frame.index < frame.length) {
          let key: string | number
          const fdata = frame.data
          if (frame.keys !== undefined) {
            key = frame.keys[frame.index++]
          } else {
            key = frame.index++
            // arrays: holes are skipped, like Object.keys does for objects
            if (!(key in fdata)) { continue }
          }
          const child = fdata[key]
          let rules: CrawlRules<R> | undefined
          if (frame.rules !== undefined) {
            rules = reuseChildRules(frame, key, child)
            // `prune`: no context and no hook for a child without rules below a node with rules
            if (rules === undefined && prune) { continue }
          }
          // the context moves to the child
          ctx.value = child
          ctx.key = key
          ctx.state = frame.state
          ctx.rules = rules
          ctx.#frame = frame
          ctx.#path = undefined
          current = frame
          break
        }
        crawl.top--
        if (frame.exitHooks !== undefined) { runExitHooks(frame.exitHooks) }
        // a follow frame (`base`, above the root frame) did not add its parent object to `open`
        if (open !== undefined && (!frame.base || crawl.top < 0)) { open.delete(frame.data) }
      }
    }
  }
}

const addExitHook = (exitHooks: ExitHooks, hook: ExitHook): ExitHooks => {
  if (exitHooks === undefined) { return hook }
  if (typeof exitHooks === "function") { return [exitHooks, hook] }
  exitHooks.push(hook)
  return exitHooks
}

const runExitHooks = (exitHooks: ExitHook | ExitHook[]): void => {
  if (typeof exitHooks === "function") {
    exitHooks()
    return
  }
  while (exitHooks.length) { exitHooks.pop()!() }
}

// Rules of a child (frames with rules only). Path-key rule functions get a lazily pathed rules context, built from a
// path node of the child (allocated only for frames with path-key rules, as in lazy mode).
const reuseChildRules = <T extends {}, R extends {}>(frame: ReuseFrame<T, R>, key: string | number, value: unknown): CrawlRules<R> | undefined => {
  const mode = frame.mode
  if (mode === RULES_CUSTOM) { return (frame.localRule as unknown as RulesResolver<R>)(frame.rules!, key, value) }
  if (mode === RULES_FIXED) { return frame.localRule as CrawlRules<R> }
  return resolveRules(frame.rules!, frame.globalRule, frame.localRule, key, undefined, childPathNode(frame as unknown as PathNode, key), value, frame.compiled)
}

// Fills the pooled frame at `top` (allocated on first use) for a container. Kept small (it is called once per container
// and is not inlined into the crawl loop, whose budget the hooks use): the rule fields are set by frameRules, only when
// the container has rules or the slot had them.
const openFrame = <T extends {}, R extends {}>(
  pool: ReuseFrame<T, R>[],
  top: number,
  parent: ReuseFrame<T, R> | undefined,
  key: string | number,
  depth: number,
  path: JsonPath | undefined,
  data: Record<string | number, any>,
  keys: readonly (string | number)[] | undefined,
  state: T,
  rules: CrawlRules<R> | undefined,
  exitHooks: ExitHooks
): ReuseFrame<T, R> => {
  const length = keys !== undefined ? keys.length : data.length
  let frame = pool[top]
  if (frame === undefined) {
    frame = {
      parent, key, depth, path, data, keys, length, index: 0, state, rules: undefined,
      globalRule: undefined, localRule: undefined, compiled: undefined, mode: RULES_PATH, base: parent === undefined, exitHooks,
    }
    pool[top] = frame
  } else {
    frame.parent = parent
    frame.key = key
    frame.depth = depth
    frame.path = path
    frame.data = data
    frame.keys = keys
    frame.length = length
    frame.index = 0
    frame.state = state
    frame.base = parent === undefined
    frame.exitHooks = exitHooks
  }
  if (rules !== undefined || frame.rules !== undefined) { frameRules(frame, rules, undefined) }
  return frame
}

// The rule fields of a frame: path-key rules (read once per container), a `resolveRules` resolver, or none.
const frameRules = <T extends {}, R extends {}>(frame: ReuseFrame<T, R>, rules: CrawlRules<R> | undefined, resolve: RulesResolver<R> | undefined): void => {
  frame.rules = rules
  if (rules === undefined) {
    frame.mode = RULES_PATH
    frame.globalRule = undefined
    frame.localRule = undefined
    frame.compiled = undefined
  } else if (resolve !== undefined) {
    frame.mode = RULES_CUSTOM
    frame.globalRule = undefined
    frame.localRule = resolve as unknown as CrawlChildType<R>
    frame.compiled = undefined
  } else {
    frame.mode = RULES_PATH
    frame.globalRule = rules["/**"] as CrawlChildType<R> | undefined
    frame.localRule = rules["/*"] as CrawlChildType<R> | undefined
    frame.compiled = frame.keys !== undefined && frame.length && !isArray(frame.data) ? compileRules(rules) : undefined
  }
}

interface ReuseCrawl<T extends {}, R extends {}> {
  readonly pool: ReuseFrame<T, R>[]
  top: number
  memo: WeakMap<object, unknown> | undefined
  readonly ones: (string | number)[][]    // a one-key list per stack slot, the keys of follow frames
}

// Pushes a follow frame (out of the loop: only for nodes whose hook returned `follow`), unless the memo skips it.
const pushFollow = <T extends {}, R extends {}>(crawl: ReuseCrawl<T, R>, follow: CrawlFollow<T, R>, state: T, params: EngineParams<T, R>, exitHooks: ExitHooks): void => {
  const { parent, key, path } = follow
  checkFollow(parent, key, path)
  if (follow.memo !== undefined) {
    const target = (parent as Record<string | number, unknown>)[key]
    if (isObject(target) && followedBefore(crawl.memo ??= new WeakMap(), target, follow.memo)) {
      params.onFollowSkip?.(follow)
      if (exitHooks !== undefined) { runExitHooks(exitHooks) }
      return
    }
  }
  // the follow's path is the frame's path as it is (only its first `depth` keys are read), and its only key goes into a
  // list kept for the stack slot: a follow allocates no array (two per follow cost 7.6 MB per pass of a linter's corpus)
  const top = ++crawl.top
  const one = crawl.ones[top] ??= [key]
  one[0] = key
  const frame = openFrame(crawl.pool, top, undefined, "", path.length - 1, path as JsonPath, parent as Record<string | number, unknown>, one,
    "state" in follow ? follow.state! : state, undefined, exitHooks)
  if (follow.rules !== undefined) {
    // the only child gets the follow's rules as they are (RULES_FIXED)
    frame.rules = follow.rules
    frame.mode = RULES_FIXED
    frame.globalRule = undefined
    frame.localRule = follow.rules
    frame.compiled = undefined
  }
}

export const runReuseCrawl = <T extends {}, R extends {} = {}>(data: unknown, hooks: SyncCrawlHook<T, R>[], params: EngineParams<T, R>): void =>
  ReuseContext.crawl(data, hooks, params)

// called only with `circular` (the loop checks `open` first)
const isOpenCycle = <T extends {}, R extends {}>(open: Set<object>, value: object, params: EngineParams<T, R>, context: CrawlContext<T, R>): boolean => {
  if (open.has(value)) {
    if (params.onCycle !== undefined) { params.onCycle(context) }
    return true
  }
  open.add(value)
  return false
}

const asyncHookError = (): TypeError => new TypeError("syncCrawl received an async hook (the hook returned a Promise); use crawl() for async hooks")
