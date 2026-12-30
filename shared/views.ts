import { messageLabel, singleLine, type Message, type Pin } from "./pins";

export interface Screen {
  render(width: number, rows: number): string[];
  input(key: string): void;
  invalidate?(): void;
}

export interface Display {
  readonly theme: {
    bold(text: string): string;
    inverse(text: string): string;
    fg(color: "muted", text: string): string;
  };
  visibleWidth(text: string): number;
  truncate(text: string, width: number): string;
  format(source: string, width: number): readonly string[];
  show<T>(signal: AbortSignal, create: (done: (result?: T) => void) => Screen): Promise<T | undefined>;
}

type Choice = { index: number; action: "enter" | "d" | "r" };

type Items = { pins: Pin[] } | { messages: Message[]; markdown(entry: Message): string };

function localDate(createdAt: number) {
  const date = new Date(createdAt);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function pinRow(ui: Display, width: number, showId: boolean, pin?: Pin) {
  const date = width >= 22 ? `${pin ? localDate(pin.createdAt) : "Date added"}  ` : "";
  const name = pin ? singleLine(pin.name) : "Pin name";
  const left = date + name;
  if (!showId) return ui.truncate(left, width);

  const id = pin ? singleLine(pin.entryId) : "Entry ID";
  const space = width - ui.visibleWidth(id);
  const text = ui.truncate(left, space - 2);
  return text + " ".repeat(space - ui.visibleWidth(text)) + ui.theme.fg("muted", id);
}

export function choose(ui: Display, signal: AbortSignal, items: Items, start = 0) {
  const { truncate } = ui;
  const picking = "messages" in items;
  const count = picking ? items.messages.length : items.pins.length;
  const idWidth = picking ? 0 : items.pins.reduce((max, pin) => Math.max(max, ui.visibleWidth(pin.entryId)), 8);
  return ui.show<Choice>(signal, done => {
    let height = 1;
    let selected = Math.max(0, Math.min(start, count - 1));
    const title = picking ? "Pin a message" : "Pinned messages";
    const hints = picking ? "↑↓ move   Enter set title   Esc cancel" : "↑↓ move   Enter open   r rename   d remove   Esc close";
    return {
      render(width, rows) {
        const { theme } = ui;
        const heading = !picking && count > 0 && rows >= 4;
        height = Math.max(1, rows - (heading ? 3 : 2));
        const first = Math.max(0, Math.min(selected - Math.floor(height / 2), count - height));
        const lines: string[] = [];
        if (rows > 1) lines.push(theme.bold(truncate(`${title}   ${count ? selected + 1 : 0}/${count}`, width)));
        if (!count) lines.push(truncate("No pins. Use /pin-message add or /pin-message pick.", width));
        const available = Math.max(0, width - 2);
        // Leave room for the date, two gaps and at least 24 cells of pin name.
        const showId = available >= 10 + 4 + 24 + idWidth;
        if (heading) lines.push(theme.bold("  " + pinRow(ui, available, showId)));
        for (let i = first; i < Math.min(count, first + height); i++) {
          let label: string;
          if (picking) {
            const entry = items.messages[i]!;
            const preview = singleLine(items.markdown(entry).slice(0, 160));
            label = truncate(`${singleLine(entry.id)}  ${messageLabel(entry)}  ${preview || "No readable text"}`, available);
          } else {
            label = pinRow(ui, available, showId, items.pins[i]);
          }
          const text = (i === selected ? "› " : "  ") + label;
          lines.push(i === selected ? theme.inverse(text) : text);
        }
        if (rows >= 3) lines.push(truncate(count ? hints : "Esc close", width));
        return lines;
      },
      input(key) {
        if (key === "escape" || key === "ctrl+c") return done();
        if (!count) return;
        if (key === "enter" || (!picking && (key === "r" || key === "d"))) {
          return done({ index: selected, action: key });
        }
        selected = move(key, selected, height, count - 1);
      },
    };
  });
}

function move(key: string, at: number, page: number, last: number) {
  switch (key) {
    case "home": return 0;
    case "end": return last;
    case "up": return Math.max(0, at - 1);
    case "down": return Math.min(last, at + 1);
    case "pageUp": return Math.max(0, at - page);
    case "pageDown": return Math.min(last, at + page);
    default: return Math.min(last, at);
  }
}

export interface Viewport {
  scroll(key: string): void;
  render(columns: number, rows: number): string[];
}

export function viewport(ui: Display, title: string, source: string) {
  const heading = singleLine(title);
  let theme = ui.theme;
  let width = 0;
  let height = 1;
  let lines: readonly string[] = [];
  let offset = 0;
  return {
    invalidate() { width = 0; },
    scroll(key: string) {
      offset = move(key, offset, height, Math.max(0, lines.length - height));
    },
    render(columns: number, rows: number) {
      height = Math.max(1, rows - 2);
      if (width !== columns || theme !== ui.theme) {
        theme = ui.theme;
        lines = ui.format(source, columns);
        width = columns;
      }
      offset = Math.min(Math.max(0, lines.length - height), offset);
      const end = Math.min(offset + height, lines.length);
      const page = lines.slice(offset, end);
      if (rows >= 2) page.unshift(theme.bold(ui.truncate(heading, columns)));
      if (rows >= 3) page.push(ui.truncate(`${end}/${lines.length}   Esc close   ↑↓ scroll   PgUp/PgDn   Home/End`, columns));
      return page;
    },
  };
}

export function fullscreen(ui: Display, signal: AbortSignal, paint: Viewport & { invalidate(): void }) {
  return ui.show<void>(signal, done => ({
    render: paint.render,
    invalidate: paint.invalidate,
    input(key) {
      if (key === "escape" || key === "ctrl+c") done();
      else paint.scroll(key);
    },
  }));
}
