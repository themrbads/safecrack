// DataTable and Meter: what screen readers and keyboards rely on.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DataTable, Meter } from "./index";

type Row = { day: string; n: number };
const rows: Row[] = [
  { day: "2026-12-01", n: 4 },
  { day: "2026-12-02", n: 9 },
];

describe("DataTable", () => {
  it("is a named, keyboard-reachable region with a captioned table and row headers", () => {
    render(
      <DataTable
        caption="Players by day"
        rows={rows}
        rowKey={(r) => r.day}
        columns={[
          { key: "day", label: "Day", render: (r) => r.day },
          { key: "n", label: "Players", align: "end", render: (r) => r.n },
        ]}
      />,
    );
    const region = screen.getByRole("region", { name: "Players by day" });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(within(region).getByRole("table", { name: "Players by day" })).toBeTruthy();
    expect(within(region).getByRole("columnheader", { name: "Players" })).toBeTruthy();
    expect(within(region).getByRole("rowheader", { name: "2026-12-02" })).toBeTruthy();
    expect(within(region).getByRole("cell", { name: "9" }).className).toContain("r");
  });
});

describe("Meter", () => {
  it("writes the number out and caps the bar between 0 and 100%", () => {
    const { container, rerender } = render(<Meter label="Neurons" value={3200} max={10000} text="3,200 of 10,000" />);
    expect(screen.getByText("3,200 of 10,000")).toBeTruthy();
    expect(container.querySelector<HTMLElement>(".ui-meter-fill")?.style.getPropertyValue("--share")).toBe("32.0%");
    expect(container.querySelector(".ui-meter")?.hasAttribute("data-high")).toBe(false);
    rerender(<Meter label="Neurons" value={9000} max={10000} text="busy" />);
    expect(container.querySelector(".ui-meter")?.hasAttribute("data-high")).toBe(false);
    rerender(<Meter label="Neurons" value={99999} max={10000} text="over" warnAt={0.7} />);
    expect(container.querySelector<HTMLElement>(".ui-meter-fill")?.style.getPropertyValue("--share")).toBe("100.0%");
    expect(container.querySelector(".ui-meter")?.hasAttribute("data-high")).toBe(true);
    rerender(<Meter label="Neurons" value={5} max={0} text="no cap" />);
    expect(container.querySelector<HTMLElement>(".ui-meter-fill")?.style.getPropertyValue("--share")).toBe("0.0%");
  });
});
