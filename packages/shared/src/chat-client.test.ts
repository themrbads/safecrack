import { describe, expect, it } from "vitest";
import {
  CHAT_LIMITS,
  type ChatMessage,
  chatClientFrame,
  cleanMessage,
  heldMessageId,
  messageId,
  parseMessageId,
} from "./chat";
import { ChatRoomClient, chatRoomUrls, mergeMessages } from "./chat-client";
import type { StaleReason } from "./realtime-client";

const ROOM = "global";
const ME = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
const msg = (seq: number, extra: Partial<ChatMessage> = {}) => ({
  t: "msg",
  seq,
  id: messageId(ROOM, seq),
  from: "x",
  text: `m${seq}`,
  at: seq,
  ...extra,
});
const hello = (head: number, extra: Record<string, unknown> = {}) => ({
  t: "hello",
  room: ROOM,
  head_seq: head,
  members_online: 2,
  status: "open",
  read_only: false,
  can_write: true,
  you: ME,
  pinned: null,
  receipts: false,
  ...extra,
});
const snapshot = (head: number, from = 1) => ({
  t: "snapshot",
  head_seq: head,
  messages: Array.from({ length: head - from + 1 }, (_, i) => {
    const { t: _t, ...m } = msg(from + i);
    return m;
  }),
});

const realTimers = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
const flush = () => new Promise<void>((r) => realTimers.setTimeout(r, 0));

function harness(opts: { maxFailures?: number; history?: boolean; heartbeatMs?: number } = {}) {
  let now = 0;
  let nextId = 1;
  let cids = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sockets: FakeSocket[] = [];
  const stale: StaleReason[] = [];
  const fetches: string[] = [];
  let fetchBody: unknown = { head_seq: 0, messages: [] };
  const listeners: Record<string, () => void> = {};
  const network = {
    onLine: true,
    addEventListener: (t: string, fn: () => void) => {
      listeners[t] = fn;
    },
    removeEventListener: (t: string) => {
      delete listeners[t];
    },
  };
  class FakeSocket {
    readyState = 0;
    sent: string[] = [];
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    constructor(readonly url: string) {
      sockets.push(this);
    }
    send(d: string) {
      this.sent.push(d);
    }
    close() {
      this.readyState = 3;
    }
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    receive(m: unknown) {
      this.onmessage?.({ data: JSON.stringify(m) });
    }
    drop() {
      this.readyState = 3;
      this.onclose?.({});
    }
    frames() {
      return this.sent.map((s) => JSON.parse(s));
    }
  }
  const urls = chatRoomUrls("https://api.test", ROOM);
  const client = new ChatRoomClient({
    url: urls.url,
    historyUrl: opts.history === false ? undefined : urls.historyUrl,
    socket: (url) => new FakeSocket(url),
    fetch: async (url) => {
      fetches.push(url);
      return { ok: true, json: async () => fetchBody };
    },
    network,
    maxFailures: opts.maxFailures ?? 3,
    heartbeatMs: opts.heartbeatMs ?? 1_000,
    pollMs: 5_000,
    random: () => 0.5,
    now: () => now,
    makeCid: () => `cid-00${++cids}`,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
    onStale: (r) => stale.push(r),
  });
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
      await flush();
    }
    now = end;
    await flush();
  };
  const last = () => sockets[sockets.length - 1] as FakeSocket;
  const live = (head = 3) => {
    client.start();
    last().open();
    last().receive(hello(head));
    last().receive(snapshot(head));
  };
  return {
    client,
    sockets,
    last,
    live,
    stale,
    fetches,
    listeners,
    advance,
    setFetch: (b: unknown) => {
      fetchBody = b;
    },
  };
}

describe("chat text and ids", () => {
  it("cleans and checks text", () => {
    expect(cleanMessage("  hi\u0000 there‮ ")).toEqual({ text: "hi there", problem: null });
    expect(cleanMessage("   ").problem).toBe("empty");
    expect(cleanMessage("x".repeat(CHAT_LIMITS.textMax + 1)).problem).toBe("too_long");
    expect(cleanMessage("a\nb\nc\nd\ne\nf\ng\nh").problem).toBe("too_many_lines");
    expect(cleanMessage("a\n\n\n\n\nb").text).toBe("a\n\nb");
    expect(cleanMessage("x".repeat(301), CHAT_LIMITS.requestTextMax).problem).toBe("too_long");
  });

  it("parses message ids", () => {
    expect(parseMessageId(messageId("asset:SOL", 12))).toEqual({
      roomId: "asset:SOL",
      seq: 12,
      held: false,
    });
    expect(parseMessageId(heldMessageId("global", 3))).toEqual({
      roomId: "global",
      seq: 3,
      held: true,
    });
    expect(parseMessageId("global#0")).toBeNull();
    expect(parseMessageId("nope#1")).toBeNull();
    expect(parseMessageId("global#1x")).toBeNull();
  });

  it("validates client frames", () => {
    expect(chatClientFrame.safeParse({ t: "send", cid: "abc123", text: "hi" }).success).toBe(true);
    expect(chatClientFrame.safeParse({ t: "send", cid: "a", text: "hi" }).success).toBe(false);
    expect(chatClientFrame.safeParse({ t: "resume", since_seq: -1 }).success).toBe(false);
    expect(chatClientFrame.safeParse({ t: "shout" }).success).toBe(false);
  });

  it("merges by seq without duplicates", () => {
    const a = [msg(1), msg(2)].map(({ t: _t, ...m }) => m);
    const out = mergeMessages(a, [{ ...a[1], text: "" } as ChatMessage, msg(3) as ChatMessage]);
    expect(out.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(out[1]?.text).toBe("");
    expect(mergeMessages(out, [], 2)).toBe(out);
    expect(mergeMessages(out, [msg(4) as ChatMessage], 2).map((m) => m.seq)).toEqual([3, 4]);
  });
});

describe("ChatRoomClient", () => {
  it("resumes from 0, goes live on hello and applies the snapshot", () => {
    const h = harness();
    h.live(3);
    expect(h.last().frames()[0]).toEqual({ t: "resume", since_seq: 0 });
    const s = h.client.getState();
    expect(s.status).toBe("live");
    expect(s.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(s.lastSeq).toBe(3);
    expect(s.canWrite).toBe(true);
  });

  it("appends in order, drops duplicates, and resumes after a gap", () => {
    const h = harness();
    h.live(3);
    h.last().receive(msg(4));
    h.last().receive(msg(4));
    h.last().receive(msg(3));
    expect(h.client.getState().messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    h.last().receive(msg(7));
    expect(h.stale).toContain("gap");
    expect(h.last().frames().at(-1)).toEqual({ t: "resume", since_seq: 4 });
    expect(h.client.getState().lastSeq).toBe(4);
    h.last().receive(msg(5));
    h.last().receive(msg(6));
    h.last().receive(msg(7));
    expect(h.client.getState().messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("reconnects with since_seq and keeps one pending message with the same cid", async () => {
    const h = harness();
    h.live(3);
    h.last().drop();
    expect(h.client.getState().status).toBe("reconnecting");
    const r = h.client.send("hello world");
    expect(r).toEqual({ ok: true, cid: "cid-001" });
    expect(h.client.send("second").ok).toBe(false); // one slot
    expect(h.client.getState().lastError?.code).toBe("busy");
    await h.advance(1_000);
    const s2 = h.last();
    s2.open();
    expect(s2.frames()[0]).toEqual({ t: "resume", since_seq: 3 });
    s2.receive(hello(3));
    expect(s2.frames().at(-1)).toEqual({ t: "send", cid: "cid-001", text: "hello world" });
    s2.receive(msg(4, { from: ME, cid: "cid-001", text: "hello world" }));
    expect(h.client.getState().pending).toBeNull();
    expect(h.client.getState().messages.at(-1)?.text).toBe("hello world");
  });

  it("refuses bad text locally", () => {
    const h = harness();
    h.live();
    expect(h.client.send("   ")).toEqual({ ok: false, reason: "empty" });
    expect(h.last().frames()).toHaveLength(1);
  });

  it("retries a send after a retryable error and drops it after a final one", async () => {
    const h = harness();
    h.live();
    h.client.send("hi");
    h.last().receive({ t: "error", code: "slow", cid: "cid-001", retry_ms: 2_000 });
    expect(h.client.getState().pending?.cid).toBe("cid-001");
    await h.advance(2_000);
    const sends = h
      .last()
      .frames()
      .filter((f) => f.t === "send");
    expect(sends).toHaveLength(2);
    expect(sends[1].cid).toBe("cid-001");
    h.last().receive({ t: "error", code: "read_only", cid: "cid-001" });
    expect(h.client.getState().pending).toBeNull();
    expect(h.client.getState().canWrite).toBe(false);
  });

  it("shows held messages to the author only, without a seq", () => {
    const h = harness();
    h.live();
    h.client.send("buy my coin");
    h.last().receive({
      t: "held",
      id: heldMessageId(ROOM, 1),
      cid: "cid-001",
      text: "buy my coin",
      at: 5,
    });
    const s = h.client.getState();
    expect(s.pending).toBeNull();
    expect(s.held).toHaveLength(1);
    expect(s.messages).toHaveLength(3);
  });

  it("applies deletes, typing (without me), reads, presence and state", () => {
    const h = harness();
    h.live();
    h.last().receive({ t: "del", seq: 2, id: messageId(ROOM, 2) });
    h.last().receive({ t: "typing", who: [ME, "B"] });
    h.last().receive({ t: "read", who: "B", upto: 3 });
    h.last().receive({ t: "presence", count: 9 });
    h.last().receive({ t: "state", status: "locked", read_only: true });
    const s = h.client.getState();
    expect(s.messages[1]).toMatchObject({ seq: 2, text: "", deleted: true });
    expect(s.typing).toEqual(["B"]);
    expect(s.reads).toEqual({ B: 3 });
    expect(s.online).toBe(9);
    expect(s.roomStatus).toBe("locked");
    expect(s.canWrite).toBe(false);
  });

  it("clears the typing list when nothing follows within the typing TTL", async () => {
    const h = harness({ heartbeatMs: 60_000 });
    h.live();
    h.last().receive({ t: "typing", who: ["B"] });
    await h.advance(CHAT_LIMITS.typingTtlMs - 1);
    expect(h.client.getState().typing).toEqual(["B"]);
    await h.advance(2);
    expect(h.client.getState().typing).toEqual([]);
  });

  it("throttles typing and only forwards read markers", async () => {
    const h = harness({ heartbeatMs: 60_000 });
    h.live();
    h.client.typing();
    h.client.typing();
    await h.advance(3_000);
    h.client.typing();
    h.client.markRead(2);
    h.client.markRead(2);
    h.client.markRead(1);
    const f = h.last().frames().slice(1);
    expect(f.filter((x) => x.t === "typing")).toHaveLength(2);
    expect(f.filter((x) => x.t === "read").map((x) => x.upto)).toEqual([2]);
  });

  it("folds read markers into one frame per receipt interval", async () => {
    const h = harness({ heartbeatMs: 60_000 });
    h.live();
    for (let n = 1; n <= 30; n++) h.client.markRead(n);
    const reads = () =>
      h
        .last()
        .frames()
        .filter((x) => x.t === "read")
        .map((x) => x.upto);
    expect(reads()).toEqual([1]); // the first goes at once, the rest wait
    await h.advance(CHAT_LIMITS.receiptEveryMs + 10);
    expect(reads()).toEqual([1, 30]); // one trailing frame with the newest seq
    await h.advance(CHAT_LIMITS.receiptEveryMs * 3);
    expect(reads()).toEqual([1, 30]);
  });

  it("backs off with jitter, polls history after 3 failures, and goes live again", async () => {
    const h = harness({ maxFailures: 3 });
    h.live(3);
    h.setFetch({ head_seq: 5, messages: [msg(4), msg(5)].map(({ t: _t, ...m }) => m) });
    h.last().drop();
    await h.advance(500);
    h.last().drop();
    await h.advance(1_000);
    h.last().drop();
    await h.advance(0);
    expect(h.client.getState().status).toBe("polling");
    expect(h.fetches[0]).toBe("https://api.test/api/v1/chat/rooms/global/history?after_seq=3");
    expect(h.client.getState().messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    await h.advance(2_000);
    h.last().open();
    h.last().receive(hello(5));
    expect(h.client.getState().status).toBe("live");
    expect(h.client.backoffDelay(1)).toBe(375);
    expect(h.client.backoffDelay(20)).toBe(22_500);
  });

  it("closes a silent socket after two heartbeats and goes offline/online", async () => {
    const h = harness();
    h.live();
    await h.advance(1_000);
    expect(h.last().sent.at(-1)).toBe('{"t":"ping"}');
    await h.advance(2_500);
    expect(h.stale).toContain("heartbeat");
    h.listeners.offline?.();
    expect(h.client.getState().status).toBe("offline");
    h.listeners.online?.();
    expect(h.client.getState().status).toBe("connecting");
    h.client.stop();
    expect(h.client.getState().status).toBe("closed");
  });

  it("loads older pages", async () => {
    const h = harness();
    h.client.start();
    h.last().open();
    h.last().receive(hello(60));
    h.last().receive(snapshot(60, 11));
    expect(h.client.getState().hasOlder).toBe(true);
    h.setFetch({
      messages: Array.from({ length: 10 }, (_, i) => {
        const { t: _t, ...m } = msg(i + 1);
        return m;
      }),
    });
    expect(await h.client.loadOlder()).toBe(10);
    expect(h.fetches.at(-1)).toContain("before_seq=11");
    expect(h.client.getState().messages).toHaveLength(60);
    expect(h.client.getState().hasOlder).toBe(false);
  });
});
