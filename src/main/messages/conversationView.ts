// Type-only extension of the isolated Messages pane's existing request channel.
// Never expose a chat session ID, a policy decision or a grant handle to the pane.
// A local row number disambiguates two chats with the same person. It is
// good only for stopping that row, never for starting or using a grant.
export type StopConversation = { action: "stopConversation"; account: string; chat: number; stopId: number };
export type ConversationState = {
  account: string;
  chat: number;
  agent: string;
  stopId: number;
  paused?: string;
  idle?: boolean;
  idlePaused?: boolean;
  pauseReason?: string;
};
export type DraftEdit = { action: "draft"; owner: string; account: string; chat: number; safety: string; text: string };
export type ConversationView = {
  draft?: string;
  draftWarning?: true;
  conversations?: ConversationState[];
  accessEnded?: string;
};
