// ARC keeps its expectation across sessions, separately from the local
// person record. Replacement itself never says whether the code is right.
export function identityDouble(person: { account: string; nickname: string; code?: string | null;
    has_new_identity: boolean; is_verified: boolean; safety_number: string | null },
    chat: { id: number; state: string; hold: string | null; waiting: number }) {
  const differs = () => { throw { code: "IDENTITY_DIFFERS" }; };
  const safety = person.safety_number;
  const state = {
    held: undefined as string | undefined,
    relay: undefined as string | undefined,
    afterAccept: "settled" as "early" | "active" | "settled",
    syncing: false,
    lookup() {
      const code = state.relay ?? person.code;
      if (state.held && state.held !== code) {
        state.relay ??= code ?? undefined;
        Object.assign(person, { code: null, has_new_identity: true, is_verified: false, safety_number: null });
        chat.hold = "identity-differs";
        return differs();
      }
      const changed = !state.held && (person.has_new_identity || (!!person.code && person.code !== code));
      Object.assign(person, { code, has_new_identity: changed, is_verified: !!state.held || (!changed && person.is_verified), safety_number: safety });
      return { ...person };
    },
    expect(code: string, replaces?: unknown) {
      if (replaces !== undefined && replaces !== state.held) return differs();
      // Accepted, but nothing happens. A chat that this code closed stays closed.
      if (replaces === code) return null;
      if (replaces === undefined && state.held) return state.held === code ? null : differs();
      state.relay ??= person.code ?? undefined;
      const matches = code === state.relay;
      state.held = code;
      if (replaces !== undefined) {
        Object.assign(person, { code: null, has_new_identity: false, is_verified: false, safety_number: null });
        Object.assign(chat, { state: "idle", hold: matches ? null : "identity-differs", waiting: 0 });
        state.afterAccept = "settled";
        return null;
      }
      if (person.has_new_identity || state.afterAccept !== "settled" || !matches) {
        Object.assign(person, { code: matches ? code : null, has_new_identity: !matches, is_verified: matches });
        if (!matches || state.afterAccept !== "active")
          Object.assign(chat, { state: "broken", hold: "identity-differs" });
        return differs();
      }
      return null;
    },
    open() {
      if (state.held) state.lookup();
      if (chat.hold === "identity-differs") return differs();
      if (chat.state === "idle") Object.assign(chat, { state: "active", hold: state.syncing ? "catching-up" : null });
      return { chat: chat.id };
    },
  };
  return state;
}
