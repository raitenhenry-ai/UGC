/* Accounts: connect and disconnect the social accounts videos post to. */

import { $, icons, PLATFORMS, esc, fmtDay, api, toast, initShell } from "./shell.js";

initShell({
  title: "Accounts",
  sub: "Where your UGC videos get published.",
});

// Surface OAuth results passed back via query params.
const params = new URLSearchParams(location.search);
if (params.get("connected")) {
  toast(`${PLATFORMS[params.get("connected")]?.[0] || params.get("connected")} connected!`);
  history.replaceState(null, "", "accounts.html");
} else if (params.get("connect_error")) {
  toast(params.get("connect_error"), "error");
  history.replaceState(null, "", "accounts.html");
}

async function load() {
  const data = await api("/api/accounts");
  $("#platforms").innerHTML = Object.entries(PLATFORMS).map(([key, [label, brand]]) => {
    const info = data.platforms[key] || { configured: false, accounts: [] };
    const rows = info.accounts.map((a) => {
      const health = a.status === "expired"
        ? `<span class="acct-badge err" title="Reconnect this account to keep posting">${icons.alert} Reconnect needed</span>`
        : a.status === "expiring"
          ? `<span class="acct-badge warn" title="Token expires ${fmtDay(a.expiresAt)}">${icons.clock} Expiring soon</span>`
          : "";
      const reconnect = a.status === "expired" || a.status === "expiring"
        ? `<a class="mini-btn" href="/auth/${key}" title="Reconnect">${icons.retry} Reconnect</a>`
        : "";
      return `
      <div class="top-row">
        <div class="top-meta">
          <div class="top-name"><span class="t">${esc(a.displayName || "(unnamed)")}</span>${health}</div>
          <div class="top-sub">connected ${fmtDay(a.connectedAt)}</div>
        </div>
        <div style="display:flex;gap:6px">
          ${reconnect}
          <button class="mini-btn danger" data-disconnect="${a.id}">${icons.trash} Disconnect</button>
        </div>
      </div>`;
    }).join("");

    return `<div class="plat-section" style="border:1px solid var(--border);border-radius:14px;padding:14px;margin-bottom:12px">
      <div class="plat-header" style="margin-bottom:${info.accounts.length ? "6px" : "0"}">
        <span class="plat-logo ${key}">${brand}</span>
        <div style="flex:1">
          <div class="plat-name">${label}</div>
          <div class="top-sub">${info.configured
            ? `${info.accounts.length}/${data.maxAccountsPerPlatform} account(s) connected`
            : `API credentials not set — add them to .env (callback: <code>${esc(data.redirectUris[key])}</code>)`}</div>
        </div>
        ${info.configured
          ? `<a class="btn btn-outline btn-sm" href="/auth/${key}">${icons.plus} Connect</a>`
          : ""}
      </div>
      ${rows}
    </div>`;
  }).join("");
}

$("#platforms").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-disconnect]");
  if (!btn) return;
  if (!confirm("Disconnect this account? Scheduled posts to it will stop.")) return;
  btn.disabled = true;
  try {
    await api(`/auth/accounts/${btn.dataset.disconnect}/disconnect`, { method: "POST" });
    toast("Disconnected");
    await load();
  } catch (err) {
    toast(String(err.message || err), "error");
    btn.disabled = false;
  }
});

load().catch((err) => {
  $("#platforms").innerHTML = `<div class="empty">Could not load: ${esc(err.message || err)}</div>`;
});
