import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getMarkdownTheme, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Markdown, parseKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type * as Command from "../shared/command";
import type * as Pins from "../shared/pins";
import type { Display } from "../shared/views";
import { piJournal, piNotice } from "./session";

function display(ui: ExtensionCommandContext["ui"]): Display {
  return {
    get theme() { return ui.theme; },
    truncate: truncateToWidth,
    visibleWidth,
    format(source, width) {
      return new Markdown(source, 0, 0, getMarkdownTheme()).render(width);
    },
    show(signal, create) {
      signal.throwIfAborted();
      return ui.custom((tui, _theme, _keys, done) => {
        const screen = create(done);
        const cancel = () => done(undefined);
        signal.addEventListener("abort", cancel, { once: true });
        return {
          render(width: number) {
            const height = tui.terminal.rows;
            const lines = screen.render(width, height);
            // pi sizes overlays to their content. Cover the transcript even for short pins.
            while (lines.length < height) lines.push("");
            return lines;
          },
          handleInput(raw: string) {
            const key = parseKey(raw);
            if (!key) return;
            screen.input(key);
            tui.requestRender();
          },
          invalidate() { screen.invalidate?.(); },
          dispose() { signal.removeEventListener("abort", cancel); },
        };
      }, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", margin: 0 } });
    },
  };
}

export default async function register(pi: ExtensionAPI) {
  // pi resolves static imports from the symlink, not the directory it points to.
  const shared = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "../shared");
  const { pinMessage }: typeof Command = await import(join(shared, "command.ts"));
  const { markdown }: typeof Pins = await import(join(shared, "pins.ts"));
  const { command, reset } = pinMessage<ExtensionCommandContext>({
    journal: piJournal(pi.appendEntry), pinNotice: piNotice, markdown, display,
  });
  // pi shuts down the old extension instance on switch, fork, clone and reload.
  pi.on("session_tree", reset);
  pi.on("session_shutdown", reset);
  pi.registerCommand("pin-message", command);
}
