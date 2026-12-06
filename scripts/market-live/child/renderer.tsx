import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { ChildHireCard } from "../../../src/renderer/src/components/market/ChildHireCard.js";
import type { ChildHireView } from "../../../src/vendor/agenc-wallet/child-hire.js";

declare global {
  interface Window {
    supplierCheck: {
      view(): Promise<ChildHireView>;
      refresh(id: string): Promise<ChildHireView>;
      decide(id: string, yes: boolean): Promise<ChildHireView>;
      open(id: string): void;
    };
  }
}
function App() {
  const [view, set] = useState<ChildHireView>();
  useEffect(() => {
    void window.supplierCheck.view().then(set);
  }, []);
  return (
    view && (
      <ChildHireCard
        view={view}
        openJob={window.supplierCheck.open}
        refresh={async (_parent, id) => set(await window.supplierCheck.refresh(id))}
        decide={async (_parent, id, yes) => set(await window.supplierCheck.decide(id, yes))}
      />
    )
  );
}
createRoot(document.getElementById("root")!).render(<App />);
