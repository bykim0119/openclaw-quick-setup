# Changelog

All notable changes to `openclaw-quick-setup` are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [SemVer](https://semver.org/) with a 0.x.y line until OpenClaw's plugin SDK stabilizes.

## [0.5.2] — 2026-04-27

Initial public release.

### Added
- **Detect rules (5)**:
  - `binding-missing-account-id` — multi-account `bindings[]` entries with no `match.accountId` silently fall back to the default agent.
  - `binding-unregistered-agent` — `bindings[].agentId` not in `agents.list` silently no-ops.
  - `ghost-default-account` — `channels.<ch>.accounts.default` synthesized as a residue of top-level policy normalization.
  - `embedding-provider-credentials` — `memorySearch.provider` resolved without usable credentials; auto-pick crashes indexing or degrades to FTS-only.
  - `plugin-install-path-issue` — `plugins.installs.<id>` path missing or custom; broken on next openclaw upgrade.
- **Apply targets (4 of 5)** — auto-fix with a single-slot backup-before-write:
  - `apply ghost-default-account <channel>`
  - `apply binding-missing-account-id <bindingIndex> <accountId>` (`*` = match any)
  - `apply binding-unregistered-agent <bindingIndex> <agentId>`
  - `apply embedding-provider-credentials <target> <provider> [<modelPath>]` — never accepts API keys via slash; only switches to a backend whose credentials are already in env, or to `local` / `disable`.
- **Rollback** — `/quick-setup rollback` restores from `~/.openclaw-quick-setup-backup.json` (mode 0600, single slot, last apply only). Alias: `restore`.
- **Output modes** — default detect with copy-pasteable `Fix:` hints; `brief` for compact one-line-per-WARN output (large multi-agent setups).
- **Help** — `/quick-setup help` (alias `?`) with sections: DETECT / APPLY / ROLLBACK / EXAMPLES / NOTES.

### Not in scope
- `apply plugin-install-path-issue` — would require shell exec (`openclaw plugins install`), outside the config-write surface.
- API-key entry through Discord — security risk (logs, channel history, screenshots). Set credentials as gateway env vars, then `apply` switches the provider.
- Runtime reachability watchdogs (LLM backend up/down, etc.) — out of scope; covered by `openclaw-cli` and `clawtool`.
- Onboarding walkthroughs — slash commands can't reach users whose bot isn't yet in the channel.

### Verified on
- OpenClaw 2026.4.21
- Discord — full end-to-end cycle (detect → apply → re-detect → rollback → re-detect)
- Other channels (Telegram, Slack, Feishu, Matrix) should work via OpenClaw's `runtime-slash` routing, but are unverified.
