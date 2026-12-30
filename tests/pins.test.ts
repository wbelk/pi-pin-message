import { expect, test } from "bun:test";
import { history, latestResponse, markdown, parseCommand, Pins, type AppendEntry, type SessionEntry } from "../shared/pins";
import { ompJournal, ompMarkdown } from "../omp/session";
import { piJournal, piNotice } from "../pi/session";

const QUESTION = { type: "message", id: "u", parentId: null, timestamp: "2026-01-01T12:00:00Z",
  message: { role: "user", content: "Original question" } } as const;
const ANSWER = { ...QUESTION, id: "a", parentId: "u",
  message: { role: "assistant", content: [{ type: "text", text: "Original response" }] } } as const;

function session(initial: SessionEntry[] = [QUESTION, ANSWER], journal = ompJournal) {
  const entries = [...initial];
  const state = { id: "current", leaf: entries.at(-1)!.id, owned: false, temp: false, failSave: false, disk: [] as SessionEntry[] };
  const lifetime = new AbortController();
  const manager = {
    getSessionId: () => state.id,
    getEntry: (id: string) => entries.find(e => e.id === id),
    getEntries: () => entries,
    getBranch: () => entries,
    getLeafId: () => state.leaf,
    getSessionFile: () => state.temp ? undefined : "persistent.jsonl",
    isOwnedElsewhere: () => state.owned,
    ensureOnDisk: async () => {
      if (!state.failSave) state.disk = entries.slice();
    },
    flush: async () => {
      if (state.failSave) throw new Error("disk full");
    },
  };
  const append: AppendEntry = (customType, data) => {
    const id = String(entries.length);
    entries.push({ type: "custom", id, timestamp: ANSWER.timestamp, parentId: state.leaf, customType, data });
    state.leaf = id;
    if (journal === piJournal && state.failSave) throw new Error("disk full");
  };
  const load = () => new Pins(manager, journal(append), lifetime.signal);
  return { state, manager, entries, lifetime, load, pins: load() };
}

test("add, rename, remove and re-add persist only metadata and retain creation order", async () => {
  const { entries, pins, load, state } = session();
  await pins.put("a", "  Draft notes  ");
  const [original] = pins.list();
  expect(original!.name).toBe("Draft notes");
  await pins.put("u", "Question");
  await pins.put("a", "Final review notes");
  await pins.put("a", "Final review notes");
  expect(load().list().map(pin => pin.entryId)).toEqual(["u", "a"]);
  expect(entries.slice(2)).toHaveLength(3);
  expect(state.disk.at(-1)).toMatchObject({ data: { op: "put", sessionId: "current", entryId: "a",
    name: "Final review notes", createdAt: original!.createdAt } });
  await pins.remove("a");
  expect(load().list().map(pin => pin.entryId)).toEqual(["u"]);
  await pins.put("a", "Reopened review");
  expect(load().list()[0]!.name).toBe("Reopened review");
  expect(JSON.stringify(state.disk.slice(2))).not.toContain("Original");
  expect(state.disk.slice(0, 2)).toEqual([QUESTION, ANSWER]);
});

test("a blank title cannot create a pin or overwrite an existing one", async () => {
  const { pins, entries } = session();
  await expect(pins.put("u", "")).rejects.toThrow("Pin title is required");
  await expect(pins.put("u", " \t\n\u0000 ")).rejects.toThrow("Pin title is required");
  await pins.put("a", "Review");
  await expect(pins.put("a", "  ")).rejects.toThrow("Pin title is required");
  expect(entries).toHaveLength(3);
  expect(pins.list().map(pin => pin.name)).toEqual(["Review"]);
});

test("a copied journal and unrelated records never import pins into another session", async () => {
  const { state, pins, entries, load } = session();
  await pins.put("a", "Parent");
  entries.push({ ...entries.at(-1)!, customType: "someone.else", data: { sessionId: "fork", op: "put",
    entryId: "u", name: "Other", createdAt: 1 } });
  state.id = "fork";
  const fork = load();
  expect(fork.list()).toEqual([]);
  await fork.put("a", "Fork");
  state.id = "current";
  expect(load().list().map(pin => pin.name)).toEqual(["Parent"]);
});

test("stale, abandoned, branched and conflicting sessions refuse writes before append", async () => {
  const { entries, state, pins, lifetime } = session();
  state.id = "different";
  await expect(pins.put("a", "Review")).rejects.toThrow("changed");
  state.id = "current";
  state.leaf = "u";
  await expect(pins.put("u", "Question")).rejects.toThrow("branch");
  state.leaf = "a";
  state.owned = true;
  await expect(pins.put("a", "Review")).rejects.toThrow("ownership");
  state.owned = false;
  lifetime.abort();
  await expect(pins.put("a", "Review")).rejects.toThrow();
  expect(entries).toEqual([QUESTION, ANSWER]);
});

test("first user pin, temporary session and missing source", async () => {
  const { entries, pins, state } = session([QUESTION]);
  await pins.put("u", "Question");
  expect(state.disk.at(-1)).toMatchObject({ data: { entryId: "u", name: "Question" } });
  entries.shift();
  expect(() => pins.resolve("u")).toThrow("unavailable");
  await pins.remove("u");
  expect(pins.list()).toEqual([]);
  const temp = session();
  temp.state.temp = true;
  await temp.pins.put("a", "Review");
  expect(temp.pins.temporary).toBeTrue();
  expect(temp.pins.list()[0]!.entryId).toBe("a");
  expect(temp.state.disk).toEqual([]);
});

test("omp retries unconfirmed adds, renames and removals without appending duplicates", async () => {
  const { state, entries, load } = session();
  for (const name of ["First", "Renamed", undefined]) {
    const edit = () => name ? load().put("a", name) : load().remove("a");
    const before = load().list().map(pin => pin.name);
    const count = entries.length;
    state.failSave = true;
    await expect(edit()).rejects.toThrow("disk full");
    expect(load().list().map(pin => pin.name)).toEqual(before);
    await expect(load().put("a", " ")).rejects.toThrow("Pin title is required");
    await expect(edit()).rejects.toThrow("disk full");
    state.owned = true;
    await expect(edit()).rejects.toThrow("ownership");
    state.owned = false;
    state.failSave = false;
    await edit();
    expect(entries).toHaveLength(count + 1);
    expect(session(state.disk).pins.list().map(pin => pin.name)).toEqual(name ? [name] : []);
  }
});

test("omp sampling settings don't block edits or conceal a real continuation", async () => {
  const settings = { type: "sampling_change", id: "s", parentId: "a", activeLeafId: "a", timestamp: ANSWER.timestamp };
  const { pins, state, entries } = session([QUESTION, ANSWER, settings]);
  state.leaf = "a";
  await pins.put("a", "Review");
  expect(pins.list()[0]?.name).toBe("Review");
  state.leaf = "a";
  await expect(pins.remove("a")).rejects.toThrow("branch");
  expect(entries.at(-1)?.data).toMatchObject({ op: "put" });
});

test("pre-upgrade omp pins replay without migrating records or leaking into pi", () => {
  const old = { type: "custom", customType: "com.williambelk.omp.message-pins.v1", timestamp: ANSWER.timestamp };
  const put = { op: "put", sessionId: "current", entryId: "a", name: "First", createdAt: 17 };
  const log = [QUESTION, ANSWER,
    { ...old, id: "c1", parentId: "a", data: put },
    { ...old, id: "c2", parentId: "c1", data: { ...put, name: "Second", entryId: "u", createdAt: 18 } },
    { ...old, id: "c3", parentId: "c2", data: { ...put, name: "Renamed" } },
    { ...old, id: "c4", parentId: "c3", data: { op: "remove", sessionId: "current", entryId: "u" } },
  ];
  const { pins, entries } = session(log);
  expect(pins.list()).toEqual([{ ...put, name: "Renamed" }]);
  expect(pins.resolve("a")).toBe(ANSWER);
  expect(entries).toEqual(log);
  expect(session(log, piJournal).pins.list()).toEqual([]);
});

test("pi uses the native journal before the first reply, with no omp writer calls", async () => {
  const { pins, manager, entries, load, state } = session([QUESTION], piJournal);
  state.owned = true;
  await pins.put("u", "Prompt");
  expect(piNotice(manager, "Pinned")).toContain("after the first assistant reply");
  const pin = entries[1]!;
  expect(pin.customType).toBe("com.williambelk.pi.message-pins.v1");
  expect(pin.data).toEqual({ op: "put", sessionId: "current", entryId: "u", name: "Prompt", createdAt: expect.any(Number) });
  expect(state.disk).toEqual([]);
  entries.push({ ...ANSWER, parentId: pin.id });
  state.leaf = "a";
  expect(piNotice(manager, "Pinned")).toBe("Pinned");
  await pins.put("a", "Review");
  expect(load().list().map(p => p.entryId)).toEqual(["a", "u"]);
  expect(markdown(pins.resolve("a"))).toBe("Original response");
  expect(session(entries).pins.list()).toEqual([]);
  state.id = "clone";
  await expect(pins.remove("u")).rejects.toThrow("changed");
  expect(load().list()).toEqual([]);
});

test("pi never confirms or builds on an in-memory append that failed to save", async () => {
  const { state, entries, load } = session([QUESTION, ANSWER], piJournal);
  state.leaf = "u";
  await expect(load().put("u", "Earlier")).rejects.toThrow("branch");
  state.leaf = "a";
  await load().put("u", "Earlier");
  const saved = entries.slice();
  state.failSave = true;
  await expect(load().put("a", "Review")).rejects.toThrow(/disk full.*reopen/);
  state.failSave = false;
  await expect(load().put("a", "Review")).rejects.toThrow("reopen");
  await expect(load().remove("u")).rejects.toThrow("reopen");
  expect(entries).toHaveLength(saved.length + 1);
  expect(load().list().map(pin => pin.name)).toEqual(["Earlier"]);
  const resumed = session(saved, piJournal);
  await resumed.pins.put("a", "Recovered");
  expect(resumed.pins.list().map(pin => pin.name)).toEqual(["Recovered", "Earlier"]);
});

test("commands preserve internal spaces and reject unsupported arguments", () => {
  expect(parseCommand(" add  Review  next steps ")).toEqual({ action: "add", name: "Review  next steps" });
  expect(parseCommand("add").action).toBe("add");
  expect(parseCommand("pick").action).toBe("pick");
  expect(parseCommand("").action).toBe("browse");
  for (const invalid of ["addendum", "pick 3", "delete"]) expect(() => parseCommand(invalid)).toThrow("Usage");
});

test("latest uses the active branch; the picker includes compacted messages and duplicates by ID", () => {
  const tool = { ...ANSWER, id: "t", message: { role: "assistant", content: [{ type: "toolCall" }] } };
  const meta = { id: "c", parentId: "a", timestamp: ANSWER.timestamp };
  const result = { ...meta, id: "r", type: "message", message: { role: "toolResult" } };
  const branch = [QUESTION, ANSWER, { ...meta, type: "compaction" }, tool, result];
  expect(latestResponse(branch)).toBe("a");
  expect(history([...branch, { ...ANSWER, id: "elsewhere" }]).map(e => e.id)).toEqual(["elsewhere", "t", "a", "u"]);
  expect(() => latestResponse([])).toThrow("No recorded");
  expect(() => latestResponse([tool])).toThrow("No recorded");
  const cleared = [QUESTION, ANSWER, { ...meta, type: "reset_boundary" }, tool];
  expect(() => latestResponse(cleared)).toThrow("No recorded");
  expect(history(cleared)).toContain(ANSWER);
  expect(latestResponse([...cleared, { ...ANSWER, id: "new" }])).toBe("new");
  expect(history([])).toEqual([]);
});

test("original visible content retains indentation, masks secrets and excludes control and internal data", () => {
  const project = (message: object) => ompMarkdown({ message } as never);
  expect(project(QUESTION.message)).toBe("Original question");
  const image = { type: "image", data: "secret" } as const;
  expect(markdown({ ...QUESTION, message: { role: "user", content: [{ type: "text", text: "User" }, image] } }))
    .toBe("User\n\n[image]");
  const audit = "## Review\n\n| Qty | Δ |\n|---|---|\n| 1 | 中 |\n\n```ts\n  f();\n```";
  expect(project({ role: "user", richText: ["Title\n", { type: "paste", content: [{ type: "md", data: audit }] },
    { type: "secret", id: "hidden" }, { type: "image", blob: "hidden" }] })).toBe(`Title\n${audit}[secret][image]`);
  expect(project({ role: "assistant", content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: audit },
    { type: "toolCall", arguments: "hidden" }, { type: "text", text: "end\x1b\x07\x9b" }] })).toBe(`${audit}\n\n[Tool call]\n\nend`);
  expect(project({ role: "assistant", content: [{ type: "thinking", thinking: "hidden" }] })).toBe("");
});
