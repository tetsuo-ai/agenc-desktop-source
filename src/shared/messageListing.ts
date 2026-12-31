/** Only display words and one-use button IDs cross into Settings. */
export interface ListingPage {
  id: string;
  label: string;
  state: "off" | "public" | "other" | "inUse";
  name?: string;
  oldCode?: true;
  publish?: string;
  remove?: string;
}

export interface ListingView {
  pages: ListingPage[];
  notice?: string;
  busy?: boolean;
  retryAt?: number;
  waitingForMarket?: boolean;
}
