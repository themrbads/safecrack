import { useSyncExternalStore } from "react";
import * as theme from "../../lib/theme";

/** The theme preference ("system", "light" or "dark") and the theme showing now. */
export function useTheme() {
  const pref = useSyncExternalStore(theme.subscribe, theme.getPref);
  const shown = useSyncExternalStore(theme.subscribe, theme.getTheme);
  return { pref, shown };
}
