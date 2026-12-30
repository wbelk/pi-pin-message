import { expect, test } from "bun:test";
import { choose, type Display, type Screen } from "../shared/views";

// Drive the shared list with terminal cell widths, including a double-width name.
test("the local date and full entry ID survive clipping, resize and keyboard selection", async () => {
  const createdAt = new Date(2024, 1, 29, 23, 59).getTime();
  const pins = ["abc12345", "def67890", "fedcba98"].map(entryId => ({
    entryId, name: "北京 · Architecture review and implementation notes", createdAt,
  }));
  const display: Display = {
    theme: {
      bold: text => "\x1b[1m" + text + "\x1b[22m",
      inverse: text => "\x1b[7m" + text + "\x1b[27m",
      fg: (_, text) => "\x1b[90m" + text + "\x1b[39m",
    },
    visibleWidth: Bun.stringWidth,
    truncate(text, width) {
      while (Bun.stringWidth(text) > width) text = text.slice(0, -1);
      return text;
    },
    format() { throw new Error("The browser must not render a message body"); },
    show<T>(_signal: AbortSignal, create: (done: (result?: T) => void) => Screen) {
      const result = Promise.withResolvers<T | undefined>();
      const screen = create(result.resolve);
      const wide = screen.render(54, 5);
      expect(Bun.stripANSI(wide[1]!)).toMatch(/Date added +Pin name +Entry ID$/);
      expect(Bun.stripANSI(wide[2]!)).toMatch(/^› 2024-02-29  北京.*  abc12345$/);
      expect(wide[2]).toContain("\x1b[90mabc12345");
      expect(Bun.stringWidth(wide[2]!)).toBe(54);
      screen.input("end");
      const narrow = Bun.stripANSI(screen.render(36, 4).join("\n"));
      expect(narrow).toContain("› 2024-02-29  北京");
      expect(narrow).not.toMatch(/Entry ID|fedcba98/);
      expect(Bun.stripANSI(screen.render(90, 4)[2]!)).toEndWith("fedcba98");
      screen.input("enter");
      return result.promise;
    },
  };
  expect(await choose(display, new AbortController().signal, { pins })).toEqual({ index: 2, action: "enter" });
});
