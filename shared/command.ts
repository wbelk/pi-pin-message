import { CmuxReader } from "./cmux";
import { history, latestResponse, parseCommand, Pins, singleLine, type Journal, type Message, type Session } from "./pins";
import { choose, fullscreen, viewport, type Display } from "./views";

interface Context {
  mode: string;
  hasUI: boolean;
  sessionManager: Session;
  ui: {
    notify(message: string, type: "info" | "warning" | "error"): void;
    input(title: string, placeholder: string, options: { signal: AbortSignal }): Promise<string | undefined>;
  };
}

interface Host<C extends Context> {
  journal: Journal;
  display(ui: C["ui"]): Display;
  markdown(entry: Message): string;
  pinNotice?(session: Session, status: string): string;
}

export function pinMessage<C extends Context>(host: Host<C>) {
  let lifetime = new AbortController();
  let reader: CmuxReader | undefined;

  async function reset() {
    lifetime.abort();
    lifetime = new AbortController();
    const previous = reader;
    reader = undefined;
    await previous?.close();
  }

  async function run(args: string, ctx: C, signal: AbortSignal) {
    const { ui, sessionManager } = ctx;
    const command = parseCommand(args);
    const pins = new Pins(sessionManager, host.journal, signal);
    const display = host.display(ui);
    if (command.action !== "browse") {
      let id: string;
      if (command.action === "pick") {
        const messages = history(sessionManager.getEntries());
        if (!messages.length) return ui.notify("No messages to pin yet.", "info");
        const choice = await choose(display, signal, { messages, markdown: host.markdown });
        if (!choice) return;
        id = messages[choice.index]!.id;
      } else {
        id = latestResponse(sessionManager.getBranch());
      }
      const supplied = command.action === "add" ? command.name : undefined;
      const title = supplied ?? await ui.input("Pin title", "Required", { signal });
      if (title === undefined) return;
      const changed = await pins.put(id, title);
      const status = changed ? "Message pinned." : "Message already pinned.";
      const notice = pins.temporary
        ? `${status} Temporary session: not saved after exit.`
        : host.pinNotice?.(sessionManager, status) ?? status;
      ui.notify(notice, "info");
      return;
    }

    let selected = 0;
    let selectedId: string | undefined;
    while (!signal.aborted) {
      const list = pins.list();
      if (selectedId) {
        const position = list.findIndex(pin => pin.entryId === selectedId);
        if (position >= 0) selected = position;
      }
      const choice = await choose(display, signal, { pins: list }, selected);
      if (!choice) return;
      pins.check();
      selected = choice.index;
      const pin = list[selected]!;
      selectedId = pin.entryId;
      if (choice.action === "d") {
        await pins.remove(pin.entryId);
      } else if (choice.action === "r") {
        const name = await ui.input("Rename pin", singleLine(pin.name), { signal });
        if (name?.trim()) await pins.put(pin.entryId, name);
      } else {
        const source = host.markdown(pins.resolve(pin.entryId));
        const paint = viewport(display, pin.name, /\S/.test(source) ? source : "No readable text in this message.");
        reader ??= new CmuxReader(message => ui.notify(message, "warning"));
        const opened = await reader.show(paint, signal);
        pins.check();
        if (!opened) await fullscreen(display, signal, paint);
        return;
      }
    }
  }

  const command = {
    description: "Browse message pins · add [title] for the latest reply · pick to select and title a message",
    async handler(args: string, ctx: C) {
      if (ctx.mode !== "tui" || !ctx.hasUI) throw new Error("Message pins require an interactive terminal.");
      const { signal } = lifetime;
      try {
        await run(args, ctx, signal);
      } catch (error) {
        if (!signal.aborted) ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
      }
    },
  };
  return { command, reset };
}
