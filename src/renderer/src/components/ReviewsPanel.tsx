/**
 * CSV agent-job review queue: lists jobs observed in tool calls, their
 * pending reviews, and resolves them with operator evidence through the
 * daemon's `csvJob.review.*` surface.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { ModalOverlay } from "./ModalOverlay.js";

import type {
  CsvDisposition,
  CsvJobRef,
  CsvReviewDetailInfo,
  CsvReviewSummaryInfo,
} from "../../../shared/types.js";

type View =
  | { readonly kind: "list" }
  | { readonly kind: "detail"; readonly jobId: string; readonly itemId: string };

export function ReviewsPanel({
  jobs,
  onClose,
}: {
  readonly jobs: readonly CsvJobRef[];
  readonly onClose: () => void;
}): ReactNode {
  const [view, setView] = useState<View>({ kind: "list" });
  const [reviews, setReviews] = useState<readonly CsvReviewSummaryInfo[] | null>(null);
  const [detail, setDetail] = useState<CsvReviewDetailInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedJob, setSelectedJob] = useState<string>(jobs[0]?.jobId ?? "");
  const [reason, setReason] = useState("");
  const [disposition, setDisposition] = useState<CsvDisposition>("confirmed_committed");
  const activeJob = useRef(selectedJob);
  const listRequest = useRef(0);

  const loadReviews = useCallback(async (jobId: string) => {
    // A resolution can request a refresh after the user has switched jobs.
    if (jobId.length === 0 || jobId !== activeJob.current) return;
    const request = ++listRequest.current;
    setReviews(null);
    setError(null);
    try {
      const rows = await window.agenc.csvReviews(jobId);
      if (request === listRequest.current) setReviews(rows);
    } catch (err) {
      if (request !== listRequest.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useLayoutEffect(() => {
    activeJob.current = selectedJob;
    void loadReviews(selectedJob);
    return () => { listRequest.current++; };
  }, [selectedJob, loadReviews]);

  useEffect(() => {
    if (view.kind !== "detail") return;
    setDetail(null);
    void window.agenc
      .csvReviewDetail(view.jobId, view.itemId)
      .then(setDetail)
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  }, [view]);

  const resolve = async (): Promise<void> => {
    if (view.kind !== "detail" || detail === null) return;
    if (reason.trim().length === 0) {
      setError("A reason is required: it becomes durable review evidence.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await window.agenc.csvResolve(
        view.jobId,
        view.itemId,
        disposition,
        reason.trim(),
      );
      setView({ kind: "list" });
      setReason("");
      await loadReviews(view.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalOverlay className="overlay">
      <div className="dialog" style={{ width: "min(680px, calc(100vw - 48px))" }}>
        <h2>CSV review queue</h2>
        <p className="dialog-sub">
          Items the CSV agents flagged for operator review. Resolutions are
          persisted as evidence-bearing audit records in the daemon.
        </p>

        {view.kind === "list" ? (
          <>
            <div className="field">
              <label>Job</label>
              <select
                value={selectedJob}
                onChange={(event) => setSelectedJob(event.target.value)}
              >
                {jobs.length === 0 && <option value="">no jobs observed yet</option>}
                {jobs.map((job) => (
                  <option key={job.jobId} value={job.jobId}>
                    {job.jobId} · {job.toolName} ·{" "}
                    {new Date(job.seenAt).toLocaleTimeString()}
                  </option>
                ))}
              </select>
            </div>
            {error !== null && (
              <p className="dialog-sub" style={{ color: "var(--err)" }}>{error}</p>
            )}
            {reviews === null && error === null && selectedJob.length > 0 && (
              <p className="dialog-sub">loading…</p>
            )}
            {reviews !== null && reviews.length === 0 && (
              <p className="dialog-sub">No review items for this job.</p>
            )}
            <div className="review-list">
              {reviews?.map((review) => (
                <button
                  key={review.itemId}
                  className="review-item"
                  onClick={() =>
                    setView({ kind: "detail", jobId: selectedJob, itemId: review.itemId })
                  }
                >
                  <span className="review-row">row {review.rowIndex}</span>
                  <span className="review-id">{review.itemId}</span>
                  <span className={`review-status ${review.reviewStatus ?? ""}`}>
                    {review.reviewStatus ?? review.status}
                  </span>
                </button>
              ))}
            </div>
            <div className="dialog-actions">
              <button className="btn-secondary" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            {detail === null ? (
              <p className="dialog-sub">loading review…</p>
            ) : (
              <>
                <p className="perm-tool">
                  item {detail.itemId} · row {detail.rowIndex} ·{" "}
                  {detail.reviewStatus}
                </p>
                {detail.reviewReason !== undefined && (
                  <p className="dialog-sub">flagged: {detail.reviewReason}</p>
                )}
                {detail.lastError !== undefined && (
                  <div className="perm-input">{detail.lastError}</div>
                )}
                {detail.resultPreviewJson !== undefined && (
                  <div className="perm-input">{detail.resultPreviewJson}</div>
                )}
                <div className="field">
                  <label>Disposition</label>
                  <select
                    value={disposition}
                    onChange={(event) =>
                      setDisposition(event.target.value as CsvDisposition)
                    }
                  >
                    <option value="confirmed_committed">
                      confirmed_committed: the effect is real and desired
                    </option>
                    <option value="confirmed_no_effect">
                      confirmed_no_effect: nothing actually changed
                    </option>
                    <option value="remains_unknown">
                      remains_unknown: cannot verify
                    </option>
                  </select>
                </div>
                <div className="field">
                  <label>Reason (required evidence)</label>
                  <input
                    type="text"
                    value={reason}
                    placeholder="why this disposition holds"
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
                {detail.evidenceSha256 === null && (
                  <p className="dialog-sub" style={{ color: "var(--err)" }}>
                    No evidence digest exposed: the daemon refuses resolution
                    without verifiable evidence.
                  </p>
                )}
              </>
            )}
            {error !== null && (
              <p className="dialog-sub" style={{ color: "var(--err)" }}>{error}</p>
            )}
            <div className="dialog-actions">
              <button className="btn-secondary" onClick={() => setView({ kind: "list" })}>
                Back
              </button>
              <button
                className="btn-primary"
                disabled={busy || detail === null || detail.evidenceSha256 === null}
                onClick={() => void resolve()}
              >
                {busy ? "Resolving…" : "Resolve review"}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalOverlay>
  );
}
