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
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Catalogue dialog");
    expect(screen.getByText("Dialog content")).toBeVisible();
    const renderedIds = new Set(
      [...document.querySelectorAll<HTMLElement>("[data-i7n-component]")].map(
        (element) => element.dataset.i7nComponent,
      ),
    );
    expect(PRIMITIVE_IDS).toHaveLength(37);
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

  it("composes shell navigation, Settings footer, placeholders, and fixed-admin preview", () => {
    const { rerender } = render(<HostsPage />);
    for (const [name, href] of [
      ["Hosts", "/hosts"],
      ["Agents", "/agents"],
      ["Providers", "/providers"],
      ["Integrations", "/integrations"],
      ["Settings", "/settings"],
    ])
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    expect(screen.getByRole("link", { name: "Hosts" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText(/fleet management is out of scope/)).toBeVisible();
    expect(
      document.querySelector('[data-i7n-name="preview.sidebar.settings"]'),
    ).toBeTruthy();
    rerender(<SettingsPreview />);
    expect(
      screen.getByText(
        "No account-management or password action is wired on this route.",
      ),
    ).toBeVisible();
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
      screen.getByRole("button", { name: "Sign in (preview only)" }),
    ).toBeDisabled();
  });
});
