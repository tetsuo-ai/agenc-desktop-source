import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PrivateInputs } from "../../src/renderer/src/components/market/PrivateInputs";
import { DeliveryManifest } from "../../src/renderer/src/components/market/DeliveryManifest";
import { JobConversation } from "../../src/renderer/src/components/market/JobConversation";

function Panels() {
  const [state, set] = useState<any>();
  const [read, setRead] = useState("");
  const call = async (op: string, arg?: unknown) => set(await (window as any).fixture.call(op, arg));
  useEffect(() => { void call("state"); }, []);
  return !state ? null : <>
    <PrivateInputs brief={state.brief} criteria={["Include a sample table."]} processing={state.processing} recipient={state.recipient} supported
      onApprove={files => call("stage", files)} receipt={state.receipt} grant={state.grant && { preview: state.grant, release: p => call("release", p) }} />
    {state.workerReceipt && <output>Worker received version {state.workerReceipt.version} · {state.workerReceipt.commitment}</output>}
    <JobConversation entries={state.entries} me={state.me} deadline={state.deadline} waiting={state.waiting}
      onSend={(kind, body, parent) => call("send", { kind, body, parent })} />
    <DeliveryManifest files={state.delivery?.files ?? []} text={state.delivery?.text ?? null} repairs={state.repairs}
      verified={!!state.delivery} reviewEndsAt={null} onRetry={() => void call("state")} onRead={async file => {
        const result = await (window as any).fixture.call("file", file);
        setRead(`Read ${result.bytes} bytes · ${result.sha256}`);
      }} />
    {state.resumed > 0 && !state.delivery && <button onClick={() => void call("repair")}>Repair and export</button>}
    {read && <output>{read}</output>}
  </>;
}
createRoot(document.getElementById("root")!).render(<Panels />);
