import { useMemo } from "react";
import { qrMatrix, qrPath } from "./qr.js";

/** A code a phone can scan. Always dark on white, whatever the theme: scanners need that. */
export function QrCode({ text, label }: { readonly text: string; readonly label: string }) {
  const code = useMemo(() => {
    try {
      return qrPath(qrMatrix(text));
    } catch {
      return null;
    }
  }, [text]);
  if (code === null) return null;
  return (
    <svg className="market-qr" viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={code.size} height={code.size} fill="#fff" />
      <path d={code.path} fill="#000" />
    </svg>
  );
}
