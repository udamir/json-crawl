import { crawl, syncCrawl, type CrawlContext, type CrawlHookResponse, type JsonPath, type SyncCrawlHook, type TraverseParams } from "../src"

// Shared by the tests of the crawl-only options (follow, keys, resolveRules, onCycle, depth, reuseContext): every
// behaviour is checked in every loop: the general sync loop with eager and lazy paths, the dedicated reuseContext loop,
// and the async loop (which runs reuseContext with a fresh lazy context per node).

export type Mode = { name: string, params: TraverseParams<any, any>, async: boolean }

export const MODES: Mode[] = [
  { name: "sync eager", params: {}, async: false },
  { name: "sync lazy", params: { lazyPath: true }, async: false },
  { name: "sync reuse", params: { reuseContext: true }, async: false },
  { name: "async eager", params: {}, async: true },
  { name: "async lazy", params: { lazyPath: true }, async: true },
  { name: "async reuse", params: { reuseContext: true }, async: true },
]

// a snapshot of what a hook sees, taken while it runs (a reused context changes afterwards)
export type Visit = { key: unknown, path: JsonPath, value: unknown, state: unknown, rules: unknown, parent: unknown }
export const snap = (ctx: CrawlContext<any, any>): Visit =>
  ({ key: ctx.key, path: [...ctx.path], value: ctx.value, state: ctx.state, rules: ctx.rules, parent: ctx.parent })

export const run = async (mode: Mode, data: unknown, hooks: SyncCrawlHook<any, any> | SyncCrawlHook<any, any>[], params: TraverseParams<any, any> = {}): Promise<void> => {
  const p = { ...mode.params, ...params }
  if (mode.async) { await crawl(data, hooks, p) } else { syncCrawl(data, hooks, p) }
}

export const visits = async (
  mode: Mode,
  data: unknown,
  respond: (ctx: CrawlContext<any, any>) => CrawlHookResponse<any, any> | void,
  params: TraverseParams<any, any> = {}
): Promise<Visit[]> => {
  const out: Visit[] = []
  await run(mode, data, (ctx) => { out.push(snap(ctx)); return respond(ctx) }, params)
  return out
}

export const paths = (seen: Visit[]): string[] => seen.map((v) => v.path.join("/"))

// holes, empty containers, own __proto__, shared objects, nested arrays, keys that need escaping
export const tricky = (): any => {
  const shared = { s: [1, 2] }
  // oxlint-disable-next-line no-sparse-arrays
  const doc: any = { a: [1, , { b: [[], {}] }], c: { "": { "~/": 1, "x.y": [null] } }, d: null, e: [{ f: 2 }], s1: shared, s2: shared }
  Object.defineProperty(doc.c, "__proto__", { value: { p: 1 }, enumerable: true, configurable: true, writable: true })
  return doc
}

export const deepChain = (levels: number): any => {
  let doc: any = { leaf: true }
  for (let i = 0; i < levels; i++) { doc = { k: doc, n: i } }
  return doc
}
