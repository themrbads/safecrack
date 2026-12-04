import { useEffect, useRef } from "react";
import { setVault, type Lamp } from "../lib/vault";

/** The vault door. Lamps: "" unset, "y", "n", "hit", "miss". */
export function Vault({ lamps = [], progress = null, className = "" }: { lamps?: Lamp[]; progress?: number | null; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const key = lamps.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `lamps`
  useEffect(() => {
    if (ref.current) setVault(ref.current, { lamps, progress });
  }, [key, progress]);
  return <div ref={ref} className={`vault ${className}`} aria-hidden="true" />;
}
