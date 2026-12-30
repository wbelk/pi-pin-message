import { createConnection } from "node:net";
import { createInterface, emitKeypressEvents, type Key } from "node:readline";

// Only the extension reads the session. This process receives one screen at a time.
const { stdin, stdout } = process;
const socket = createConnection(process.argv[2]!);
const input = createInterface({ input: socket });
let sequence = 0;

function send(event: object) {
  socket.write(JSON.stringify(event) + "\n");
}

function resize() {
  send({ columns: stdout.columns, rows: stdout.rows });
}

function keypress(_text: string, key: Key) {
  if (key.name === "escape" || (key.ctrl && key.name === "c")) {
    send({ key: "escape" });
    return;
  }
  switch (key.name) {
    case "pageup": send({ key: "pageUp" }); break;
    case "pagedown": send({ key: "pageDown" }); break;
    case "up": case "down": case "home": case "end": send({ key: key.name }); break;
  }
}

socket.once("connect", () => {
  stdin.setRawMode(true);
  emitKeypressEvents(stdin);
  stdin.on("keypress", keypress);
  stdin.resume();
  stdout.on("resize", resize);
  stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
  send({ workspace: process.env.CMUX_WORKSPACE_ID, surface: process.env.CMUX_SURFACE_ID,
    columns: stdout.columns, rows: stdout.rows });
});

input.on("line", line => {
  const frame: { sequence: number; lines: string[] } = JSON.parse(line);
  const screen = frame.lines.join("\x1b[0m\r\n");
  stdout.write(`\x1b[H\x1b[J${screen}\x1b[0m`, () => {
    if (sequence !== frame.sequence && !socket.destroyed) {
      sequence = frame.sequence;
      send({ ack: sequence });
    }
  });
});

function disconnect() {
  socket.destroy();
}

socket.on("error", disconnect);
input.on("error", disconnect);
process.on("SIGHUP", disconnect);
process.on("SIGTERM", disconnect);
socket.once("close", () => {
  stdout.off("resize", resize);
  stdin.off("keypress", keypress);
  if (stdin.isRaw) stdin.setRawMode(false);
  stdin.pause();
  stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
});
