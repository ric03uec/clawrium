/** Nonvisual DOM/component integration tests. JSDOM supplies no layout or font fidelity. */
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Catalogue from "@/app/catalogue/page";
import Layout from "@/app/layout";
import HostsPage from "@/app/hosts/page";
import SettingsPreview from "@/app/settings/page";
import SignInPreview from "@/app/sign-in/page";
import { PRIMITIVE_IDS } from "@/design-system/_registry";

describe("GUI preview DOM composition", () => {
  it("places the supplied design-system scope on the shared body root without a viewport inset", () => {
    const html = renderToStaticMarkup(
      <Layout>
        <div data-testid="route-content">Route content</div>
      </Layout>,
    );
    expect(html).toContain(
      '<body class="iteration-design-system" style="padding:0">',
    );
    expect(html).toContain('<div data-testid="route-content">Route content</div>');
  });

  it("renders every registry primitive with its upstream component id and opens the real dialog", async () => {
    const user = userEvent.setup();
    render(<Catalogue />);
    const renderedIds = new Set(
      [...document.querySelectorAll<HTMLElement>("[data-i7n-component]")].map(
        (element) => element.dataset.i7nComponent,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    expect(screen.getByRole("dialog", { name: "Catalogue dialog" })).toHaveAccessibleName("Catalogue dialog");
    expect(screen.getByText("Dialog content")).toBeVisible();
    for (const element of document.querySelectorAll<HTMLElement>("[data-i7n-component]")) renderedIds.add(element.dataset.i7nComponent);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Open confirmation" }));
    expect(screen.getByRole("dialog", { name: "Catalogue confirmation" })).toBeVisible();
    for (const element of document.querySelectorAll<HTMLElement>("[data-i7n-component]")) renderedIds.add(element.dataset.i7nComponent);
    expect(PRIMITIVE_IDS).toHaveLength(41);
    for (const id of PRIMITIVE_IDS) expect(renderedIds).toContain(id);
  });

  it("changes catalogue tabs and filters/sorts the real data table", async () => {
    const user = userEvent.setup();
    render(<Catalogue />);
    await user.click(screen.getByRole("tab", { name: "States" }));
    expect(screen.getByRole("tab", { name: "States" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const table = screen.getByRole("region", { name: "Preview agents" });
    await user.type(
      screen.getByRole("searchbox", { name: "Search Preview agents" }),
      "Nova",
    );
    expect(within(table).getByText("Nova")).toBeVisible();
    expect(within(table).queryByText("Atlas")).not.toBeInTheDocument();
    await user.clear(
      screen.getByRole("searchbox", { name: "Search Preview agents" }),
    );
    fireEvent.click(within(table).getByRole("button", { name: /Name/ }));
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Atlas");
  });

  it("composes the approved plain shell, footer, placeholders, and fixed-admin preview", () => {
    const { rerender } = render(<HostsPage />);
    for (const [name, href] of [
      ["Hosts", "/hosts"],
      ["Agents", "/agents"],
      ["Providers", "/providers"],
      ["Integrations", "/integrations"],
      ["Settings", "/settings"],
    ])
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/ric03uec/clawrium",
    );
    expect(screen.getByText("Configuration")).toBeVisible();
    expect(screen.getByText("Agent fleet manager")).toBeVisible();
    expect(document.querySelector('[data-nav-style="plain"]')).toBeTruthy();
    expect(screen.getByLabelText("Collapse sidebar")).toBeEnabled();
    expect(screen.getByText(/v26\.12\.2/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Hosts" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getAllByText(/Explicitly enrolled Ubuntu x86_64 test hosts only/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Enroll test host" })).toBeVisible();
    expect(
      document.querySelector('[data-i7n-name="preview.sidebar.settings"]'),
    ).toBeTruthy();
    rerender(<SettingsPreview />);
    expect(screen.getByLabelText("Current password")).toBeVisible();
    expect(screen.getByText("Change password")).toBeVisible();
    rerender(<SignInPreview />);
    expect(screen.getByLabelText("Administrator username")).toHaveAttribute(
      "autocomplete",
      "username",
    );
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
    expect(
      screen.getByRole("button", { name: "Sign in" }),
    ).toBeEnabled();
  });
});
