import type { RichText } from "@oh-my-pi/pi-wire";
import { markdown, safeText, type AppendEntry, type Journal, type Message, type Session } from "../shared/pins";

function richText(part: RichText): string {
  if (typeof part === "string") return part;
  if (!("type" in part)) return part.map(richText).join("");
  switch (part.type) {
    case "md": return part.data;
    case "secret": return "[secret]";
    case "paste": return richText(part.content);
    case "model": return `^${part.selector}`;
    case "skill": return `/skill:${part.name}`;
    case "mention": return part.label;
    default: return `[${part.type}]`;
  }
}

export function ompMarkdown(entry: Message) {
  const message = entry.message;
  if (message.role === "user" && "richText" in message) {
    const parts = message.richText as readonly RichText[] | undefined;
    if (parts?.length) return safeText(richText(parts));
  }
  return markdown(entry);
}

// omp 19 exposes these operations on its live manager, not all on its read-only type.
interface Writer extends Session {
  isOwnedElsewhere(): boolean;
  ensureOnDisk(): Promise<void>;
  flush(): Promise<void>;
}

function ownedWriter(session: Session) {
  const manager = session as Writer;
  if (manager.isOwnedElsewhere?.() !== false) {
    throw new Error("Cannot edit pins: this session is owned elsewhere or ownership could not be verified.");
  }
  return manager;
}

async function save(manager: Writer, check: () => void) {
  check();
  await manager.ensureOnDisk();
  check();
  // Ordinary synchronous appends can latch disk errors until the next flush.
  await manager.flush();
}

export function ompJournal(append: AppendEntry): Journal {
  return {
    type: "com.williambelk.omp.message-pins.v1",
    write(session, change, check) {
      const writer = session.getSessionFile() ? ownedWriter(session) : undefined;
      append(this.type, change);
      if (writer) return save(writer, check);
    },
    retrySave(session, check) {
      return save(ownedWriter(session), check);
    },
  };
}
