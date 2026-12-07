// F9.2.08: builds the embed for a vault. The widget itself (the /embed/vault page and /embed.js)
// is served by the Worker; this only builds its URL and snippet, so it needs no key.
import { DEFAULT_BASE_URL } from "./http.js";

export interface PredictionCardOptions {
  /** A round id, or `current` (default) for the vault that is open now. */
  vault?: string;
  layout?: "compact" | "full";
  theme?: "light" | "dark" | "auto";
  /** Six-digit hex such as `#e0b04a`. Anything else is dropped. */
  accent?: string;
  /** Up to 24 characters. */
  brand?: string;
  lang?: string;
  /** Same origin as the API. */
  baseUrl?: string;
}

export class PredictionCard {
  private readonly o: PredictionCardOptions;
  constructor(options: PredictionCardOptions = {}) {
    this.o = options;
  }

  private base(): string {
    return (this.o.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  }

  private params(): URLSearchParams {
    const q = new URLSearchParams();
    q.set(
      "vault",
      /^(current|\d{1,20})$/.test(this.o.vault ?? "") ? (this.o.vault as string) : "current",
    );
    if (this.o.layout) q.set("layout", this.o.layout);
    if (this.o.theme) q.set("theme", this.o.theme);
    if (this.o.accent && /^#[0-9a-fA-F]{6}$/.test(this.o.accent)) q.set("accent", this.o.accent);
    if (this.o.brand) q.set("brand", this.o.brand.slice(0, 24));
    if (this.o.lang && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(this.o.lang)) q.set("lang", this.o.lang);
    return q;
  }

  /** The iframe page. */
  url(): string {
    return `${this.base()}/embed/vault?${this.params()}`;
  }

  /** Paste-ready HTML: the loader script and the placeholder it turns into an iframe. */
  html(): string {
    const attrs = [...this.params()]
      .map(
        ([k, v]) =>
          `data-${k}="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`,
      )
      .join(" ");
    return `<div data-safecrack="vault" ${attrs}></div>\n<script async src="${this.base()}/embed.js"></script>`;
  }
}
