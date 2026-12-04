import { crawl, syncCrawl, type CrawlContext, type CrawlHookResponse, type CrawlRules, type JsonPath } from "../src"
import { MODES, deepChain, run, tricky, visits } from "./modes.ts"

// Block U: `reuseContext: true`. syncCrawl runs a dedicated loop that reuses one context object; it must visit the same
// nodes with the same values, paths, states and rules as the general loop, in the same order. The contract: a hook
// must not keep the context, values read from it are safe to keep.

describe("U1 reuseContext visits like the general loop", () => {
  const docs: Array<[string, () => unknown]> = [
    ["tricky", tricky], ["deep 300", () => deepChain(300)], ["array root", () => [1, [2, [3, { a: 4 }]]]], ["primitive root", () => "x"],
  ]
  const responders: Array<[string, (ctx: CrawlContext<any, any>) => CrawlHookResponse<any, any> | void]> = [
    ["no response", () => undefined],
    ["state per container", (ctx) => (typeof ctx.value === "object" && ctx.value !== null ? { state: { d: (ctx.state?.d ?? 0) + 1 } } : undefined)],
    ["done below depth 2", (ctx) => (ctx.path.length >= 2 ? { done: true } : undefined)],
    ["value replacement", (ctx) => (ctx.key === "e" || ctx.key === 200 ? { value: { replaced: [1] } } : undefined)],
    ["rules response", (ctx) => (ctx.key === "a" || ctx.key === "k" ? { rules: { "/*": { hit: ctx.path.length } } } : undefined)],
  ]
  for (const [docName, make] of docs) {
    for (const [name, respond] of responders) {
      it(`U1.1 ${docName}, ${name}`, async () => {
        const expected = await visits(MODES[0], make(), respond, { state: {} })
        for (const mode of MODES.slice(1)) { expect(await visits(mode, make(), respond, { state: {} })).toEqual(expected) }
      })
    }
  }

  it("U1.2 path-key rules, function rules, prefix rules and /** resolve the same", async () => {
    const rules = {
      kind: "root",
      "/a": { kind: "a", "/*": ({ key, path }: { key: string | number, path: JsonPath }) => ({ kind: `fn:${key}:${path.join(".")}` }) },
      "/c": { "/**": { kind: "deep" } },
      "/**": { "/x-*": { kind: "ext" } },
    }
    const doc = { a: [1, { x: 1 }], c: { d: { e: 1 } }, "x-y": { "x-z": 1 } }
    const expected = await visits(MODES[0], doc, () => undefined, { rules })
    expect(expected.some((v) => (v.rules as any)?.kind === "fn:1:a.1")).toBe(true)
    for (const mode of MODES.slice(1)) { expect(await visits(mode, doc, () => undefined, { rules })).toEqual(expected) }
  })

  it("U1.3 function rules below the eager path depth read the right path", () => {
    const seen: string[] = []
    const rules: CrawlRules<{ leaf?: boolean }> = { "/**": { "/leaf": ({ path }) => { seen.push(path.join("")); return { leaf: true } } } }
    let leaves = 0
    syncCrawl(deepChain(200), (ctx) => { if ((ctx.rules as any)?.leaf) { leaves++ } }, { rules, reuseContext: true })
    expect(leaves).toBe(1)
    expect(seen).toEqual([`${"k".repeat(200)}leaf`])
  })

  it("U1.4 exit hooks run in the same order, LIFO per node, after the children", async () => {
    const logOf = async (mode: typeof MODES[number]): Promise<string[]> => {
      const log: string[] = []
      await run(mode, tricky(), [
        (ctx) => { const p = ctx.path.join("/"); log.push(`in ${p}`); return { exitHook: () => log.push(`out1 ${p}`) } },
        (ctx) => { const p = ctx.path.join("/"); return { exitHook: () => log.push(`out2 ${p}`) } },
        (ctx) => { const p = ctx.path.join("/"); return { exitHook: () => log.push(`out3 ${p}`) } },
      ])
      return log
    }
    const expected = await logOf(MODES[0])
    for (const mode of MODES.slice(1)) { expect(await logOf(mode)).toEqual(expected) }
  })

  it("U1.5 terminate stops the crawl, with one hook and with several; no exit hook runs after it", async () => {
    for (const mode of MODES) {
      const one = await visits(mode, tricky(), (ctx) => (ctx.key === "c" ? { terminate: true } : undefined))
      expect(one.map((v) => v.key)).toEqual([undefined, "a", 0, 2, "b", 0, 1, "c"])
      const exits: unknown[] = []
      let calls = 0
      await run(mode, tricky(), [
        (ctx) => { const { key } = ctx; return { exitHook: () => exits.push(key) } },
        (ctx) => { calls++; return ctx.key === "c" ? { terminate: true } : undefined },
      ])
      expect(calls).toBe(8)
      expect(exits).toEqual([0, 0, 1, "b", 2, "a"])
    }
  })

  it("U1.6 with several hooks, done stops the remaining hooks of the node and its children", async () => {
    for (const mode of MODES) {
      const second: unknown[] = []
      await run(mode, { a: { b: 1 }, c: 2 }, [
        (ctx) => (ctx.key === "a" ? { done: true } : undefined),
        (ctx) => { second.push(ctx.key) },
      ])
      expect(second).toEqual([undefined, "c"])
    }
  })

  it("U1.12 with several hooks, each one sees the value, state and rules the previous ones returned", async () => {
    const logOf = async (mode: typeof MODES[number]): Promise<unknown[]> => {
      const log: unknown[] = []
      await run(mode, { a: { b: 1 } }, [
        (ctx) => (ctx.key === "a" ? { value: { c: 2 }, state: { s: 1 }, rules: { "/c": { r: 1 } } } : undefined),
        (ctx) => { log.push([ctx.key, ctx.value, ctx.state, ctx.rules]) },
      ], { state: {} })
      return log
    }
    const expected = await logOf(MODES[0])
    expect(expected[1]).toEqual(["a", { c: 2 }, { s: 1 }, { "/c": { r: 1 } }])
    for (const mode of MODES.slice(1)) { expect(await logOf(mode)).toEqual(expected) }
  })

  it("U1.7 circular stops at an ancestor; shared objects are still visited twice", async () => {
    const doc: any = { a: { b: {} } }
    doc.a.b.up = doc.a
    doc.shared = doc.a.b
    for (const mode of MODES) {
      const seen = await visits(mode, doc, () => undefined, { circular: true })
      expect(seen.map((v) => v.path.join("/"))).toEqual(["", "a", "a/b", "a/b/up", "shared", "shared/up", "shared/up/b"])
    }
  })

  it("U1.8 a 5 000-deep chain finishes, reading paths at every node, at some nodes, or at none", () => {
    const doc = deepChain(5_000)
    let max = 0
    syncCrawl(doc, (ctx) => { max = Math.max(max, ctx.path.length) }, { reuseContext: true })
    expect(max).toBe(5_001)
    // a path read at every 100th container is cached on its frame; the nodes below copy it until a deeper read
    const sampled: JsonPath[] = []
    syncCrawl(doc, (ctx) => { if (ctx.key === "n" && (ctx.value as number) % 100 === 0) { sampled.push(ctx.path) } }, { reuseContext: true })
    expect(sampled.length).toBe(50)
    for (const path of sampled) { expect(path).toEqual([...Array.from({ length: path.length - 1 }, () => "k"), "n"]) }
    let nodes = 0
    syncCrawl(doc, () => { nodes++ }, { reuseContext: true })
    expect(nodes).toBe(10_002)
  })

  it("U1.9 a hook that throws ends the crawl; the next crawl starts fresh", () => {
    expect(() => syncCrawl({ a: { b: 1 } }, (ctx) => { if (ctx.key === "b") { throw new Error("boom") } }, { reuseContext: true })).toThrow("boom")
    const keys: unknown[] = []
    syncCrawl({ x: 1 }, (ctx) => { keys.push(ctx.key) }, { reuseContext: true })
    expect(keys).toEqual([undefined, "x"])
  })

  it("U1.10 an async hook throws a TypeError, with one hook and with several", () => {
    const asyncHook = async (): Promise<void> => {}
    expect(() => syncCrawl({ a: 1 }, asyncHook as never, { reuseContext: true })).toThrow(TypeError)
    expect(() => syncCrawl({ a: 1 }, [() => undefined, asyncHook as never], { reuseContext: true })).toThrow(TypeError)
  })

  it("U1.11 non-function entries of a hook array are skipped; no hook visits nothing", () => {
    const keys: unknown[] = []
    syncCrawl({ a: 1 }, [undefined as never, (ctx) => { keys.push(ctx.key) }, null as never], { reuseContext: true })
    expect(keys).toEqual([undefined, "a"])
    expect(() => syncCrawl({ a: 1 }, [], { reuseContext: true })).not.toThrow()
  })
})

describe("U2 the reuseContext contract", () => {
  it("U2.1 syncCrawl hands every node the same context object; the general loop and crawl hand out fresh ones", async () => {
    const contexts = new Set<object>()
    syncCrawl({ a: { b: 1 } }, (ctx) => { contexts.add(ctx) }, { reuseContext: true })
    expect(contexts.size).toBe(1)
    contexts.clear()
    await crawl({ a: { b: 1 } }, (ctx) => { contexts.add(ctx) }, { reuseContext: true })
    expect(contexts.size).toBe(3)
  })

  it("U2.2 a context kept past its hook shows a later node: copy what you need while the hook runs", () => {
    const kept: CrawlContext<{}, {}>[] = []
    const copied: Array<[unknown, unknown]> = []
    syncCrawl({ a: 1, b: 2 }, (ctx) => {
      kept.push(ctx)
      copied.push([ctx.key, ctx.value])
    }, { reuseContext: true })
    expect(copied).toEqual([[undefined, { a: 1, b: 2 }], ["a", 1], ["b", 2]])
    // every entry is the same object, left at the last node
    expect(kept.map((ctx) => ctx.key)).toEqual(["b", "b", "b"])
  })

  it("U2.3 an exit hook must capture what it needs; ctx.path read during the hook is safe to keep", () => {
    const exits: Array<[unknown, JsonPath, unknown]> = []
    syncCrawl({ a: { b: 1 }, c: 2 }, (ctx) => {
      const { key } = ctx
      const path = ctx.path
      return { exitHook: () => exits.push([key, path, ctx.key]) }
    }, { reuseContext: true })
    // key and path were captured; ctx.key is whatever node the shared context is at when the exit hook runs
    expect(exits.map(([key, path]) => [key, path])).toEqual([["b", ["a", "b"]], ["a", ["a"]], ["c", ["c"]], [undefined, []]])
    expect(exits.map(([, , now]) => now)).toEqual(["b", "b", "c", "c"])
  })

  it("U2.4 a crawl inside a hook gets its own context; the outer context is unchanged after it", () => {
    const outer: Array<[unknown, unknown]> = []
    const inner: unknown[] = []
    syncCrawl({ a: { x: 1 }, b: 2 }, (ctx) => {
      if (ctx.key === "a") {
        syncCrawl(ctx.value, (c) => { inner.push(c.key); expect(c).not.toBe(ctx) }, { reuseContext: true })
      }
      outer.push([ctx.key, ctx.path.join("/")])
    }, { reuseContext: true })
    expect(inner).toEqual([undefined, "x"])
    expect(outer).toEqual([[undefined, ""], ["a", "a"], ["x", "a/x"], ["b", "b"]])
  })

  it("U2.5 path, parent and depth are prototype accessors: spreading a context leaves them out", () => {
    const parents: unknown[] = []
    syncCrawl({ a: [1] }, (ctx) => {
      expect(Object.keys(ctx)).toEqual(["value", "key", "state", "rules"])
      expect({ ...ctx }).not.toHaveProperty("path")
      expect(ctx.depth).toBe(ctx.path.length)
      parents.push(ctx.parent)
    }, { reuseContext: true, state: {} })
    expect(parents).toEqual([undefined, { a: [1] }, [1]])
  })

  it("U2.6 every read of ctx.path at one node returns the same array, and the array is never changed afterwards", () => {
    const kept: JsonPath[] = []
    syncCrawl({ a: { b: { c: 1 } } }, (ctx) => {
      const path = ctx.path
      expect(ctx.path).toBe(path)
      kept.push(path)
    }, { reuseContext: true })
    expect(kept).toEqual([[], ["a"], ["a", "b"], ["a", "b", "c"]])
  })

  it("U2.7 assigning state or rules on the context is what the children get, as in the general loop", async () => {
    for (const mode of MODES) {
      const seen = await visits(mode, { a: { b: 1 } }, (ctx) => { if (ctx.key === "a") { ctx.state = { mine: true } } }, { state: {} })
      expect(seen.map((v) => v.state)).toEqual([{}, {}, { mine: true }])
    }
  })
})
