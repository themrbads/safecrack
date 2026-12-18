import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { PageHeader, Page, Skeleton, TabPanel, Tabs, type TabItem } from "../../components/ui";
import { currentAccount } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { Docs } from "./Docs";
import { EmbedBuilder } from "./EmbedBuilder";
import { Examples } from "./Examples";
import { Help } from "./Help";
import { Keys } from "./Keys";
import { Limits } from "./Limits";
import { Start } from "./Start";
import "./developers.css";

const SECTIONS = ["start", "keys", "docs", "embed", "limits", "examples", "help"] as const;
type Section = (typeof SECTIONS)[number];
const isSection = (v: string | undefined): v is Section => !!v && (SECTIONS as readonly string[]).includes(v);

/** /developers/:section. The Worker also answers 404 for this page while its own flag is off. */
export function DevelopersPage() {
  const { section } = useParams();
  const navigate = useNavigate();
  const embedOn = useFlag("embed_widget");
  const [wallet, setWallet] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    currentAccount()
      .then((w) => live && setWallet(w))
      .catch(() => live && setWallet(null));
    return () => {
      live = false;
    };
  }, []);

  if (section === undefined) return <Navigate to="/developers/start" replace />;
  if (!isSection(section) || (section === "embed" && !embedOn)) return <Navigate to="/developers/start" replace />;

  const items: TabItem[] = [
    { id: "start", label: "Start" },
    { id: "keys", label: "Keys" },
    { id: "docs", label: "API" },
    ...(embedOn ? [{ id: "embed", label: "Widget" }] : []),
    { id: "limits", label: "Limits" },
    { id: "examples", label: "Examples" },
    { id: "help", label: "Help" },
  ];
  const at = (id: Section) => ({ idBase: "dev", id, value: section });

  return (
    <Page width="wide">
      <PageHeader title="Developers" description="Read Safecrack's vaults from your own app, or put the live vault on your site." />
      <Tabs items={items} value={section} onChange={(id) => navigate(`/developers/${id}`)} label="Developer sections" idBase="dev" />
      <TabPanel {...at("start")}>
        <Start />
      </TabPanel>
      <TabPanel {...at("keys")}>{wallet === undefined ? <Skeleton h={96} block /> : <Keys wallet={wallet} />}</TabPanel>
      <TabPanel {...at("docs")}>
        <Docs />
      </TabPanel>
      <TabPanel {...at("embed")}>
        <EmbedBuilder />
      </TabPanel>
      <TabPanel {...at("limits")}>
        <Limits />
      </TabPanel>
      <TabPanel {...at("examples")}>
        <Examples />
      </TabPanel>
      <TabPanel {...at("help")}>
        <Help />
      </TabPanel>
    </Page>
  );
}
