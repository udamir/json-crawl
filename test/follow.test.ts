import { clone, syncClone, syncCrawl, transform, type CrawlFollow, type CrawlRules, type JsonPath } from "../src"
import { MODES, deepChain, paths, run, visits } from "./modes.ts"

// Block F: `follow`. A hook returns `{ follow: { parent, key, path } }` and the crawler visits `parent[key]` right after
// the current node, before the current node's children, at the written path `path`, with the follow's state and rules.

type Doc = Record<string, any>
const doc = (): Doc => ({
  paths: { "/a": { get: { schema: { $ref: "#/components/schemas/A" } } } },
  components: {
    schemas: {
      A: { type: "object", properties: { self: { $ref: "#/components/schemas/A" }, b: { $ref: "#/components/schemas/B" } } },
      B: { type: "string" },
    },
  },
})

const isRef = (v: unknown): v is { $ref: string } => typeof v === "object" && v !== null && typeof (v as any).$ref === "string"

// the target of a local JSON pointer as a follow (parent, key, path), or undefined for an external or unresolved one
const resolve = (root: Doc, ref: string): { parent: object, key: string, path: string[] } | undefined => {
  if (!ref.startsWith("#/")) { return }
  const path = ref.slice(2).split("/")
  let parent: any = root
  for (const k of path.slice(0, -1)) {
    parent = parent?.[k]
    if (typeof parent !== "object" || parent === null) { return }
  }
  return { parent, key: path[path.length - 1], path }
}

describe("F1 follow visits the target where it is written", () => {
  it("F1.1 right after the site, before the site's children, with paths below the written path", async () => {
    for (const mode of MODES) {
      const root = doc()
      const seen: string[] = []
      await run(mode, root.paths, (ctx) => {
        seen.push(`${ctx.path.join("/")}${ctx.state.via ? ` via ${ctx.state.via}` : ""}`)
        if (isRef(ctx.value) && !ctx.state.via) {
          return { follow: { ...resolve(root, ctx.value.$ref)!, state: { via: ctx.path.join("/") } } }
        }
        if (isRef(ctx.value)) { return { done: true } }
      }, { state: {} })
      expect(seen).toEqual([
        "",
        "/a", "/a/get", "/a/get/schema",
        "components/schemas/A via /a/get/schema",
        "components/schemas/A/type via /a/get/schema", "components/schemas/A/properties via /a/get/schema",
        "components/schemas/A/properties/self via /a/get/schema", "components/schemas/A/properties/b via /a/get/schema",
        "/a/get/schema/$ref",
      ])
    }
  })

  it("F1.2 the target's key, value, parent and depth are those of the written node", async () => {
    for (const mode of MODES) {
      const root = doc()
      const seen = await visits(mode, root.paths["/a"].get.schema, (ctx) =>
        ctx.path.length === 0 ? { follow: resolve(root, "#/components/schemas/B"), done: true } : undefined)
      expect(seen.map((v) => [v.key, v.path, v.value, v.parent])).toEqual([
        [undefined, [], root.paths["/a"].get.schema, undefined],
        ["B", ["components", "schemas", "B"], { type: "string" }, root.components.schemas],
        ["type", ["components", "schemas", "B", "type"], "string", root.components.schemas.B],
      ])
    }
  })

  it("F1.3 the follow's state and rules apply to the target; without state, the state the node's children get", async () => {
    for (const mode of MODES) {
      const root = { site: { $ref: "#/t" }, t: { x: 1 } }
      const target = { parent: root, key: "t", path: ["t"] }
      const rules = { name: "target", "/x": { name: "x" } } as CrawlRules<{ name?: string }>
      const withRules = await visits(mode, root.site, (ctx) =>
        ctx.path.length === 0 ? { state: { s: "child" }, follow: { ...target, rules }, done: true } : undefined, { state: { s: "root" } })
      expect(withRules.map((v) => [v.path.join("/"), v.state, (v.rules as any)?.name])).toEqual([
        ["", { s: "root" }, undefined], ["t", { s: "child" }, "target"], ["t/x", { s: "child" }, "x"],
      ])
      const withState = await visits(mode, root.site, (ctx) =>
        ctx.path.length === 0 ? { state: { s: "child" }, follow: { ...target, state: { s: "own" } } } : undefined, { state: { s: "root" }, rules: { "/*": { r: 1 } } })
      expect(withState.map((v) => [v.path.join("/"), v.state, v.rules])).toEqual([
        ["", { s: "root" }, { "/*": { r: 1 } }], ["t", { s: "own" }, undefined], ["t/x", { s: "own" }, undefined], ["$ref", { s: "child" }, { r: 1 }],
      ])
    }
  })

  it("F1.4 the node's exit hooks run after the target's subtree, whether or not the node is descended", async () => {
    for (const mode of MODES) {
      const root = { site: { $ref: "#/t", x: 1 }, t: { y: 1 } }
      for (const done of [true, false]) {
        const log: string[] = []
        await run(mode, root.site, (ctx) => {
          const p = ctx.path.join("/")
          log.push(`in ${p}`)
          if (ctx.path.length === 0) { return { follow: { parent: root, key: "t", path: ["t"] }, done, exitHook: () => log.push(`out ${p}`) } }
          return { exitHook: () => log.push(`out ${p}`) }
        })
        expect(log).toEqual(done
          ? ["in ", "in t", "in t/y", "out t/y", "out t", "out "]
          : ["in ", "in t", "in t/y", "out t/y", "out t", "in $ref", "out $ref", "in x", "out x", "out "])
      }
    }
  })

  it("F1.5 a follow from a primitive node, from the root, and from a node whose hook terminated", async () => {
    for (const mode of MODES) {
      const root = { a: { b: 1 } }
      const seen = await visits(mode, "primitive", (ctx) => (ctx.path.length === 0 ? { follow: { parent: root, key: "a", path: ["a"] } } : undefined))
      expect(paths(seen)).toEqual(["", "a", "a/b"])
      const stopped = await visits(mode, { x: 1 }, (ctx) => (ctx.key === "x" ? { follow: { parent: root, key: "a", path: ["a"] }, terminate: true } : undefined))
      expect(paths(stopped)).toEqual(["", "x"])
    }
  })

  it("F1.6 written paths deeper than the eager path depth are right below a follow target", async () => {
    for (const mode of MODES) {
      const chain = deepChain(200)
      const root = { site: 1, chain }
      const path = Array.from({ length: 150 }, () => "k")
      let parent: any = chain
      for (let i = 0; i < 149; i++) { parent = parent.k }
      let deepest: JsonPath = []
      let checked = 0
      await run(mode, root.site, (ctx) => {
        if (ctx.path.length > deepest.length) { deepest = [...ctx.path] }
        if (ctx.key === "n" && (ctx.value as number) % 10 === 0) {
          checked++
          expect(ctx.path.length).toBe(201 - (ctx.value as number))
        }
        if (ctx.path.length === 0) { return { follow: { parent, key: "k", path: ["chain", ...path] } } }
      })
      expect(deepest).toEqual(["chain", ...Array.from({ length: 200 }, () => "k"), "leaf"])
      expect(checked).toBe(5)
    }
  })

  it("F1.7 the last follow of a node wins when several hooks return one", async () => {
    for (const mode of MODES) {
      const root = { a: 1, b: 2 }
      const log: string[] = []
      await run(mode, "x", [
        (ctx) => (ctx.path.length === 0 ? { follow: { parent: root, key: "a", path: ["a"] } } : undefined),
        (ctx) => { log.push(ctx.path.join("/")); return ctx.path.length === 0 ? { follow: { parent: root, key: "b", path: ["b"] } } : undefined },
      ])
      expect(log).toEqual(["", "b"])
    }
  })

  it("F1.8 an async hook can return a follow", async () => {
    for (const mode of MODES.filter((m) => m.async)) {
      const root = { a: { b: 1 } }
      const log: string[] = []
      await run(mode, { x: 1 }, (async (ctx: any) => {
        log.push(ctx.path.join("/"))
        if (ctx.key === "x") { return { follow: { parent: root, key: "a", path: ["a"] }, keys: [] } }
      }) as never)
      expect(log).toEqual(["", "x", "a", "a/b"])
    }
  })
})

describe("F2 follow memo", () => {
  it("F2.1 a (target, memo) pair is followed once per crawl; repeats call onFollowSkip", async () => {
    for (const mode of MODES) {
      const target = { v: 1 }
      const root = { t: target, sites: [1, 2, 3, 4] }
      const visitsOfTarget: unknown[] = []
      const skipped: unknown[] = []
      await run(mode, root.sites, (ctx) => {
        if (ctx.path.join("/") === "t") { visitsOfTarget.push(ctx.state) }
        if (typeof ctx.value === "number" && ctx.path.length === 1 && ctx.state === undefined) {
          const kind = ctx.value === 3 ? "k2" : ctx.value === 4 ? "k3" : "k1"
          return { follow: { parent: root, key: "t", path: ["t"], state: kind, memo: kind } }
        }
      }, { onFollowSkip: (f: CrawlFollow<any, any>) => { skipped.push(f.memo) } })
      expect(visitsOfTarget).toEqual(["k1", "k2", "k3"])
      expect(skipped).toEqual(["k1"])
      // the memo is per crawl
      const again: unknown[] = []
      await run(mode, [1], (ctx) => {
        if (ctx.path.join("/") === "t") { again.push(ctx.state) }
        if (ctx.key === 0) { return { follow: { parent: root, key: "t", path: ["t"], state: "k1", memo: "k1" } } }
      })
      expect(again).toEqual(["k1"])
    }
  })

  it("F2.2 a skipped follow still runs the node's exit hooks; without onFollowSkip it is skipped silently", async () => {
    for (const mode of MODES) {
      const root = { t: { v: 1 } }
      const log: string[] = []
      await run(mode, [1, 2], (ctx) => {
        log.push(ctx.path.join("/"))
        if (ctx.path.length === 1 && ctx.path[0] !== "t") {
          const { key } = ctx
          return { follow: { parent: root, key: "t", path: ["t"], memo: true }, exitHook: () => log.push(`out ${key}`) }
        }
      })
      expect(log).toEqual(["", "0", "t", "t/v", "out 0", "1", "out 1"])
    }
  })

  it("F2.3 a primitive target is not memoized: it is visited every time", async () => {
    for (const mode of MODES) {
      const root = { t: "text" }
      let count = 0
      await run(mode, [1, 2], (ctx) => {
        if (ctx.key === "t") { count++ }
        if (ctx.path.length === 1 && ctx.key !== "t") { return { follow: { parent: root, key: "t", path: ["t"], memo: 1 } } }
      })
      expect(count).toBe(2)
    }
  })
})

describe("F3 cycles through references", () => {
  it("F3.1 cyclic references end with a memo", async () => {
    for (const mode of MODES) {
      const root = doc()
      const seen: string[] = []
      await run(mode, root.paths, (ctx) => {
        seen.push(ctx.path.join("/"))
        if (isRef(ctx.value)) { return { follow: { ...resolve(root, ctx.value.$ref)!, memo: 1 }, done: true } }
      })
      expect(seen).toEqual([
        "", "/a", "/a/get", "/a/get/schema",
        "components/schemas/A", "components/schemas/A/type", "components/schemas/A/properties",
        "components/schemas/A/properties/self", "components/schemas/A/properties/b",
        "components/schemas/B", "components/schemas/B/type",
      ])
    }
  })

  it("F3.2 without a memo, circular: true cuts a target that is one of its own ancestors, and onCycle reports it", async () => {
    for (const mode of MODES) {
      const a: any = { name: "a" }
      a.self = a
      const root = { defs: { a } }
      const seen: string[] = []
      const cycles: string[] = []
      await run(mode, { site: 1 }, (ctx) => {
        seen.push(ctx.path.join("/"))
        if (ctx.key === "site") { return { follow: { parent: root.defs, key: "a", path: ["defs", "a"] } } }
      }, { circular: true, onCycle: (ctx) => { cycles.push(ctx.path.join("/")) } })
      expect(seen).toEqual(["", "site", "defs/a", "defs/a/name", "defs/a/self"])
      expect(cycles).toEqual(["defs/a/self"])
    }
  })

  it("F3.3 a follow frame does not take its parent out of the cycle guard", async () => {
    // the follow's parent is an open ancestor (the root); closing the follow frame must not let the root be re-entered
    for (const mode of MODES) {
      const root: any = { a: { b: 1 } }
      root.a.up = root
      const seen: string[] = []
      await run(mode, root, (ctx) => {
        seen.push(ctx.path.join("/"))
        if (ctx.key === "b") { return { follow: { parent: root, key: "a", path: ["a"] } } }
      }, { circular: true })
      // the target (root.a) is an open ancestor: visited, not descended; then a/up (the root) is still cut
      expect(seen).toEqual(["", "a", "a/b", "a", "a/up"])
    }
  })

  it("F3.4 a hook-side memo works as well, and the hook can tell a cut from a visit", async () => {
    for (const mode of MODES) {
      const root = doc()
      const done = new Set<object>()
      const seen: string[] = []
      await run(mode, root.paths, (ctx) => {
        seen.push(ctx.path.join("/"))
        if (!isRef(ctx.value)) { return }
        const target = resolve(root, ctx.value.$ref)!
        const value = (target.parent as Doc)[target.key]
        if (done.has(value)) { return { done: true } }
        done.add(value)
        return { follow: target, done: true }
      })
      expect(seen.filter((p) => p.startsWith("components")).length).toBe(7)
    }
  })
})

describe("F4 unresolved, external and invalid references", () => {
  it("F4.1 a hook that does not follow an external or unresolved reference leaves the crawl as it is", async () => {
    for (const mode of MODES) {
      const root = { a: { $ref: "other.yaml#/X" }, b: { $ref: "#/missing/X" } }
      const seen = await visits(mode, root, (ctx) => {
        if (!isRef(ctx.value)) { return }
        const target = resolve(root, ctx.value.$ref)
        return target ? { follow: target } : undefined
      })
      expect(paths(seen)).toEqual(["", "a", "a/$ref", "b", "b/$ref"])
    }
  })

  it("F4.2 a follow to a key the parent does not have visits `undefined` at that path", async () => {
    for (const mode of MODES) {
      const root = { defs: {} as Record<string, unknown> }
      const seen = await visits(mode, "x", (ctx) => (ctx.path.length === 0 ? { follow: { parent: root.defs, key: "gone", path: ["defs", "gone"] } } : undefined))
      expect(seen.map((v) => [v.path.join("/"), v.value])).toEqual([["", "x"], ["defs/gone", undefined]])
    }
  })

  it("F4.3 a follow without a parent object, or whose path does not end with its key, throws a TypeError", async () => {
    for (const mode of MODES) {
      const invalid = [{ parent: null, key: "a", path: ["a"] }, { parent: {}, key: "a", path: [] }, { parent: {}, key: "a" }, { parent: {}, key: "a", path: ["b"] }]
      for (const follow of invalid) {
        const attempt = run(mode, 1, () => ({ follow: follow as never }))
        await expect(attempt).rejects.toThrow(TypeError)
      }
    }
  })

  it("F4.4 the last path segment may be the key as a string (a JSON pointer segment); the node gets the key", async () => {
    for (const mode of MODES) {
      const root = { list: ["a", "b"] }
      const seen = await visits(mode, 1, (ctx) => (ctx.path.length === 0 ? { follow: { parent: root.list, key: 1, path: ["list", "1"] } } : undefined))
      expect(seen.map((v) => [v.key, v.path])).toEqual([[undefined, []], [1, ["list", 1]]])
    }
  })

  it("F4.5 clone and transform reject a follow: they write every node at its key", async () => {
    const root = { a: { b: 1 } }
    const follow = { parent: root, key: "a", path: ["a"] }
    expect(() => syncClone({ x: 1 }, () => ({ follow }))).toThrow(TypeError)
    await expect(clone({ x: 1 }, () => ({ follow }))).rejects.toThrow(TypeError)
    await expect(transform({ x: 1 }, () => ({ follow }))).rejects.toThrow(TypeError)
  })

  it("F4.6 a follow to the same object again without memo and circular is visited again (the hook decides)", () => {
    const root = { t: { v: 1 } }
    let visitsOfT = 0
    syncCrawl([1, 2, 3], (ctx) => {
      if (ctx.key === "t") { visitsOfT++ }
      if (typeof ctx.key === "number") { return { follow: { parent: root, key: "t", path: ["t"] } } }
    })
    expect(visitsOfT).toBe(3)
  })
})
