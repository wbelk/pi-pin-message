import type { AppendEntry, Journal, Session } from "../shared/pins";

const REOPEN = "Pin save unconfirmed. Fix the storage error and reopen the saved pi session before editing pins.";

export function piJournal(append: AppendEntry): Journal {
  return {
    type: "com.williambelk.pi.message-pins.v1",
    write(session, change) {
      const leaf = session.getLeafId();
      try {
        append(this.type, change);
      } catch (error) {
        if (session.getLeafId() === leaf) throw error;
        throw new Error(`${error instanceof Error ? error.message : error} ${REOPEN}`, { cause: error });
      }
    },
    async retrySave() {
      // pi has no flush operation. Another append would use the failed entry as its parent.
      throw new Error(REOPEN);
    },
  };
}

export function piNotice(session: Session, status: string) {
  // A new pi session has a file path before the first write to disk.
  if (session.getEntries().some(entry => entry.type === "message" && entry.message?.role === "assistant")) return status;
  return status + " New pi sessions are saved after the first assistant reply.";
}
