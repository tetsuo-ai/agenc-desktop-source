// Used by both in-process sockets and the spawned wallet fixture.
import { helloNonce, helloProof, sameProof } from "../../src/vendor/agenc-wallet/hello-proof.ts";

export function walletHello() {
  let context;
  return (message, credential, send) => {
    if (message.hello === 2 && credential && typeof message.nonce === "string" && !context) {
      context = { clientNonce: message.nonce, serverNonce: helloNonce(), actAs: message.actAs, events: message.events };
      send({ hello: 2, nonce: context.serverNonce, proofs: [helloProof(credential, "server", context)] });
      return null;
    }
    const ok = !!(credential && context && message.hello === 2 && sameProof(message.proof, helloProof(credential, "client", context)));
    const agentId = context?.actAs ?? null;
    send(ok ? { hello: 1, ok, role: agentId ? "agent" : "owner", agentId } : { hello: 1, ok, error: "refused" });
    return ok ? { agentId } : null;
  };
}
