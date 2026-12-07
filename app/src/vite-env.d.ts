/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_POSTHOG_KEY: string;
  readonly VITE_POSTHOG_HOST?: string;
  readonly VITE_SENTRY_DSN: string;
  readonly VITE_RELEASE?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** "1" keeps the /play/ui gallery in a production build (CI e2e only). */
  readonly VITE_UI_GALLERY?: string;
}
