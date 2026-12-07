import { expect, test } from "@playwright/test";
import { installOrigin, installTarget } from "./fixtures/web-target";

test("signed-out project access keeps the deep link and offers the fictional sample", async ({ page }) => {
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { user: null } }));
  const destination = "/projects/?id=pilot%2Fstudy#project-people-head";
  await page.goto(destination);
  const gate = page.locator(".main-content");
  await expect(gate.getByRole("heading", { name: "Sign in to open Projects" })).toBeVisible();
  await expect(gate).toContainText("Invitations in Projects");
  for (const [label, path] of [
    ["Sign in", "/login/"],
    ["Create an account", "/register/"],
  ]) {
    await expect(gate.getByRole("link", { name: label, exact: true })).toHaveAttribute(
      "href",
      path + "?next=" + encodeURIComponent(destination),
    );
  }
  await expect(gate.getByRole("link", { name: "Set up SharedMind in ChatGPT" })).toHaveAttribute("href", "/install/#chatgpt");
  await gate.getByRole("link", { name: "Try the sample project" }).click();
  await expect(page.getByRole("heading", { name: "Tideway field guide" })).toBeVisible();
  await page.getByRole("navigation", { name: "Project setup" }).getByRole("link", { name: "Set up SharedMind in ChatGPT" }).click();
  await expect(page).toHaveURL(/\/install\/#chatgpt$/);
  await expect(page.getByText(installOrigin + "/mcp", { exact: true })).toBeVisible();
  await page.goto("/conversations/");
  await expect(page.getByRole("heading", { name: "Your connections are private." })).toBeVisible();
});

for (const hasMember of [false, true]) {
  test(
    "invite guide distinguishes " + (hasMember ? "all connections invited" : "no accepted connections"),
    async ({ page }) => {
      const owner = { agentId: "ada", displayName: "Ada", handle: "ada" };
      const peer = { agentId: "bea", displayName: "Bea", handle: "bea" };
      const project = { id: "pilot", title: "Pilot study", role: "owner", owner, revision: 1 };
      await page.route("**/api/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        const responses: Record<string, unknown> = {
          "/api/auth/session": { user: { id: "ada", username: "ada" } },
          "/api/projects/pilot": {
            project,
            entries: [],
            members: hasMember ? [{ id: "member", person: peer, role: "editor", state: "invited" }] : [],
          },
          "/api/connections": {
            connections: [{ ...peer, id: "link", state: hasMember ? "active" : "revoked" }],
          },
        };
        return route.fulfill({ json: responses[path] ?? {} });
      });
      await page.goto("/projects/?id=pilot");
      await page.getByRole("button", { name: "Invite a connection" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText(
        hasMember
          ? "Every accepted connection is already a member"
          : "You don’t have an accepted connection yet.",
      );
      await expect(dialog.getByRole("link", { name: "Connections", exact: true })).toHaveAttribute(
        "href",
        "/connections/",
      );
      await expect(dialog.getByRole("listitem")).toHaveCount(2);
      await expect(dialog).toContainText("Invitations in Projects");
    },
  );
}
test("the install guide directs Codex project readers to the project key before marketplace setup", async ({
  page,
}) => {
  await page.goto("/install/");
  if (installTarget === "development") {
    await expect(page.getByRole("heading", { name: "Local MCP connection" })).toBeVisible();
    return;
  }
  const nav = page.getByRole("navigation", { name: "Installation methods" });
  const links = await nav.getByRole("link").allTextContents();
  expect(links).toContain("Connect Codex or another agent to a project");
  if (installTarget === "production") {
    expect(links.indexOf("Connect Codex or another agent to a project")).toBeLessThan(links.indexOf("Managed marketplace"));
  } else {
    expect(links).not.toContain("Managed marketplace");
  }
  await nav.getByRole("link", { name: "Connect Codex or another agent to a project" }).click();
  await expect(page).toHaveURL(/#projects$/);
  const section = page.locator("section#projects");
  await expect(section).toContainText("create a read-only key");
  const existingConnection = section.locator("p").filter({ hasText: "Invite a connection" });
  await expect(existingConnection).toContainText("Invitations in Projects");
  await expect(section.getByRole("link", { name: "connect your own SharedMind account" })).toHaveAttribute("href", "#chatgpt");
});
