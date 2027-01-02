import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

function validBuyerRating(job: Pick<JobView, "role" | "rating">): number | null {
  if (job.role !== "working" || typeof job.rating !== "number") return null;
  if (!Number.isInteger(job.rating) || job.rating < 1 || job.rating > 5) return null;
  return job.rating;
}

/** The stars a buyer gave a job the person's agent did (rt5 A 1: the seller's view showed none). */
export function SellerStars({ job }: { job: Pick<JobView, "role" | "rating"> }) {
  const rating = validBuyerRating(job);
  if (rating === null) return null;
  return <p className="market-seller-stars">The buyer gave this job {rating === 1 ? "1 star" : `${rating} stars`} of 5.</p>;
}

/** The same stars on the seller's Working on row, so they show without opening the job (w11 2). */
export function sellerRowStars(job: Pick<JobView, "role" | "rating">): string | null {
  const rating = validBuyerRating(job);
  if (rating === null) return null;
  return `${rating === 1 ? "1 star" : `${rating} stars`} from the buyer`;
}
