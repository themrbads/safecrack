import type { LegalDocument } from "./types";

export const cookies: LegalDocument = {
  slug: "cookies",
  title: "Cookie note",
  summary: "One cookie, to keep you signed in.",
  sections: [
    {
      heading: "The cookie we set",
      bullets: [
        "Name: __Host-sc_session.",
        "What it does: keeps you signed in after you sign in with your wallet. It holds a random token. It does not hold your wallet address.",
        "How long: 30 days, or until you sign out.",
        "How it is protected: HttpOnly (page scripts cannot read it), Secure (sent only over HTTPS) and SameSite=Lax (not sent with requests started by other sites).",
        "Without it you can still look around, but you cannot use features that need an account, such as chat and your settings.",
      ],
    },
    {
      heading: "Things stored in your browser",
      body: [
        "Safecrack also keeps small settings in your browser's local storage: your theme, sound choice, your burner wallet, and whether you confirmed you are 18 or older. These never leave your browser, except the confirmation, which is also recorded against your wallet when you sign in.",
      ],
    },
    {
      heading: "Analytics",
      body: [
        "PostHog analytics may set its own identifier in your browser's storage. It is off if your browser sends Do Not Track or Global Privacy Control. See the [privacy policy](/legal/privacy) for what it counts.",
      ],
    },
    {
      heading: "No advertising cookies",
      body: ["We do not use advertising or cross-site tracking cookies."],
    },
  ],
};
