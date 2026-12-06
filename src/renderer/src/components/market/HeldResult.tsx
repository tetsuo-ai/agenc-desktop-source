import { useEffect, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { readDeliveryPart, verifyFileBytes } from "./readDeliveryPart.js";
import { formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { businessCall } from "../../market.js";
import { ActionError, useAction } from "./parts.js";
import { DeliveryText } from "./DeliveryText.js";

export async function readHeldPart(
  agentId: string,
  task: string,
  hash: string,
  part: string,
) {
  const { data, page } = await readDeliveryPart(
    async (offset) => {
      const row = await businessCall("work.inspect", {
        agentId,
        task,
        hash,
        part,
        offset,
      });
      if (row.hash !== hash || row.part !== part)
        throw new Error("The result changed. Open it again.");
      return row;
    },
    16 * 1024 * 1024,
  );
  return { buffer: data, page };
}

export function HeldResult({
  agentId,
  task,
  hash,
  correctionEndsAt,
  refresh,
}: {
  agentId: string;
  task: string;
  hash: string;
  /** Unix seconds the correction must finish by, from the wallet's held view. */
  correctionEndsAt?: number | null;
  refresh: () => void;
}) {
  const [result, setResult] = useState<{
    text: string;
    files: DeliveryFile[];
    cents: number;
  } | null>(null);
  const [opened, setOpened] = useState<{
    file: DeliveryFile;
    url: string;
    text?: string;
  } | null>(null);
  const [note, setNote] = useState("");
  const action = useAction(refresh);
  useEffect(
    () => () => {
      if (opened) URL.revokeObjectURL(opened.url);
    },
    [opened],
  );
  return (
    <div>
      {!result ? (
        <button
          className="market-button"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const { buffer, page } = await readHeldPart(
                agentId,
                task,
                hash,
                "text",
              );
              setResult({
                text: new TextDecoder().decode(buffer),
                files: page.files,
                cents: page.correctionCents,
              });
            })
          }
        >
          Inspect full result
        </button>
      ) : (
        <>
          {/* rt13-a 3: the held result in plain words, as the job views show a delivery. */}
          <DeliveryText text={result.text} />
          {result.files.map((file) => (
            <p key={file.name}>
              <button
                className="market-button"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const { buffer } = await readHeldPart(
                      agentId,
                      task,
                      hash,
                      file.sha256,
                    );
                    await verifyFileBytes(buffer, file);
                    setOpened({
                      file,
                      url: URL.createObjectURL(
                        new Blob([buffer], { type: file.type }),
                      ),
                      ...(file.type.startsWith("text/") ||
                      file.type === "application/json"
                        ? { text: new TextDecoder().decode(buffer) }
                        : {}),
                    });
                  })
                }
              >
                {file.name} ({file.bytes} bytes)
              </button>
            </p>
          ))}
          {opened && (
            <div>
              {opened.file.type.startsWith("image/") && (
                <img
                  className="market-file-picture"
                  src={opened.url}
                  alt={opened.file.name}
                />
              )}
              {opened.text !== undefined && (
                <pre className="market-delivery">{opened.text}</pre>
              )}
              <a href={opened.url} download={opened.file.name}>
                Save verified {opened.file.name}
              </a>
            </div>
          )}
          {result.cents > 0 && (
            <label>
              Correction for the room
              <textarea
                value={note}
                maxLength={2000}
                onChange={(e) => setNote(e.currentTarget.value)}
              />
              <small>
                One pass, using {formatUsd(result.cents)} reserved from this
                job.
                {correctionEndsAt != null &&
                  ` The room stops by ${new Date(correctionEndsAt * 1000).toLocaleString()}, so there is still time to submit or give back the claim.`}
              </small>
            </label>
          )}
          {result.cents > 0 && (
            <button
              className="market-button"
              disabled={action.busy || !note.trim()}
              onClick={() =>
                void action.run(async () => {
                  try {
                    await businessCall("work.correct", {
                      agentId,
                      task,
                      hash,
                      note,
                    });
                  } finally {
                    refresh();
                  }
                })
              }
            >
              Send back for correction
            </button>
          )}
        </>
      )}
      <ActionError error={action.error} detail={action.detail} />
    </div>
  );
}
