// Keep the host's own entries: neither history nor the journal needs a converted copy.
export interface SessionEntry {
  type: string;
  id: string;
  parentId: string | null;
  activeLeafId?: string | null;
  timestamp: string;
  message?: { role: string };
  customType?: string;
  data?: unknown;
}

export interface Session {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getLeafId(): string | null;
  getEntries(): SessionEntry[];
  getBranch(): SessionEntry[];
  getEntry(id: string): SessionEntry | undefined;
}

type Block = { type: "text"; text: string } | { type: "image" | "audio" | "video" | "toolCall" | "thinking" };
export interface Message extends SessionEntry {
  type: "message";
  message: { role: "user"; content: string | readonly Block[] } | { role: "assistant"; content: readonly Block[] };
}
export type Pin = { entryId: string; name: string; createdAt: number };
// The hosts retain our payload before saving it. This flag survives extension
// reloads on that object, but is never serialized into the session file.
const UNCONFIRMED = Symbol.for("com.williambelk.message-pins.unconfirmed");
type Change = { sessionId: string; [UNCONFIRMED]?: true } &
  ((Pin & { op: "put" }) | { op: "remove"; entryId: string });
export type AppendEntry = (type: string, change: Change) => void;
export interface Journal {
  type: string;
  write(session: Session, change: Change, check: () => void): void | Promise<void>;
  retrySave(session: Session, check: () => void): Promise<void>;
}

export function parseCommand(args: string) {
  const input = args.trim();
  if (!input) return { action: "browse" } as const;
  if (input === "pick") return { action: "pick" } as const;
  const match = /^add(?:\s+(.+))?$/.exec(input);
  if (match) return { action: "add", name: match[1] } as const;
  throw new Error("Usage: /pin-message [add [title] | pick]");
}

function isMessage(entry: SessionEntry | undefined): entry is Message {
  return entry?.type === "message" && (entry.message?.role === "assistant" || entry.message?.role === "user");
}

export function latestResponse(branch: SessionEntry[]) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const item = branch[i]!;
    if (item.type === "reset_boundary") break;
    if (!isMessage(item) || item.message.role !== "assistant") continue;
    if (item.message.content.some(block => block.type === "text" && /\S/.test(block.text))) return item.id;
  }
  throw new Error("No recorded assistant response to pin yet.");
}

export function history(entries: SessionEntry[]) {
  return entries.filter(isMessage).reverse();
}

// Allow Markdown whitespace, never terminal control sequences from session data.
export function safeText(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

export function singleLine(text: string) {
  return safeText(text).replace(/[\n\t]/g, " ").trim();
}

export function markdown({ message }: Message) {
  if (typeof message.content === "string") return safeText(message.content);
  const parts: string[] = [];
  for (const block of message.content) {
    switch (block.type) {
      case "text": parts.push(safeText(block.text)); break;
      case "toolCall": parts.push("[Tool call]"); break;
      case "image": case "audio": case "video": parts.push(`[${block.type}]`); break;
    }
  }
  return parts.join("\n\n");
}

export function messageLabel(entry: Message) {
  const role = entry.message.role === "assistant" ? "Assistant" : "User";
  return `${role} · ${new Date(entry.timestamp).toLocaleString()}`;
}

// Session identity can change during a dialog, and forks can copy custom records.
export class Pins {
  readonly sessionId: string;

  constructor(
    private readonly session: Session,
    private readonly journal: Journal,
    private readonly signal: AbortSignal,
  ) {
    this.sessionId = session.getSessionId();
  }

  check() {
    this.signal.throwIfAborted();
    if (this.session.getSessionId() !== this.sessionId) throw new Error("Session changed; reopen /pin-message.");
  }

  get temporary() { return !this.session.getSessionFile(); }

  resolve(id: string) {
    this.check();
    const entry = this.session.getEntry(id);
    if (!isMessage(entry)) throw new Error("Original message unavailable. Use d to remove this pin.");
    return entry;
  }

  private change(entry: SessionEntry) {
    if (entry.type !== "custom" || entry.customType !== this.journal.type) return;
    const data = entry.data as Change | undefined;
    if (data?.sessionId !== this.sessionId || typeof data.entryId !== "string") return;
    if (data.op === "remove") return data;
    if (data.op === "put" && typeof data.name === "string" && Number.isFinite(data.createdAt)) return data;
  }

  list() {
    this.check();
    const pins = new Map<string, Pin>();
    for (const entry of this.session.getEntries()) {
      const data = this.change(entry);
      if (!data || data[UNCONFIRMED]) continue;
      if (data.op === "remove") pins.delete(data.entryId);
      else pins.set(data.entryId, data);
    }
    // Updating a Map value preserves creation order, even for equal timestamps.
    return [...pins.values()].reverse();
  }

  async put(entryId: string, requested: string) {
    const name = singleLine(requested);
    if (!name) throw new Error("Pin title is required.");
    return this.edit(entryId, name);
  }

  async remove(entryId: string) {
    await this.edit(entryId, null);
  }

  private async edit(entryId: string, name: string | null): Promise<boolean> {
    this.check();
    const leaf = this.session.getLeafId();
    let continued = false;
    let existing: Pin | undefined;
    for (const entry of this.session.getEntries()) {
      // omp records sampling settings as children without moving the active leaf.
      if (entry.parentId === leaf && !(entry.type === "sampling_change" && entry.activeLeafId === leaf)) {
        continued = true;
      }
      const data = this.change(entry);
      if (!data) continue;
      if (data[UNCONFIRMED]) {
        // Recover the original append, not a second record parented to a missing entry.
        await this.journal.retrySave(this.session, () => this.check());
        this.check();
        delete data[UNCONFIRMED];
        // The session may have advanced during the save.
        return this.edit(entryId, name);
      }
      if (data.entryId === entryId) existing = data.op === "put" ? data : undefined;
    }

    const sessionId = this.sessionId;
    let change: Change;
    if (name === null) {
      if (!existing) return false;
      change = { op: "remove", sessionId, entryId };
    } else {
      this.resolve(entryId);
      if (name === existing?.name) return false;
      change = { op: "put", sessionId, entryId, name, createdAt: existing?.createdAt ?? Date.now() };
    }
    if (continued) {
      throw new Error("Cannot edit pins here: writing would create a branch. Return to the conversation tip.");
    }
    try {
      await this.journal.write(this.session, change, () => this.check());
    } catch (error) {
      change[UNCONFIRMED] = true;
      throw error;
    }
    this.check();
    return true;
  }
}
