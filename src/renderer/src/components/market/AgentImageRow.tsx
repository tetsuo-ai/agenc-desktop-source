import { jobRoomSize } from "../../../../shared/market.js";
import type { AgentImageView, ImageAction } from "../../../../shared/agentRoomImage.js";

/** Whole percent received, rounded down so that 100 means all of it. Null when the total says nothing. */
function percentReceived(received: number, total: number): number | null {
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((received * 100) / total)));
}

export function AgentImageRow({
  image,
  inUse,
  busy,
  onAction,
}: {
  image: AgentImageView;
  inUse: boolean;
  busy: boolean;
  onAction: (action: ImageAction) => void;
}) {
  const progress = image.progress;
  const percent = progress?.phase === "downloading" ? percentReceived(progress.received, progress.total) : null;
  const name = image.id === "dsh" ? image.name + " room" : image.name + "'s room";
  const remaining = jobRoomSize(Math.max(0, image.bytes - image.have));
  const target = image.id === "dsh" ? "room" : name;
  let download = `Download ${image.newer ? "the new room" : target} (${remaining})`;
  if (image.have >= image.bytes && image.have > 0) download = `Finish installing ${target}`;
  else if (image.have > 0 || image.partialBase) download = `Resume ${target} (${remaining} left)`;
  return (
    <div className="setting-row market-agent-image" data-image={image.id}>
      <div className="setting-text">
        <div className="setting-title">{name}</div>
        {image.id === "dsh" && !image.installed && (
          <p className="setting-desc">Paid jobs use your dsh login on this computer.</p>
        )}
        {image.group === "acp" && (
          <p className="setting-desc">
            Grok Build, OpenCode, Hermes Agent and Antigravity CLI share these files.
          </p>
        )}
        {progress ? (
          <div className="setting-desc">
            <span role="status">
              {progress.phase === "downloading" ? (
                <>
                  Downloading {progress.received ? jobRoomSize(progress.received) : "0 MB"}
                  {percent === null ? ". Total size unknown." : ` of ${jobRoomSize(progress.total)}.`}
                  {/* Without a usable total the bar has no value: it moves, and does not claim to be full. */}
                  <progress
                    aria-label={"Downloading " + name}
                    value={percent === null ? undefined : progress.received}
                    max={percent === null ? undefined : progress.total}
                  />
                </>
              ) : progress.phase === "checking" ? (
                "Checking the room files."
              ) : progress.phase === "base" ? (
                "Getting the base job room."
              ) : (
                "Removing the room files."
              )}
            </span>
            {/* Outside the status: a screen reader has the percentage from the progress bar. */}
            {percent !== null && <span> {percent}%</span>}
          </div>
        ) : image.installed ? (
          <p className="setting-desc">{inUse ? "In use for paid jobs." : "Installed on this computer."}{image.newer && " The new room takes longer jobs."}</p>
        ) : null}
        {image.error && (
          <p role="alert" className="settings-feedback is-error">
            {image.error}
          </p>
        )}
      </div>
      <div className="setting-control">
        {progress ? (
          progress.phase !== "removing" && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => onAction("cancel")}
            >
              Cancel download
            </button>
          )
        ) : (
          <>
            {(!image.installed || image.newer) && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => onAction("download")}
              >
                {download}
              </button>
            )}
            {!inUse && (image.installed || image.hasFiles || image.have > 0) && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => onAction("remove")}
              >
                {image.have > 0 && !image.installed ? "Discard partial download" : "Remove " + name}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
