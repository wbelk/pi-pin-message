import { execFile } from "node:child_process";
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { Viewport } from "./views";

const execute = promisify(execFile);
const REQUIRED = ["surface.split", "surface.list", "surface.focus", "surface.close"];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Surface = { id: string; type: string; pane_id: string; initial_command: string | null };
type Target = { workspace_id: string; surface_id: string };
type Reply = Partial<Target> & {
  caller?: Target & { surface_type: string; pane_id: string };
  methods?: string[];
  version?: number;
  surfaces?: Surface[];
  pane_id?: string;
  type?: string;
};
type Control = (command: string, params?: Record<string, unknown>) => Promise<Reply>;
type Warn = (message: string) => void;

function executablePath(name: string) {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES") throw error;
    }
  }
}

function installedClient() {
  const workspace = process.env.CMUX_WORKSPACE_ID;
  const surface = process.env.CMUX_SURFACE_ID;
  if (!workspace || !surface || !UUID.test(workspace) || !UUID.test(surface)) return;
  const cmux = executablePath("cmux");
  const bun = executablePath("bun");
  if (!cmux || !bun) return;
  const call: Control = async (method, params) => {
    const args = params ? ["rpc", method, JSON.stringify(params)] : [method];
    const { stdout } = await execute(cmux, ["--json", "--id-format", "uuids", ...args], {
      timeout: 1200, killSignal: "SIGKILL", encoding: "utf8",
    });
    return JSON.parse(stdout);
  };
  return { workspace, surface, bun, call };
}

type Client = { workspace: string; surface: string; bun: string; call: Control };

function quote(arg: string) {
  if (/[\r\n\0]/.test(arg)) throw new Error("Invalid reader path");
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

async function bounded<T>(promise: Promise<T>, signal: AbortSignal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
  limit.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(limit.reason);
  limit.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([promise, cancelled.promise]);
  } finally {
    limit.removeEventListener("abort", abort);
  }
}

type Event = { workspace?: string; surface?: string; columns?: number; rows?: number; key?: string; ack?: number };

class Pane {
  private target?: Target;
  private socket?: Socket;
  private view?: Viewport;
  private columns = 0;
  private rows = 0;
  private sequence = 0;
  private acknowledge?: () => void;
  private readonly disconnected = new AbortController();
  private closing?: Promise<void>;

  constructor(private client: Client, private warn: Warn, private lifetime: AbortSignal) {}

  get closed() { return this.disconnected.signal.aborted; }

  async launch() {
    const { workspace, surface, bun, call } = this.client;
    const [{ caller }, capabilities] = await Promise.all([call("identify"), call("capabilities")]);
    if (caller?.surface_type !== "terminal" || caller.workspace_id !== workspace || caller.surface_id !== surface ||
        !UUID.test(caller.pane_id) || capabilities.version !== 2 || !REQUIRED.every(m => capabilities.methods?.includes(m))) {
      throw new Error("Incompatible cmux terminal");
    }
    this.lifetime.throwIfAborted();
    // Keep the socket path short enough for macOS. No message data goes to disk.
    const directory = dirname(realpathSync(fileURLToPath(import.meta.url)));
    const executable = [bun, join(directory, "terminal.ts")].map(quote).join(" ");
    const dir = mkdtempSync("/tmp/omp-pin-");
    const path = join(dir, "reader.sock");
    const server = createServer();
    const hello = Promise.withResolvers<Event>();
    const command = `${executable} ${quote(path)}`;
    try {
      server.on("connection", socket => {
        if (this.socket || this.closed) return socket.destroy();
        this.socket = socket;
        server.close();
        const input = createInterface({ input: socket });
        const disconnect = () => { void this.close(); };
        socket.once("close", disconnect);
        input.on("error", disconnect);
        socket.on("error", disconnect);
        input.on("line", line => {
          try {
            const event: Event = JSON.parse(line);
            if (event.surface) hello.resolve(event);
            else this.receive(event);
          } catch {
            this.warn("Invalid pin reader event; closing reader.");
            disconnect();
          }
        });
      });
      const listening = Promise.withResolvers<void>();
      server.on("error", listening.reject);
      server.listen(path, listening.resolve);
      await listening.promise;
      this.lifetime.throwIfAborted();
      let split: Reply;
      try {
        split = await call("surface.split", {
          workspace_id: workspace, surface_id: surface, direction: "right", focus: false,
          initial_command: command, working_directory: directory,
        });
        if (split.workspace_id !== workspace || !split.surface_id || !UUID.test(split.surface_id) ||
            split.surface_id === surface || split.type !== "terminal" || !split.pane_id || split.pane_id === caller.pane_id) {
          throw new Error("Unexpected split target");
        }
        this.target = { workspace_id: workspace, surface_id: split.surface_id };
      } catch (error) {
        // A lost reply is ambiguous. Only the exact one-off launch command proves ownership.
        try {
          const list = await call("surface.list", { workspace_id: workspace });
          const matches = list.surfaces?.filter(s => s.initial_command === command && s.type === "terminal");
          const id = matches?.length === 1 && matches[0]!.id;
          if (list.workspace_id === workspace && id && UUID.test(id) && id !== surface) {
            this.target = { workspace_id: workspace, surface_id: id };
          } else if (matches?.length !== 0) {
            this.warn("Cannot identify the pin reader safely. Check the cmux workspace.");
          }
        } catch {
          this.warn("Could not check for a partially opened pin reader.");
        }
        throw error;
      }
      const first = await bounded(hello.promise, AbortSignal.any([this.lifetime, this.disconnected.signal]));
      if (first.workspace !== workspace || first.surface !== this.target.surface_id) throw new Error("Reader identity mismatch");
      this.resize(first);
    } finally {
      if (server.listening) server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  private resize({ columns, rows }: Event) {
    if (!columns || !rows || !Number.isInteger(columns) || !Number.isInteger(rows) ||
        columns < 1 || rows < 1 || columns > 4096 || rows > 4096) throw new Error("Invalid terminal size");
    this.columns = columns;
    this.rows = rows;
  }

  private receive(event: Event) {
    if (event.ack !== undefined) {
      if (event.ack === this.sequence) this.acknowledge?.();
      return;
    }
    if (event.key === "escape") return void this.close();
    if (event.key) this.view?.scroll(event.key);
    else this.resize(event);
    if (this.view) this.paint();
  }

  private paint() {
    this.lifetime.throwIfAborted();
    const lines = this.view!.render(this.columns, this.rows);
    this.socket!.write(JSON.stringify({ sequence: this.sequence, lines }) + "\n");
  }

  async display(view: Viewport) {
    const signal = AbortSignal.any([this.lifetime, this.disconnected.signal]);
    signal.throwIfAborted();
    const frame = Promise.withResolvers<void>();
    this.acknowledge = frame.resolve;
    this.sequence++;
    this.view = view;
    this.paint();
    await bounded(frame.promise, signal);
    this.acknowledge = undefined;
    signal.throwIfAborted();
    await this.client.call("surface.focus", this.target!);
  }

  close() {
    this.disconnected.abort();
    this.view = undefined;
    this.socket?.destroy();
    if (this.target && !this.closing) this.closing = this.closeSurface(this.target);
    return this.closing;
  }

  private async closeSurface(target: Target) {
    try {
      await this.client.call("surface.close", target);
    } catch {
      // A manual close also ends the connection. Distinguish it from a failed cleanup.
      try {
        const result = await this.client.call("surface.list", { workspace_id: target.workspace_id });
        if (result.surfaces?.every(s => s.id !== target.surface_id)) return;
      } catch {
        this.warn("Lost contact with cmux. Check the pin reader pane.");
        return;
      }
      this.warn("Could not close the pin reader. Close that surface manually.");
    }
  }
}

export class CmuxReader {
  private pane?: Pane;
  private pending?: Promise<boolean>;

  constructor(private warn: Warn, private connect: () => Client | undefined = installedClient) {}

  async show(view: Viewport, signal: AbortSignal) {
    while (this.pending) await this.pending;
    if (signal.aborted) return false;
    this.pending = this.open(view, signal);
    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  private async open(view: Viewport, signal: AbortSignal) {
    try {
      if (!this.pane || this.pane.closed) {
        const client = this.connect();
        if (!client) return false;
        this.pane = new Pane(client, this.warn, signal);
        await this.pane.launch();
      }
      await this.pane.display(view);
      return true;
    } catch {
      await this.pane?.close();
      if (!signal.aborted) this.warn("cmux reader unavailable. Opening fullscreen.");
      return false;
    }
  }

  async close() {
    await this.pane?.close();
    await this.pending;
  }
}
