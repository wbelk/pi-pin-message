import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import { renderMarkdownFrame } from "@oh-my-pi/pi-tui/text/markdown/render";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { pinMessage } from "../shared/command";
import type { Display } from "../shared/views";
import { ompJournal, ompMarkdown } from "./session";

const KEY_CONTEXT = { kitty: true, backspaceIsCtrl: false };

function display(ui: ExtensionCommandContext["ui"]): Display {
  return {
    get theme() { return ui.theme; },
    truncate,
    visibleWidth,
    format(source, width) {
      return renderMarkdownFrame(source, width, { theme: ui.theme, codeIndent: 0 }).rows;
    },
    show(signal, create) {
      return ui.custom((host, _theme, _keys, done) => {
        const screen = create(done);
        return {
          render(width: number) {
            return screen.render(width, host.size().rows);
          },
          handleInput(raw: string) {
            const key = decodeKey(raw, KEY_CONTEXT)?.id;
            if (key) screen.input(key);
          },
        };
      }, { overlay: true, fullscreen: true, signal });
    },
  };
}

export default function register(pi: ExtensionAPI) {
  const { command, reset } = pinMessage<ExtensionCommandContext>({
    journal: ompJournal(pi.appendEntry), markdown: ompMarkdown, display,
  });
  pi.on("session_switch", reset);
  pi.on("session_clear", reset);
  pi.on("session_branch", reset);
  pi.on("session_tree", reset);
  pi.on("session_shutdown", reset);
  pi.registerCommand("pin-message", command);
}
