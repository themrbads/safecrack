import "./share.css";
import type { ShareChannel } from "@safecrack/shared/share";
import { useEffect, useState } from "react";
import { Button, Field, Input, Row, Sheet, Stack } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { cardUrl, channels, shareTo, useShareSheet } from "./useShare";

const LABEL: Record<ShareChannel, string> = {
  native: "Share…",
  x: "Post on X",
  telegram: "Telegram",
  discord: "Copy for Discord",
  copy: "Copy link",
};

/** The share sheet. Mounted once in the app shell; renders nothing while the flag is off. */
export function ShareSheet() {
  const on = useFlag("sharing");
  const target = useShareSheet((s) => s.target);
  const close = useShareSheet((s) => s.close);
  const [cardOk, setCardOk] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new target gets a fresh try at its card
  useEffect(() => setCardOk(true), [target]);
  if (!on || !target) return null;
  const card = cardUrl(target);
  return (
    <Sheet open onClose={close} title={target.title} size="md">
      <Stack gap={4}>
        {card && cardOk && <img className="share-card" src={card} alt="" width={1200} height={630} onError={() => setCardOk(false)} />}
        <p className="share-text">{target.text}</p>
        <Row gap={2}>
          {channels().map((ch) => (
            <Button key={ch} variant={ch === "copy" ? "primary" : "secondary"} data-channel={ch} onClick={() => void shareTo(ch, target)}>
              {LABEL[ch]}
            </Button>
          ))}
        </Row>
        <Field label="Link">
          {(p) => <Input {...p} readOnly value={target.url} className="mono" onFocus={(e) => e.currentTarget.select()} />}
        </Field>
      </Stack>
    </Sheet>
  );
}
