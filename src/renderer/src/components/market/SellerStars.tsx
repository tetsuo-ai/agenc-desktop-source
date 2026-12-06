import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

/** The stars a buyer gave a job the person's agent did (rt5 A 1: the seller's view showed none). */
export function SellerStars({ job }: { job: Pick<JobView, "role" | "rating"> }) {
  if (job.role !== "working" || job.rating == null) return null;
  return <p className="market-seller-stars">The buyer gave this job {job.rating === 1 ? "1 star" : `${job.rating} stars`} of 5.</p>;
}

/** The same stars on the seller's Working on row, so they show without opening the job (w11 2). */
export function sellerRowStars(job: Pick<JobView, "role" | "rating">): string | null {
  if (job.role !== "working" || job.rating == null) return null;
  return `${job.rating === 1 ? "1 star" : `${job.rating} stars`} from the buyer`;
}
