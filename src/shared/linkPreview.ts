export interface LinkPreview {
  readonly kind: "page" | "post" | "video";
  readonly url: string;
  readonly siteName?: string;
  readonly title?: string;
  readonly description?: string;
  readonly image?: string;
  readonly favicon?: string;
  readonly author?: string;
  readonly handle?: string;
  readonly date?: string;
}
