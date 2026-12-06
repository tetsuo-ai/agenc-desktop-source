import { jobRoomSize } from "../../../../shared/market.js";
import type { AgentImageView, ImageAction } from "../../../../shared/agentRoomImage.js";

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
  const name = image.name + "'s room";
  const remaining = jobRoomSize(Math.max(0, image.bytes - image.have));
  let download = `Download ${name} (${remaining})`;
  if (image.have >= image.bytes && image.have > 0) download = `Finish installing ${name}`;
  else if (image.have > 0 || image.partialBase) download = `Resume ${name} (${remaining} left)`;
  return (
    <div className="setting-row market-agent-image" data-image={image.id}>
      <div className="setting-text">
        <div className="setting-title">{name}</div>
        {image.group === "acp" && (
          <p className="setting-desc">
            Grok Build, OpenCode, Hermes Agent and Antigravity CLI share these files.
          </p>
        )}
        {progress ? (
          <div role="status" className="setting-desc">
            {progress.phase === "downloading" ? (
              <>
                Downloading {progress.received ? jobRoomSize(progress.received) : "0 MB"} of{" "}
                {jobRoomSize(progress.total)}.
                <progress aria-label={"Downloading " + name} value={progress.received} max={progress.total} />
              </>
            ) : progress.phase === "checking" ? (
              "Checking the room files."
            ) : progress.phase === "base" ? (
              "Getting the base job room."
            ) : (
              "Removing the room files."
            )}
          </div>
        ) : image.installed ? (
          <p className="setting-desc">{inUse ? "In use for paid jobs." : "Installed on this computer."}</p>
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
            {!image.installed && (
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
