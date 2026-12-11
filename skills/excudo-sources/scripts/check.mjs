#!/usr/bin/env node
// Usage: node scripts/check.mjs [--source <name>]... [--since <commit>] [--allow-done <words>]... [--only <page>]... [--json]
//        node scripts/check.mjs --self-test       (or --facts <file>: judge given facts)
// Run in the workspace after bringing items in; <commit> is HEAD before the work began. Checks what a
// collection must leave behind: each named source's items were taken in today, no outside item is
// open on two lines of the memo, an item and the tracked items it covers or that cover it share one task line when exactly one task stands for them (only a fresh item apart from exactly one task fails, anything else is a notice), with --since no open task was closed (DONE or canceled) since except
// those the engine settled for a source set to `finished: "settle"` and those the owner said are
// finished (--allow-done with their words), the node rules hold and the memo (with --only, the pages
// given, as `save --only` takes them) and sources.json are saved. Exit 0 when all hold, 1 when one does not, 2 on a usage error.
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const kit = await import(pathToFileURL(kitPath()).href)
const DAY = 86400000

// When the commit was made, in ms.
function committedAt(ws, rev) {
  if (!kit.revisionExists(ws, rev)) throw new kit.UsageError(`${rev} is no commit of this workspace.`)
  const out = spawnSync("git", ["-C", ws.root, "show", "-s", "--format=%cI", rev], { encoding: "utf8" })
  return new Date(out.stdout.trim()).getTime()
}

async function gather(ws, options) {
  const { engine } = kit
  const listed = engine.listSources(ws)
  for (const name of options.source ?? []) if (!listed.some((source) => source.name === name)) throw new kit.UsageError(`No source named ${name}.`)
  // Each outside item's links, then the open task lines that name any of them.
  const state = kit.readSourceState(ws)
  const items = Object.entries(state).flatMap(([source, value]) => Object.entries(value?.items ?? {})
    .map(([id, item]) => ({ source, id, urls: [item.url, ...(item.urls ?? [])].filter(Boolean) })))
  const tasks = engine.openTasksOf(ws)
  const twice = items.map((item) => ({ ...item, lines: tasks.filter((task) => item.urls.some((url) => task.links.includes(kit.normalUrl(url)))) }))
    .filter((item) => item.lines.length > 1).map((item) => `${item.source} ${item.id}: ${item.lines.map((task) => `${task.path}:${task.line}`).join(", ")}`)
  // An item and the tracked items it covers or that cover it are one piece of work: the engine joins
  // their links on one task when exactly one task stands for them (both directions counted together).
  // A fresh item (first seen after the --since commit) whose own line is apart from that one task fails:
  // it is the work's own mistake (an item with a node the owner chose is placed on purpose). Everything else is a notice for the owner: no --since, an item that
  // was there before, or two or more tasks. Tasks are found as the engine finds them (`openTasksOf`).
  const apart = []
  const ambiguous = []
  const since = options.since ? committedAt(ws, options.since) : null
  const tasksOf = (urls) => {
    const set = new Set(urls.map(kit.normalUrl))
    return new Map(tasks.filter((task) => task.links.some((url) => set.has(url))).map((task) => [`${task.path}:${task.line}`, task]))
  }
  for (const [source, value] of Object.entries(state)) {
    if (!listed.some((one) => one.name === source && one.kind === "items" && one.marker !== "")) continue
    for (const [id, item] of Object.entries(value?.items ?? {})) {
      // The one who covers is the subject: a request an issue covers is not asked to join the issue's line.
      if (item.ignored || !item.covers?.length) continue
      const own = tasksOf([item.url, ...(item.urls ?? [])])
      const found = engine.joinTargetsOf(ws, state, { id, covers: item.covers }, [item.url, ...(item.urls ?? [])], source)
      const targets = tasksOf([...found.covered, ...found.covering])
      if (!own.size || !targets.size || [...own.keys()].some((key) => targets.has(key))) continue
      const where = [...new Set([...own.values(), ...targets.values()].map((task) => `${task.path}:${task.line}`))].join(", ")
      const fresh = !item.node && since !== null && new Date(item.firstSeen ?? 0).getTime() > since
      ;(targets.size === 1 && fresh ? apart : ambiguous).push(`${source} ${id}: ${where}`)
    }
  }
  const { issues } = await engine.check(ws)
  return {
    apart,
    ambiguous,
    errors: engine.errorsOf(issues).map((issue) => issue.message),
    unsaved: kit.uncommitted(ws, ["sources.json"], { pages: options.only }),
    twice,
    named: (options.source ?? []).map((name) => ({ name, fetchedAt: listed.find((source) => source.name === name).fetchedAt ?? null })),
    ...(options.since ? { done: closed(ws, options.since) } : {}),
    now: new Date().toISOString(),
  }
}

// The open tasks closed since <commit>, each with whether the engine settles it: its outside items are
// all finished at sources the owner set to settle what they finish.
function closed(ws, since) {
  if (!kit.revisionExists(ws, since)) throw new kit.UsageError(`${since} is no commit of this workspace.`)
  const before = kit.graphAt(ws, since)
  const settled = new Set(kit.engine.settledOn(ws, before).map((item) => kit.untagged(item.text.replace(/^\s*[-*+]\s+\S+\s*/, ""))))
  return kit.closedSince(before, kit.graphNow(ws)).map((task) => ({ ...task, settled: settled.has(kit.untagged(task.text)) }))
}

function evaluate(facts, options) {
  const stale = facts.named.filter((source) => !source.fetchedAt || new Date(facts.now).getTime() - new Date(source.fetchedAt).getTime() > DAY).map((source) => source.name)
  return [
    { id: "collected", ok: !stale.length,
      message: stale.length ? { en: `Not taken in today: ${stale.join(", ")}. Run ingest without --dry-run once the owner agrees.`, ko: `오늘 가져오지 않은 출처가 있습니다: ${stale.join(", ")}. 사용자가 동의하면 --dry-run 없이 ingest를 실행할 것.` }
        : { en: facts.named.length ? "Every named source was taken in today." : "No source named; nothing to compare.", ko: facts.named.length ? "지정한 출처를 오늘 모두 가져왔습니다." : "지정한 출처가 없어서 비교할 것이 없습니다." } },
    { id: "once", ok: !facts.twice.length,
      message: facts.twice.length ? { en: `Outside items open on more than one line: ${facts.twice.slice(0, 5).join("; ")}. Keep one line per item.`, ko: `열린 줄이 둘 이상인 외부 항목이 있습니다: ${facts.twice.slice(0, 5).join("; ")}. 항목마다 한 줄만 둘 것.` }
        : { en: "Each outside item is open on one line at most.", ko: "외부 항목마다 열린 줄이 하나 이하입니다." } },
    { id: "joined", ok: !(facts.apart ?? []).length,
      message: (facts.apart ?? []).length ? { en: `An item and the outside item it covers are open on separate lines: ${facts.apart.slice(0, 5).join("; ")}. Move the item's link onto that task and delete the item's own line.`, ko: `항목과 그 항목이 다루는 외부 항목의 열린 줄이 따로 있습니다: ${facts.apart.slice(0, 5).join("; ")}. 항목의 링크를 그 할 일로 옮기고 항목의 줄은 지울 것.` }
        : (facts.ambiguous ?? []).length ? { en: `Notice: an item's own line stays apart from the task of what it covers (more than one task stands for it, the item is older than --since, no --since was given, or the owner chose its node): ${facts.ambiguous.slice(0, 5).join("; ")}. Leave the lines and ask the owner.`, ko: `알림: 항목의 줄이 다루는 항목의 할 일과 따로 있습니다(그 할 일이 둘 이상이거나, 항목이 --since보다 오래됐거나, --since가 없거나, 사용자가 노드를 정함): ${facts.ambiguous.slice(0, 5).join("; ")}. 줄을 그대로 두고 사용자에게 물을 것.` }
        : { en: "An item and the tracked item it covers share one task.", ko: "항목과 그 항목이 다루는 추적 항목이 한 할 일에 있습니다." } },
    doneCheck(facts.done, options["allow-done"] ?? []),
    { id: "node-rules", ok: !facts.errors.length,
      message: facts.errors.length ? { en: `The node rules fail: ${facts.errors.join(" ")}`, ko: `노드 규칙을 어겼습니다: ${facts.errors.join(" ")}` } : { en: "The node rules hold.", ko: "노드 규칙을 지킵니다." } },
    { id: "saved", ok: facts.unsaved === null || !facts.unsaved.length,
      message: facts.unsaved?.length ? { en: `Not saved: ${facts.unsaved.join(", ")}. Run save.`, ko: `저장하지 않은 변경이 있습니다: ${facts.unsaved.join(", ")}. save를 실행할 것.` }
        : { en: "The memo and sources.json are saved.", ko: "메모와 sources.json을 저장했습니다." } },
  ]
}

// Only the owner decides what is done; the engine settling for a source set to settle is their standing mark.
function doneCheck(done, allowed) {
  if (!done) return { id: "done-by-owner", ok: true,
    message: { en: "Without --since, tasks closed during the work were not compared.", ko: "--since가 없어서 작업 중에 닫은 할 일은 비교하지 않았습니다." } }
  const byHand = done.filter((task) => !task.settled && !kit.allowedDone(task.text, allowed)).map((task) => `${task.file}: ${task.text}`)
  const settled = done.filter((task) => task.settled).length
  return { id: "done-by-owner", ok: !byHand.length,
    message: byHand.length ? { en: `Tasks closed that the engine did not settle and the owner did not call finished: ${byHand.slice(0, 5).join("; ")}. Reopen them; a finished item at a source is a question for the owner.`, ko: `엔진이 정리하지 않았고 사용자가 끝났다고 하지도 않은 할 일을 닫았습니다: ${byHand.slice(0, 5).join("; ")}. 다시 열 것. 출처에서 끝났다는 표시는 사용자에게 물을 거리입니다.` }
      : { en: `No task was closed without the owner's word${settled ? `; the engine settled ${settled}` : ""}.`, ko: `사용자가 끝났다고 하지 않은 할 일을 닫지 않았습니다${settled ? `. 엔진이 정리한 할 일은 ${settled}개입니다` : ""}.` } }
}

await kit.runCheck({
  usage: "Usage: node scripts/check.mjs [--source <name>]... [--since <commit>] [--allow-done <words>]... [--only <page>]... [--json] | --facts <file> | --self-test",
  options: { source: { type: "string", multiple: true }, since: { type: "string" }, "allow-done": { type: "string", multiple: true }, only: { type: "string", multiple: true } },
  gather,
  evaluate,
  cases: new URL("./check.cases.json", import.meta.url),
})

function kitPath() {
  for (const from of [import.meta.url, `${process.env.EXCUDO_ROOT || process.cwd()}/`, `${process.cwd()}/`])
    try { return createRequire(from).resolve("excudo/skill-kit") } catch {}
  console.error("The excudo engine is missing: run npm install in the workspace.")
  process.exit(2)
}
