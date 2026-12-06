// One chat room over its socket (ADR 0015). Wraps ChatRoomClient the way useVaultRoom wraps
// VaultRoomClient: it starts on mount, stops on unmount, and hands back the client's state.
import { useEffect, useState, useSyncExternalStore } from "react";
import { ChatRoomClient, type ChatState, chatRoomUrls } from "../../../../packages/shared/src/chat-client";
import { chatOrigin } from "./api";

const IDLE: ChatState = {
  status: "idle",
  messages: [],
  lastSeq: 0,
  headSeq: 0,
  hasOlder: false,
  online: 0,
  typing: [],
  roomStatus: "open",
  readOnly: false,
  canWrite: false,
  you: null,
  pinned: null,
  receipts: false,
  reads: {},
  pending: null,
  held: [],
  lastError: null,
};
const noopSubscribe = () => () => {};
const idle = () => IDLE;

export interface ChatRoomHandle extends ChatState {
  send(text: string, replyTo?: number): ReturnType<ChatRoomClient["send"]> | null;
  cancelPending(): void;
  keystroke(): void;
  markRead(upto?: number): void;
  loadOlder(): Promise<number>;
}

const credentialed = (url: string) => fetch(url, { credentials: "include" });

export function useChatRoom(roomId: string | null | undefined): ChatRoomHandle {
  const [client, setClient] = useState<ChatRoomClient | null>(null);
  useEffect(() => {
    if (!roomId || chatOrigin === null) return;
    const c = new ChatRoomClient({ ...chatRoomUrls(chatOrigin, roomId), fetch: credentialed });
    c.start();
    setClient(c);
    return () => {
      c.stop();
      setClient(null);
    };
  }, [roomId]);
  const state = useSyncExternalStore(client ? client.subscribe : noopSubscribe, client ? client.getState : idle, idle);
  return {
    ...state,
    send: (text, replyTo) => client?.send(text, replyTo) ?? null,
    cancelPending: () => client?.cancelPending(),
    keystroke: () => client?.typing(),
    markRead: (upto) => client?.markRead(upto),
    loadOlder: () => client?.loadOlder() ?? Promise.resolve(0),
  };
}
