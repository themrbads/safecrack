// The shared parts: what screen readers and keyboards rely on.
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import {
  Avatar,
  Button,
  CodeBlock,
  Table,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  ListRow,
  Sheet,
  Switch,
  TabPanel,
  Tabs,
} from "./index";

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("Button", () => {
  it("is type=button by default and blocks clicks while loading", () => {
    const click = vi.fn();
    wrap(
      <Button loading onClick={click}>
        Send
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Send" });
    expect(b).toHaveProperty("type", "button");
    expect(b).toHaveProperty("disabled", true);
    expect(b.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(b);
    expect(click).not.toHaveBeenCalled();
  });
  it("a toggle button exposes aria-pressed", () => {
    wrap(<Button aria-pressed>Hold was right</Button>);
    expect(screen.getByRole("button", { name: "Hold was right" }).getAttribute("aria-pressed")).toBe("true");
  });
  it("IconButton takes its name from label", () => {
    wrap(<IconButton icon="Search" label="Search" />);
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
  });
});

describe("Field", () => {
  it("links label, hint and error to the control and marks it invalid", () => {
    wrap(
      <Field label="Handle" hint="Letters only" error="Too short" required>
        {(p) => <Input {...p} />}
      </Field>,
    );
    const input = screen.getByLabelText("Handle");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-required")).toBe("true");
    const described = input.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described).toHaveLength(2);
    expect(document.getElementById(described[1] ?? "")?.textContent).toBe("Too short");
  });
  it("adds no aria when there is nothing to say", () => {
    wrap(<Field label="Name">{(p) => <Input {...p} />}</Field>);
    const input = screen.getByLabelText("Name");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });
});

function Demo() {
  const [v, setV] = useState("a");
  return (
    <>
      <Tabs
        idBase="t"
        label="Pick"
        value={v}
        onChange={setV}
        items={[
          { id: "a", label: "A" },
          { id: "b", label: "B", disabled: true },
          { id: "c", label: "C" },
        ]}
      />
      <TabPanel idBase="t" id="a" value={v}>
        panel a
      </TabPanel>
      <TabPanel idBase="t" id="c" value={v}>
        panel c
      </TabPanel>
    </>
  );
}

describe("Tabs", () => {
  it("moves with the arrow keys, skips disabled tabs, keeps one tab stop", () => {
    wrap(<Demo />);
    const a = screen.getByRole("tab", { name: "A" });
    expect(a.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "C" }).getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(a, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "C" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("panel c");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("t-tab-c");
    fireEvent.keyDown(screen.getByRole("tab", { name: "C" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "A" }).getAttribute("aria-selected")).toBe("true");
  });
});

function Host({ open, close }: { open: boolean; close: () => void }) {
  return (
    <>
      <button type="button">opener</button>
      <Sheet open={open} onClose={close} title="Report" footer={<Button>Send</Button>}>
        <input aria-label="why" />
      </Sheet>
    </>
  );
}

describe("Sheet", () => {
  it("is a named modal dialog, closes on Escape, and gives focus back", () => {
    const close = vi.fn();
    const { rerender } = render(<Host open={false} close={close} />);
    screen.getByText("opener").focus();
    rerender(<Host open close={close} />);
    const d = screen.getByRole("dialog", { name: "Report" });
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("why"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    rerender(<Host open={false} close={close} />);
    expect(document.activeElement).toBe(screen.getByText("opener"));
  });
  it("keeps Tab inside the dialog", () => {
    render(
      <Sheet open onClose={() => undefined} title="T" footer={<Button>Send</Button>}>
        <input aria-label="why" />
      </Sheet>,
    );
    const send = screen.getByRole("button", { name: "Send" });
    send.focus();
    fireEvent.keyDown(send, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });
  it("stacked sheets: Escape closes only the top one, and the page scroll comes back once", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const { rerender } = render(
      <>
        <Sheet open onClose={outer} title="Outer">
          <input aria-label="a" />
        </Sheet>
        <Sheet open onClose={inner} title="Inner">
          <input aria-label="b" />
        </Sheet>
      </>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    rerender(
      <>
        <Sheet open={false} onClose={outer} title="Outer" />
        <Sheet open onClose={inner} title="Inner" />
      </>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    rerender(
      <>
        <Sheet open={false} onClose={outer} title="Outer" />
        <Sheet open={false} onClose={inner} title="Inner" />
      </>,
    );
    expect(document.body.style.overflow).toBe("");
  });
});

describe("Switch, ListRow, EmptyState, Avatar", () => {
  it("Switch reports the next value", () => {
    const change = vi.fn();
    wrap(<Switch label="Alerts" checked={false} onChange={change} />);
    const s = screen.getByRole("switch", { name: "Alerts" });
    expect(s.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(s);
    expect(change).toHaveBeenCalledWith(true);
  });
  it("ListRow with a route is one link", () => {
    wrap(
      <ul>
        <ListRow title="Ada" meta="Level 7" to="/u/ada" />
      </ul>,
    );
    expect(screen.getByRole("link", { name: /Ada/ }).getAttribute("href")).toBe("/u/ada");
  });
  it("ErrorState announces itself and retries", () => {
    const retry = vi.fn();
    wrap(<ErrorState onRetry={retry} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });
  it("EmptyState without an error is not an alert", () => {
    wrap(<EmptyState title="Nothing yet" />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("Avatar falls back to initials", () => {
    wrap(<Avatar name="Ada Lovelace" />);
    expect(screen.getByRole("img", { name: "Ada Lovelace" }).textContent).toBe("AL");
  });
});

describe("CodeBlock", () => {
  it("copies what it shows and says so, and says when the browser refused", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    Object.assign(navigator, { clipboard: { writeText } });
    wrap(<CodeBlock label="Terminal" code="npm test" />);
    const b = screen.getByRole("button", { name: "Copy Terminal" });
    fireEvent.click(b);
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("npm test");
    fireEvent.click(b);
    expect(await screen.findByText("Select and copy")).toBeTruthy();
  });
});

describe("Table", () => {
  it("is a named, keyboard-reachable region with column and row headers", () => {
    wrap(<Table label="Limits" head={["Who", "Per minute"]} rows={[["No key", "20"]]} />);
    const region = screen.getByRole("region", { name: "Limits" });
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("columnheader", { name: "Per minute" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "No key" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "20" })).toBeTruthy();
  });
});
