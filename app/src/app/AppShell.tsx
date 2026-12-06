import { Component, lazy, type ReactNode, Suspense, useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { Brand } from "../components/Brand";
import { Icon } from "../components/Icon";
import { Vault } from "../components/Vault";
import { ErrorState, Notice, Skeleton, SkeletonGroup, Toast } from "../components/ui";
import { NotificationBell } from "../features/notifications/NotificationBell";
import { LevelChip } from "../features/progression/LevelChip";
import { UnlockToasts } from "../features/progression/UnlockToasts";
import { RevealHost } from "../features/reveal/RevealHost";
import { useTheme } from "../features/settings/useTheme";
import { identify, track } from "../lib/analytics";
import { API, apiOverridden, clearApiOverride } from "../lib/api";
import { reportError } from "../lib/errors";
import { useFlag } from "../lib/flags";
import { usdc } from "../lib/format";
import { readJson, writeJson } from "../lib/storage";
import * as theme from "../lib/theme";
import { useInstall } from "../lib/useInstall";
import { claimFaucet, undoBuy } from "../state/actions";
import { startClock } from "../state/clock";
import { useVaultPool } from "../features/modes/store";
import { useGameState, usePlayer } from "../state/game";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { useWalletStore } from "../state/wallet";
import { TABS } from "./tabs";

const LiveLink = lazy(() => import("./LiveLink"));
/** The VaultRoom socket lives on the Worker, next to /api/v1/game (not on the old round server). */
const liveOrigin = API.endsWith("/api/v1/game") ? new URL(API, location.href).origin : null;

/** A screen that throws shows this instead of a blank page, and the error is reported. A header extra
 *  (bell, level chip) passes `fallback={null}` so it simply disappears instead of taking the app down. */
class ScreenBoundary extends Component<{ children: ReactNode; path: string; fallback?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    reportError(err, "screen");
  }
  componentDidUpdate(prev: { path: string }) {
    if (prev.path !== this.props.path && this.state.failed) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <ErrorState art={<Vault />} title="Something went wrong on this screen." retryLabel="Reload" onRetry={() => location.reload()}>
        Your tickets and wallet are safe.
      </ErrorState>
    );
  }
}

function Toasts() {
  const toast = useUi((u) => u.toast);
  const set = useUi((u) => u.set);
  useEffect(() => {
    if (!toast || toast.kind === "bad") return;
    const id = setTimeout(() => set({ toast: null }), 5000);
    return () => clearTimeout(id);
  }, [toast, set]);
  return (
    <>
      <div className="toast-slot" role="status">
        {toast?.kind === "ok" && <Toast key={toast.id}>{toast.text}</Toast>}
      </div>
      <div className="toast-slot" role="alert">
        {toast?.kind === "bad" && (
          <Toast key={toast.id} kind="bad" onDismiss={() => set({ toast: null })}>
            {toast.text}
          </Toast>
        )}
      </div>
    </>
  );
}

/** Runs once for the whole app: the clock, wallet reconnect, Escape to undo, analytics identity. */
function useAppEffects(owner: string) {
  useEffect(() => startClock(), []);
  useEffect(() => {
    void useWalletStore.getState().reconnect();
    // A brand-new burner counts as a connect; reopening the app with the same one doesn't.
    if (useWalletStore.getState().burnerNew) track("wallet_connected", { kind: "burner", new: true });
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && useUi.getState().queued) {
        e.preventDefault();
        undoBuy();
      }
    };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, []);
  useEffect(() => {
    identify(owner, { wallet_kind: useWalletStore.getState().connected ? "standard" : "burner" });
  }, [owner]);
}

/** First visit: fund the new burner without asking, so the first ticket is one screen away.
 *  A connected wallet is the player's own; they claim play-USDC with the button if they want it. */
function useAutoFund(owner: string, me: { hasTokenAccount: boolean; usdc: number } | null) {
  const funding = useUi((u) => u.funding);
  const burner = useWalletStore((w) => !w.connected);
  useEffect(() => {
    if (!burner || !me || me.hasTokenAccount || funding) return;
    const key = `safecrack.funded.${owner}`;
    if (readJson(key, false)) return;
    writeJson(key, true);
    void claimFaucet(true);
  }, [me, owner, funding, burner]);
  useEffect(() => {
    if (funding === "done" && (me?.usdc ?? 0) > 0) useUi.getState().set({ funding: null });
  }, [me, funding]);
}

export function AppShell() {
  const { s, error, refetch, owner } = useGameState();
  // A special vault is loading its own state (the main pool's is no longer kept in its place): its
  // page shows its own skeleton, and must stay mounted or it would deselect itself and reload.
  const vaultOpen = useVaultPool((v) => v.pool) !== null;
  const me = usePlayer(s, owner);
  const { funding, busy } = useUi();
  const { sound, toggleSound } = useSettings();
  const { shown: shownTheme } = useTheme();
  const { canInstall, install } = useInstall();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useAppEffects(owner);
  useAutoFund(owner, me);
  const realtime = useFlag("realtime_vaults") && liveOrigin && s;
  const discussOn = useFlag("discussions");
  const insights = useFlag("insights");
  const progression = useFlag("progression");
  const tab = pathname === "/" ? "play" : (pathname.split("/")[1] ?? "play");

  return (
    <div className={`app tab-${tab}`}>
      {realtime && (
        <Suspense fallback={null}>
          <LiveLink pool={s.pool.address} apiOrigin={liveOrigin} />
        </Suspense>
      )}
      <header className="top">
        <div className="top-in">
          <Brand />
          <nav className="tabs" aria-label="Main">
            {TABS.map((t) => (
              <NavLink key={t.path} to={t.path} end className="tab">
                <Icon name={t.icon} />
                <span>{t.label}</span>
              </NavLink>
            ))}
            {discussOn && (
              <NavLink to="/discuss" className="tab">
                <Icon name="Discuss" />
                <span>Discuss</span>
              </NavLink>
            )}
            {insights && (
              <NavLink to="/insights" className="tab">
                <Icon name="Insights" />
                <span>Insights</span>
              </NavLink>
            )}
          </nav>
          <div className="top-end">
            {canInstall && (
              <button type="button" className="btn btn-ghost btn-small install" onClick={() => void install()}>
                Install
              </button>
            )}
            <ScreenBoundary path={pathname} fallback={null}>
              <NotificationBell />
            </ScreenBoundary>
            <button
              type="button"
              className="icon-btn theme-btn"
              aria-pressed={shownTheme === "dark"}
              onClick={theme.toggle}
              title="Light or dark"
            >
              <Icon name="Sun" className="icon-sun" />
              <Icon name="Moon" className="icon-moon" />
              <span className="visually-hidden">Dark theme</span>
            </button>
            <button type="button" className="icon-btn" aria-pressed={sound} onClick={toggleSound} title={sound ? "Sound on" : "Sound off"}>
              <Icon name={sound ? "SoundOn" : "SoundOff"} />
              <span className="visually-hidden">Sound</span>
            </button>
            {progression && (
              <ScreenBoundary path={pathname} fallback={null}>
                <LevelChip />
              </ScreenBoundary>
            )}
            <button type="button" className="balance" onClick={() => navigate("/you")}>
              <span className="visually-hidden">Balance </span>
              <span className="num">{usdc(me?.usdc ?? 0)}</span>
              <span className="balance-unit">play-USDC</span>
            </button>
          </div>
        </div>
      </header>

      {apiOverridden && (
        <Notice
          tone="signal"
          className="api-banner"
          action={
            <button type="button" className="btn-link" onClick={clearApiOverride}>
              Use the real server
            </button>
          }
        >
          Test server: <span className="mono">{new URL(API).host}</span>. Only use it if you trust whoever sent the link.
        </Notice>
      )}
      {!s && !error && !vaultOpen && (
        <div className="skeleton">
          <SkeletonGroup>
            <Skeleton h={480} block />
          </SkeletonGroup>
          <Skeleton className="sk-rail" h={420} block />
        </div>
      )}
      {error && !s && !vaultOpen && (
        <ErrorState art={<Vault />} title="Can't reach the Safecrack vault server right now." onRetry={() => void refetch()}>
          Your tickets and wallet are safe.
        </ErrorState>
      )}

      {(s || vaultOpen) && (
        <main className="main">
          {funding === "working" && <Notice>Setting up your wallet with 50.00 play-USDC…</Notice>}
          {funding?.startsWith("failed") && (
            <Notice
              tone="danger"
              action={
                <button type="button" className="btn-link" onClick={() => void claimFaucet()} disabled={busy}>
                  Try again
                </button>
              }
            >
              Couldn't fund your wallet ({funding.slice(8)}).
            </Notice>
          )}
          <ScreenBoundary path={pathname}>
            <Outlet />
          </ScreenBoundary>
        </main>
      )}

      {s && <RevealHost s={s} />}
      <Toasts />
      {progression && <UnlockToasts />}
    </div>
  );
}
