"use strict";
(() => {
  const { state, request, query, element, run, status } = window.localVault;
  const { permitted, mutation, editing } = window.localReview;
  const $ = (id) => document.getElementById(id);
  let connection = null,
    generation = 0,
    pending = false,
    signature = "";
  const active = (value) =>
    value && ["starting", "waiting", "connected"].includes(value.state);
  function access() {
    const bank = $("bank-view").value;
    $("bank-connect").hidden = !bank;
    $("bank-connect-start").disabled =
      !state.localBankConnections ||
      !permitted() ||
      pending ||
      active(connection);
    $("bank-connect-client").disabled = pending || active(connection);
    $("bank-connect-note").textContent = !state.localBankConnections
      ? "On Mac, reopen the vault with Review memories in the launcher. From a terminal, use vault browse --review."
      : !permitted()
        ? "Enable editing for this account, then explicitly open a connection for the selected bank."
        : `Only ${bank || "the selected bank"} · one client · at most five minutes, including connected use. Closing this viewer process ends access.`;
  }
  async function copy(value, button) {
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = "Copied";
    } catch {
      status("Select and copy the displayed command.");
    }
  }
  function command(title, value, host) {
    const label = element("label", title);
    const input = element("textarea");
    input.readOnly = true;
    input.rows = 3;
    input.value = value;
    input.setAttribute("aria-label", title);
    const button = element("button", "Copy command", "quiet");
    button.type = "button";
    button.setAttribute("aria-label", `Copy ${title.toLowerCase()}`);
    button.addEventListener("click", () => copy(value, button));
    host.append(label, input, button);
  }
  function render() {
    access();
    const next = JSON.stringify(connection);
    if (signature === next) return;
    signature = next;
    const host = $("bank-connect-state");
    host.replaceChildren();
    if (!connection) return;
    const name = connection.client === "claude" ? "Claude Code" : "Gemini CLI";
    host.append(
      element(
        "p",
        `${name} · ${connection.name} · ${connection.state} · expires ${new Date(connection.expiresAt).toLocaleTimeString()}`,
        "bank-link-status",
      ),
    );
    if (connection.state === "waiting") {
      host.append(
        element(
          "p",
          "Run the registration command in the intended project directory. It creates a fresh project-scoped alias; this app does not run it or change your configuration. Keep this one-use path private.",
          "fineprint",
        ),
      );
      command("Register in this project", connection.registration, host);
      host.append(
        element(
          "p",
          "Start or reload the selected client, then use its normal MCP approval controls. A status/health check may consume the one-use connection; open a fresh one before another client session.",
          "fineprint",
        ),
      );
      const advanced = element("details");
      advanced.append(element("summary", "Manual stdio command"));
      command("Attach to this one-use reader", connection.attach, advanced);
      host.append(advanced);
    }
    if (active(connection)) {
      const stop = element("button", "Revoke bank connection", "quiet");
      stop.type = "button";
      stop.addEventListener("click", () =>
        run(async () => {
          const old = connection;
          const result = await request("/api/bank-link/revoke", {
            account: old.account,
            name: old.name,
            id: old.id,
          });
          if (connection?.id === old.id) {
            connection = result.connection;
            render();
          }
        }),
      );
      host.append(stop);
    } else
      host.append(
        element(
          "p",
          "Access has ended. Wording already retrieved by the client is outside the vault. Open a new connection only when you want another session.",
          "fineprint",
        ),
      );
    if (connection.remove) {
      const cleanup = element("details");
      cleanup.append(element("summary", "Remove this project entry afterward"));
      command("Remove the entry you registered", connection.remove, cleanup);
      host.append(cleanup);
    }
  }
  async function refresh() {
    if (
      pending ||
      !state.account ||
      !$("bank-view").value ||
      !state.localBankConnections
    )
      return;
    const revision = generation;
    const result = await request(
      query("/api/bank-link", {
        account: state.account,
        name: $("bank-view").value,
      }),
    );
    if (revision === generation) {
      connection = result.connection;
      render();
    }
  }
  function clear() {
    const old = connection;
    generation++;
    connection = null;
    signature = "";
    render();
    if (active(old))
      run(() =>
        request("/api/bank-link/revoke", {
          account: old.account,
          name: old.name,
          id: old.id,
        }),
      );
  }
  $("bank-connect-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() =>
      editing(async () => {
        if (!permitted() || active(connection) || pending) return;
        pending = true;
        access();
        const revision = ++generation;
        let uncertain = false;
        try {
          const result = await mutation("/api/bank-link/start", {
            name: $("bank-view").value,
            client: $("bank-connect-client").value,
          });
          if (revision === generation) connection = result.connection;
          else if (active(result.connection))
            await request("/api/bank-link/revoke", {
              account: result.connection.account,
              name: result.connection.name,
              id: result.connection.id,
            });
        } catch (error) {
          uncertain = true;
          throw error;
        } finally {
          pending = false;
          render();
          if (uncertain && revision === generation) run(refresh);
        }
      }),
    );
  });
  $("bank-view").addEventListener("change", clear);
  document.addEventListener("vault:bank", () => {
    if (
      connection &&
      (connection.account !== state.account ||
        connection.name !== $("bank-view").value)
    )
      clear();
    else access();
    run(refresh);
  });
  document.addEventListener("vault:account", clear);
  document.addEventListener("vault:permission", () => {
    access();
    if (!permitted() && active(connection)) clear();
  });
  document.addEventListener("vault:ready", access);
  setInterval(() => {
    if (active(connection)) run(refresh);
  }, 1000);
  window.addEventListener("pagehide", () => {
    if (active(connection))
      navigator.sendBeacon(
        "/api/bank-link/revoke",
        new Blob(
          [
            JSON.stringify({
              account: connection.account,
              name: connection.name,
              id: connection.id,
            }),
          ],
          { type: "application/json" },
        ),
      );
  });
})();
