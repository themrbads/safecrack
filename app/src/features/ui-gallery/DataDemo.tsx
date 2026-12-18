import { DataTable, Meter, Section, Stack } from "../../components/ui";

const rows = [
  { day: "Mon 1 Dec", players: 42, tickets: 118 },
  { day: "Tue 2 Dec", players: 51, tickets: 140 },
  { day: "Wed 3 Dec", players: 47, tickets: 129 },
];

/** The gallery entry for DataTable and Meter. */
export function DataDemo() {
  return (
    <Section title="Tables and meters">
      <Stack>
        <DataTable
          caption="Players by day"
          rows={rows}
          rowKey={(r) => r.day}
          columns={[
            { key: "day", label: "Day", render: (r) => r.day },
            { key: "players", label: "Players", align: "end", render: (r) => r.players },
            { key: "tickets", label: "Tickets", align: "end", render: (r) => r.tickets },
          ]}
        />
        <Meter label="Assistant" value={3200} max={10000} text="3,200 of 10,000" />
        <Meter label="Moderation" value={8100} max={10000} text="8,100 of 10,000 (high)" warnAt={0.7} />
      </Stack>
    </Section>
  );
}
