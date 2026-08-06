import { Router } from "express";
import crypto from "node:crypto";
import config from "../config.js";
import { q1, run as dbRun } from "../db.js";
import { createState, consumeState } from "../oauthState.js";
import * as youtube from "../platforms/youtube.js";
import * as instagram from "../platforms/instagram.js";
import * as tiktok from "../platforms/tiktok.js";
import * as facebook from "../platforms/facebook.js";
import * as x from "../platforms/x.js";
import * as threads from "../platforms/threads.js";
import * as pinterest from "../platforms/pinterest.js";
import * as linkedin from "../platforms/linkedin.js";

const platforms = { youtube, instagram, tiktok, facebook, x, threads, pinterest, linkedin };
const router = Router();

router.get("/:platform", async (req, res) => {
  const name = req.params.platform;
  const platform = platforms[name];
  if (!platform) return res.status(404).send("Unknown platform");
  if (!platform.isConfigured()) {
    return res.status(400).send(`${name} API credentials are not set - see .env.example`);
  }
  // The per-platform cap is enforced in the callback, not here: re-authorizing
  // an account that is already linked refreshes it in place without consuming
  // a slot, and blocking up front would make a full set of accounts
  // impossible to reconnect once their tokens expire.

  // X uses OAuth 2.0 PKCE: stash the verifier with the state.
  const extras = {};
  let stateData = null;
  if (name === "x") {
    const verifier = crypto.randomBytes(32).toString("base64url");
    extras.codeChallenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    stateData = { codeVerifier: verifier };
  }

  // Facebook silently reuses the first grant's Page selection on re-login,
  // so Pages added later never make it into the token. Wiping the grant
  // before each connect forces the full Page picker to show again. The old
  // Page tokens die here and are re-minted when the login completes - so
  // finish the dialog once started.
  if (name === "facebook") {
    const row = await q1("SELECT access_token FROM accounts WHERE platform = 'facebook' LIMIT 1");
    if (row) await facebook.resetGrant(row.access_token).catch(() => {});
  }

  res.redirect(platform.authUrl(createState(name, stateData), extras));
});

router.get("/:platform/callback", async (req, res) => {
  const name = req.params.platform;
  const platform = platforms[name];
  if (!platform) return res.status(404).send("Unknown platform");

  const { code, state, error, error_description: errorDescription } = req.query;
  if (error) {
    return res.redirect(`/accounts.html?connect_error=${encodeURIComponent(errorDescription || error)}`);
  }
  const stateCheck = consumeState(state, name);
  if (!code || !stateCheck.ok) {
    return res.redirect(`/accounts.html?connect_error=${encodeURIComponent("Invalid OAuth state, try again")}`);
  }

  try {
    // Most platforms return one account; Facebook returns every managed Page.
    const result = await platform.handleCallback(code, stateCheck.data || {});
    const incoming = result.accounts || [result];

    let added = 0;
    for (const account of incoming) {
      // Reconnecting an already-linked account refreshes it in place and
      // does not consume a slot; new accounts respect the per-platform cap.
      //
      // A platform whose profile lookup failed hands back no externalId. SQL
      // unique indexes treat NULLs as distinct, so an ON CONFLICT upsert would
      // insert a fresh row on every reconnect and silently eat the cap - match
      // the existing unidentified row for the platform explicitly instead.
      const existing = account.externalId
        ? await q1("SELECT id FROM accounts WHERE platform = ? AND external_id = ?",
            [name, account.externalId])
        : await q1("SELECT id FROM accounts WHERE platform = ? AND external_id IS NULL", [name]);

      if (existing) {
        await dbRun(
          `UPDATE accounts SET access_token = ?, refresh_token = COALESCE(?, refresh_token),
             expires_at = ?, display_name = ?, connected_at = ? WHERE id = ?`,
          [account.accessToken, account.refreshToken, account.expiresAt,
           account.displayName, Date.now(), existing.id]
        );
      } else {
        const count = Number((await q1("SELECT COUNT(*) AS n FROM accounts WHERE platform = ?", [name])).n);
        if (count >= config.maxAccountsPerPlatform) continue;
        await dbRun(
          `INSERT INTO accounts (platform, access_token, refresh_token, expires_at,
             external_id, display_name, connected_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [name, account.accessToken, account.refreshToken, account.expiresAt,
           account.externalId, account.displayName, Date.now()]
        );
      }
      added++;
    }

    if (!added) {
      return res.redirect(
        `/accounts.html?connect_error=${encodeURIComponent(
          `Limit of ${config.maxAccountsPerPlatform} ${name} accounts reached - disconnect one first`
        )}`
      );
    }
    res.redirect(`/accounts.html?connected=${name}`);
  } catch (err) {
    console.error(`[auth] ${name} callback failed:`, err);
    res.redirect(`/accounts.html?connect_error=${encodeURIComponent(String(err.message || err))}`);
  }
});

router.post("/accounts/:id/disconnect", async (req, res) => {
  const account = await q1("SELECT platform, display_name FROM accounts WHERE id = ?", [req.params.id]);
  if (!account) return res.status(404).json({ error: "Account not found" });
  await dbRun("DELETE FROM accounts WHERE id = ?", [req.params.id]);
  console.log(`[auth] disconnected ${account.platform}/${account.display_name}`);
  res.json({ ok: true });
});

export default router;
