import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { createInterface } from "node:readline";
import { CmuxReader } from "../shared/cmux";

const WORKSPACE = crypto.randomUUID();
const LEFT = crypto.randomUUID();
const RIGHT = crypto.randomUUID();
const NEIGHBOR = crypto.randomUUID();
const CALLER = { workspace_id: WORKSPACE, surface_id: LEFT, pane_id: crypto.randomUUID(), surface_type: "terminal" };
const READER = { workspace_id: WORKSPACE, surface_id: RIGHT, pane_id: crypto.randomUUID(), type: "terminal" };
const METHODS = ["surface.split", "surface.focus", "surface.close", "surface.list"];
const VIEW = { render: (columns: number, rows: number) => [`Private audit ${columns}/${rows}`], scroll: (key: string) => key };

function fixture(failure = "") {
  const lifetime = new AbortController();
  const commands: string[] = [];
  const closed: unknown[] = [];
  const focused: unknown[] = [];
  const warnings: string[] = [];
  const frames: string[][] = [];
  const done = Promise.withResolvers<void>();
  let path = "";
  let socket: Socket;
  async function call(method: string, params: Record<string, unknown> = {}) {
    switch (method) {
      case "identify":
        if (failure === "socket") throw new Error("Permission denied");
        if (failure === "missing") return {};
        return { caller: failure === "wrong" ? { ...CALLER, surface_id: NEIGHBOR } : CALLER };
      case "capabilities": return { version: 2, methods: failure === "old" ? METHODS.slice(1) : METHODS };
      case "surface.split": {
        commands.push(String(params.initial_command));
        path = commands.at(-1)!.split("'").at(-2)!;
        if (failure === "rejected" || failure === "lost") throw new Error("split failed");
        if (failure === "switch") {
          lifetime.abort();
          return READER;
        }
        socket = createConnection(path);
        socket.on("connect", () => {
          socket.write(JSON.stringify({ workspace: WORKSPACE, surface: failure === "mismatch" ? NEIGHBOR : RIGHT,
            columns: 60, rows: 24 }) + "\n");
        });
        createInterface({ input: socket }).on("line", line => {
          const { lines, sequence } = JSON.parse(line);
          frames.push(lines);
          if (failure === "no-ack") return;
          if (failure === "reuse" && sequence === 2) return socket.destroy();
          socket.write('{"ack":');
          socket.write(sequence + "}\n");
        });
        return READER;
      }
      case "surface.list": return { workspace_id: WORKSPACE, surfaces: [
        { id: NEIGHBOR, type: "terminal", pane_id: CALLER.pane_id, initial_command: "other command" },
        { id: RIGHT, type: "terminal", pane_id: READER.pane_id, initial_command: failure === "lost" ? commands[0]! : null },
      ] };
      case "surface.focus": focused.push(params.surface_id); return READER;
      case "surface.close": closed.push(params.surface_id); done.resolve(); return READER;
      default: throw new Error("Unexpected cmux request");
    }
  }
  const reader = new CmuxReader(message => warnings.push(message), () => failure === "absent" ? undefined : {
    workspace: WORKSPACE, surface: LEFT, bun: process.execPath, call,
  });
  return { reader, commands, frames, warnings, focused, closed, done, lifetime,
    show: () => reader.show(VIEW, lifetime.signal),
    input: (line: string) => socket.write(line + "\n"),
    socketExists: () => existsSync(path) };
}

for (const failure of ["absent", "socket", "missing", "wrong", "old"]) {
  test(`unusable cmux (${failure}) requests fullscreen without splitting or taking focus`, async () => {
    const pane = fixture(failure);
    expect(await pane.show()).toBeFalse();
    expect(pane.commands).toEqual([]);
    expect(pane.closed).toEqual([]);
    expect(pane.focused).toEqual([]);
  });
}

for (const failure of ["rejected", "lost", "mismatch", "no-ack", "switch"]) {
  test(`failed startup (${failure}) cleans only a proven reader and releases its endpoint`, async () => {
    const pane = fixture(failure);
    expect(await pane.show()).toBeFalse();
    await pane.reader.close();
    expect(pane.socketExists()).toBeFalse();
    expect(pane.focused).toEqual([]);
    expect(pane.commands).toHaveLength(1);
    expect(pane.closed).toEqual(failure === "rejected" ? [] : [RIGHT]);
    if (failure !== "no-ack") expect(pane.frames).toEqual([]);
    if (failure === "switch") expect(pane.warnings).toEqual([]);
  });
}

test("the same terminal receives a fresh frame, resizes and closes on Escape", async () => {
  const pane = fixture();
  try {
    expect(await pane.show()).toBeTrue();
    pane.input('{"columns":90,"rows":40}');
    const resized = Promise.withResolvers<void>();
    expect(await pane.reader.show({ ...VIEW, render(columns) {
      if (columns === 90) resized.resolve();
      return [`Other pin ${columns}`];
    } }, pane.lifetime.signal)).toBeTrue();
    await resized.promise;
    expect(pane.commands).toHaveLength(1);
    expect(pane.commands[0]).not.toMatch(/Private audit|Other pin/);
    expect(pane.frames[0]).toEqual(["Private audit 60/24"]);
    expect(pane.focused).toEqual([RIGHT, RIGHT]);
    pane.input('{"key":"escape"}');
    await pane.done.promise;
  } finally {
    await pane.reader.close();
  }
  expect(pane.closed).toEqual([RIGHT]);
  expect(pane.warnings).toEqual([]);
});

test("a disconnect during replacement requests fallback, not a second split", async () => {
  const pane = fixture("reuse");
  expect(await pane.show()).toBeTrue();
  expect(await pane.show()).toBeFalse();
  expect(pane.commands).toHaveLength(1);
  expect(pane.closed).toEqual([RIGHT]);
  expect(pane.focused).toEqual([RIGHT]);
});
