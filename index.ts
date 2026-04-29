import {
  detectPluginInstallPathIssue,
} from "openclaw/plugin-sdk/runtime";
import { updateConfig } from "openclaw/plugin-sdk/config-runtime";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const BACKUP_PATH = path.join(os.homedir(), ".openclaw-quick-setup-backup.json");

type Binding = {
  agentId?: string;
  match?: {
    channel?: string;
    accountId?: string;
    guildId?: string;
    teamId?: string;
  };
};

type PluginInstall = {
  source?: string;
  spec?: string;
  sourcePath?: string;
  installPath?: string;
};

type Cfg = {
  bindings?: Binding[];
  channels?: Record<string, ChannelCfg | undefined>;
  agents?: {
    defaults?: { memorySearch?: MemorySearchCfg };
    list?: Array<({ id?: string; memorySearch?: MemorySearchCfg }) | string>;
  };
  plugins?: {
    installs?: Record<string, PluginInstall | undefined>;
  };
};

type MemorySearchCfg = {
  enabled?: boolean;
  provider?: string;
  fallback?: string;
  remote?: { apiKey?: unknown; baseUrl?: string };
  local?: { modelPath?: string };
};

type ChannelCfg = {
  accounts?: Record<string, unknown>;
  dmPolicy?: unknown;
  groupPolicy?: unknown;
  allowFrom?: unknown;
  dmAllowFrom?: unknown;
  groupAllowFrom?: unknown;
};

function listAgentIds(cfg: Cfg): Set<string> {
  const ids = new Set<string>();
  const list = cfg.agents?.list ?? [];
  for (const entry of list) {
    if (typeof entry === "string") {
      if (entry.trim()) ids.add(entry.trim());
    } else if (entry && typeof entry.id === "string" && entry.id.trim()) {
      ids.add(entry.id.trim());
    }
  }
  return ids;
}

function detectMissingAccountId(cfg: Cfg): string[] {
  const findings: string[] = [];
  const bindings = Array.isArray(cfg.bindings) ? cfg.bindings : [];
  const channels = (cfg.channels ?? {}) as Record<string, ChannelCfg>;

  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    const ch = b?.match?.channel?.trim();
    if (!ch) continue;
    const accounts = channels[ch]?.accounts ?? {};
    const accountIds = Object.keys(accounts).filter((id) => id && id !== "default");
    if (accountIds.length < 2) continue;
    const hasAccountId =
      typeof b?.match?.accountId === "string" && b.match.accountId.trim().length > 0;
    if (hasAccountId) continue;
    const guildHint = b?.match?.guildId ? ` guild=${b.match.guildId}` : "";
    const teamHint = b?.match?.teamId ? ` team=${b.match.teamId}` : "";
    const optionList = accountIds.map((id) => `\`${id}\``).join(", ");
    findings.push(
      `bindings[${i}] (agent=${b.agentId ?? "?"}, channel=${ch}${guildHint}${teamHint}): missing accountId — falls back to default among ${accountIds.length} accounts. Available on channel "${ch}": [${optionList}]. Fix: \`/quick-setup apply binding-missing-account-id ${i} <accountId>\` (or \`*\` for any).`
    );
  }
  return findings;
}

function detectUnregisteredAgent(cfg: Cfg): string[] {
  const findings: string[] = [];
  const bindings = Array.isArray(cfg.bindings) ? cfg.bindings : [];
  const known = listAgentIds(cfg);
  const knownList = Array.from(known).map((id) => `\`${id}\``).join(", ") || "(none registered)";
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    const id = b?.agentId?.trim();
    if (!id) {
      findings.push(
        `bindings[${i}]: missing agentId — binding has no target agent. Registered agents: [${knownList}]. Set bindings[${i}].agentId to one of these.`
      );
      continue;
    }
    if (!known.has(id)) {
      findings.push(
        `bindings[${i}] (agentId=${id}): not in agents.list — binding will silently no-op. Registered agents: [${knownList}]. Fix: \`/quick-setup apply binding-unregistered-agent ${i} <agentId>\` (pick from list above), or run \`openclaw agents add ${id} ...\` to register the missing one.`
      );
    }
  }
  return findings;
}

function detectGhostDefaultAccount(cfg: Cfg): string[] {
  const findings: string[] = [];
  const channels = (cfg.channels ?? {}) as Record<string, ChannelCfg>;
  for (const [ch, raw] of Object.entries(channels)) {
    if (!raw || typeof raw !== "object") continue;
    const accountIds = Object.keys(raw.accounts ?? {});
    const namedIds = accountIds.filter((id) => id && id !== "default");
    if (namedIds.length === 0) continue;
    if (!accountIds.includes("default")) continue;
    findings.push(
      `channels.${ch}.accounts.default coexists with named accounts [${namedIds.join(", ")}] — likely ghost account synthesized when top-level policy fields were normalized. Fix: \`/quick-setup apply ghost-default-account ${ch}\` (deletes channels.${ch}.accounts.default; backup saved for \`/quick-setup rollback\`).`
    );
  }
  return findings;
}

const REMOTE_PROVIDER_ENV: Record<string, string[]> = {
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_API_KEY"],
  voyage: ["VOYAGE_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  bedrock: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE", "AWS_WEB_IDENTITY_TOKEN_FILE"],
};

function hasRemoteApiKey(ms?: MemorySearchCfg): boolean {
  const k = ms?.remote?.apiKey;
  if (!k) return false;
  if (typeof k === "string") return k.trim().length > 0;
  if (typeof k === "object") return true;
  return false;
}

function hasProviderEnv(provider: string): boolean {
  const envs = REMOTE_PROVIDER_ENV[provider];
  if (!envs) return false;
  return envs.some((name) => {
    const v = process.env[name];
    return typeof v === "string" && v.trim().length > 0;
  });
}

function hasLocalModel(ms?: MemorySearchCfg): boolean {
  return typeof ms?.local?.modelPath === "string" && ms.local.modelPath.trim().length > 0;
}

function mergeMemorySearch(
  defaults: MemorySearchCfg | undefined,
  override: MemorySearchCfg | undefined
): MemorySearchCfg {
  return {
    enabled: override?.enabled ?? defaults?.enabled,
    provider: override?.provider ?? defaults?.provider,
    fallback: override?.fallback ?? defaults?.fallback,
    remote: {
      apiKey: override?.remote?.apiKey ?? defaults?.remote?.apiKey,
      baseUrl: override?.remote?.baseUrl ?? defaults?.remote?.baseUrl,
    },
    local: {
      modelPath: override?.local?.modelPath ?? defaults?.local?.modelPath,
    },
  };
}

function listMemoryTargets(cfg: Cfg): Array<{ label: string; target: string; ms: MemorySearchCfg }> {
  const out: Array<{ label: string; target: string; ms: MemorySearchCfg }> = [];
  const defaults = cfg.agents?.defaults?.memorySearch;
  const list = cfg.agents?.list ?? [];
  if (list.length === 0) {
    out.push({ label: "agents.defaults", target: "defaults", ms: mergeMemorySearch(defaults, undefined) });
    return out;
  }
  for (const entry of list) {
    if (typeof entry === "string") {
      out.push({ label: `agents.list[id=${entry}]`, target: entry, ms: mergeMemorySearch(defaults, undefined) });
    } else if (entry && typeof entry.id === "string") {
      out.push({
        label: `agents.list[id=${entry.id}]`,
        target: entry.id,
        ms: mergeMemorySearch(defaults, entry.memorySearch),
      });
    }
  }
  return out;
}

function summarizeBackendsFooter(): string {
  const remote: string[] = [];
  let firstHit: string | undefined;
  for (const [provider, envs] of Object.entries(REMOTE_PROVIDER_ENV)) {
    const envHit = envs.find((n) => {
      const v = process.env[n];
      return typeof v === "string" && v.trim().length > 0;
    });
    if (envHit && !firstHit) firstHit = `\`${envHit}\``;
    remote.push(`${provider}${envHit ? "✓" : "✗"}`);
  }
  const credHint = firstHit ? `; first env hit: ${firstHit}` : "";
  return `remote env-creds: ${remote.join(" ")}; lmstudio?/ollama? local servers (not statically checkable${credHint}). Pick a backend marked "✓" or set memorySearch.local.modelPath.`;
}

function detectEmbeddingProviderSanity(cfg: Cfg): string[] {
  const findings: string[] = [];
  for (const { label, target, ms } of listMemoryTargets(cfg)) {
    if (ms.enabled === false) continue;
    const provider = ((ms?.provider ?? "").trim() || "auto").toLowerCase();
    if (hasLocalModel(ms)) continue;
    if (hasRemoteApiKey(ms)) continue;
    if (provider === "auto") {
      const reachable = Object.keys(REMOTE_PROVIDER_ENV).filter(hasProviderEnv);
      if (reachable.length > 0) continue;
      findings.push(
        `${label}.memorySearch.provider="auto" with no detectable credentials — auto-pick may crash indexing or silently degrade memory search to FTS-only. Fix: \`/quick-setup apply embedding-provider-credentials ${target} <provider>\` (pick a backend marked ✓ in footer; use \`local <modelPath>\` or \`disable\` if no remote creds).`
      );
      continue;
    }
    if (provider === "local") {
      findings.push(
        `${label}.memorySearch.provider="local" but memorySearch.local.modelPath is unset — local embedding model cannot load; indexing will fail. Fix: \`/quick-setup apply embedding-provider-credentials ${target} local <modelPath>\` (GGUF file path or hf: URI).`
      );
      continue;
    }
    if (provider in REMOTE_PROVIDER_ENV) {
      if (!hasProviderEnv(provider)) {
        const envList = REMOTE_PROVIDER_ENV[provider].map((n) => `\`${n}\``).join(", ");
        findings.push(
          `${label}.memorySearch.provider="${provider}" but no credentials visible — no remote.apiKey, no env [${envList}]. Embeddings will fail on first call. Fix: export one of those env vars then \`/quick-setup apply embedding-provider-credentials ${target} ${provider}\`, or switch to a backend marked ✓ in footer.`
        );
      }
      continue;
    }
    // lmstudio / ollama: local servers — cannot statically validate reachability, skip.
  }
  return findings;
}

async function detectPluginInstallPaths(cfg: Cfg): Promise<string[]> {
  const findings: string[] = [];
  const installs = cfg.plugins?.installs ?? {};
  for (const [pluginId, install] of Object.entries(installs)) {
    if (!install || install.source !== "path") continue;
    const issue = await detectPluginInstallPathIssue({ pluginId, install });
    if (!issue) continue;
    if (issue.kind === "missing-path") {
      findings.push(
        `plugins.installs.${pluginId}: source=path but the install path no longer exists (${issue.path}). The plugin will fail to load on next reload. Reinstall via \`openclaw plugins install <package>\` or restore the path.`
      );
    } else if (issue.kind === "custom-path") {
      findings.push(
        `plugins.installs.${pluginId}: installed from a custom path (${issue.path}). \`openclaw plugins update\` will not auto-replace it on openclaw upgrades; reinstall manually after updates. (Acceptable for intentional link-mode dev installs.)`
      );
    }
  }
  return findings;
}

type Rule = {
  id: string;
  title: string;
  detect: (cfg: Cfg) => string[] | Promise<string[]>;
};

const RULES: Rule[] = [
  {
    id: "binding-missing-account-id",
    title: "bindings.match.accountId missing (silent fallback to default agent in multi-account setups)",
    detect: detectMissingAccountId,
  },
  {
    id: "binding-unregistered-agent",
    title: "bindings[].agentId not in agents.list (binding silently no-ops)",
    detect: detectUnregisteredAgent,
  },
  {
    id: "ghost-default-account",
    title: "channels.<ch> ghost accounts.default trap (top-level policy normalized into synthetic default)",
    detect: detectGhostDefaultAccount,
  },
  {
    id: "embedding-provider-credentials",
    title: "memorySearch provider has no usable credentials (auto-pick crashes / indexing silently degrades)",
    detect: detectEmbeddingProviderSanity,
  },
  {
    id: "plugin-install-path-issue",
    title: "plugin install path missing or custom (won't auto-update on openclaw upgrades)",
    detect: detectPluginInstallPaths,
  },
];

function brief(finding: string, max = 160): string {
  const dashIdx = finding.indexOf(" — ");
  if (dashIdx > 0 && dashIdx < max) return finding.slice(0, dashIdx);
  const periodIdx = finding.indexOf(". ");
  if (periodIdx > 0 && periodIdx < max) return finding.slice(0, periodIdx + 1);
  if (finding.length <= max) return finding;
  return finding.slice(0, max - 1) + "…";
}

function normalizeArgs(args: unknown): string[] {
  if (typeof args === "string") {
    return args.trim().split(/\s+/).filter((s) => s.length > 0);
  }
  if (Array.isArray(args)) {
    return args.map((a) => String(a ?? "").trim()).filter((s) => s.length > 0);
  }
  return [];
}

function classifyMode(args: string[]): { mode: "detect" | "brief" | "apply" | "rollback" | "help"; rest: string[] } {
  if (args.length === 0) return { mode: "detect", rest: [] };
  const first = args[0].toLowerCase().replace(/^--?/, "");
  if (first === "brief") return { mode: "brief", rest: args.slice(1) };
  if (first === "apply") return { mode: "apply", rest: args.slice(1) };
  if (first === "rollback" || first === "restore") return { mode: "rollback", rest: args.slice(1) };
  if (first === "help" || first === "?") return { mode: "help", rest: args.slice(1) };
  // Backwards-compat: bare `--brief` anywhere counts as brief
  if (args.some((a) => /^--?brief$/i.test(a))) return { mode: "brief", rest: [] };
  return { mode: "detect", rest: args };
}

function helpText(): string {
  return [
    "quick-setup v0.5.2 — usage",
    "",
    "DETECT",
    "  /quick-setup           Run all 5 rules, full output. WARN lines include a `Fix:` syntax you can copy.",
    "  /quick-setup brief     One-line per WARN, no fix hints, no backends footer. For large multi-agent setups.",
    "",
    "APPLY (writes config; auto-saves a backup before each write)",
    "  apply ghost-default-account <channel>",
    "    Deletes channels.<channel>.accounts.default.",
    "  apply binding-missing-account-id <bindingIndex> <accountId>",
    "    Sets bindings[i].match.accountId. Use `*` to match any account on the channel.",
    "  apply binding-unregistered-agent <bindingIndex> <agentId>",
    "    Sets bindings[i].agentId. <agentId> must already be in agents.list (run `openclaw agents add` first if not).",
    "  apply embedding-provider-credentials <target> <provider> [<modelPath>]",
    "    <target> = `defaults` or an agent ID.",
    "    <provider> = openai|gemini|voyage|mistral|bedrock (env creds checked), local (needs <modelPath>), lmstudio|ollama (you run the server), or `disable`.",
    "    No API keys are accepted via slash — set them as env vars on the gateway, then run apply.",
    "",
    "  Not supported: `plugin-install-path-issue` apply (would need `openclaw plugins install` shell exec — outside config-write scope).",
    "",
    "ROLLBACK",
    "  /quick-setup rollback  Restores config from the last apply backup.",
    "                         IMPORTANT: single-slot — only the most recent apply can be undone. Each apply overwrites the previous backup.",
    "                         Aliases: `restore`.",
    "",
    "EXAMPLES",
    "  /quick-setup",
    "  /quick-setup apply embedding-provider-credentials main disable",
    "  /quick-setup rollback",
    "  /quick-setup apply binding-missing-account-id 0 sidepub",
    "",
    "NOTES",
    "  • `apply` validates inputs before touching disk (unknown rule/target/index/provider all rejected with a usable error).",
    "  • Aliases for `help`: `?`. Aliases for `rollback`: `restore`. `brief` is also accepted as `--brief`.",
    `  • Backup file: ${BACKUP_PATH} (mode 0600, single slot).`,
  ].join("\n");
}

type ApplyResult = { ok: boolean; message: string };

function parseBindingIndex(raw: string | undefined, bindingsLen: number): number | string {
  if (!raw) return "missing <bindingIndex> argument.";
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 0) return `bindingIndex "${raw}" is not a non-negative integer.`;
  if (n >= bindingsLen) return `bindingIndex ${n} out of range (bindings.length=${bindingsLen}).`;
  return n;
}

async function applyBindingMissingAccountId(rest: string[]): Promise<ApplyResult> {
  const accountId = rest[1]?.trim();
  if (!accountId) {
    return { ok: false, message: "apply binding-missing-account-id: missing <accountId>. Usage: `/quick-setup apply binding-missing-account-id <bindingIndex> <accountId>` (use \"*\" to match any)." };
  }
  let backupSaved = false;
  try {
    await updateConfig((cfg: any) => {
      const bindings = Array.isArray(cfg?.bindings) ? cfg.bindings : [];
      const idxOrErr = parseBindingIndex(rest[0], bindings.length);
      if (typeof idxOrErr === "string") throw new Error(idxOrErr);
      const idx = idxOrErr;
      const b = bindings[idx];
      const ch = b?.match?.channel?.trim();
      if (!ch) throw new Error(`bindings[${idx}].match.channel is missing; cannot validate accountId.`);
      if (accountId !== "*") {
        const accounts = (cfg?.channels?.[ch]?.accounts ?? {}) as Record<string, unknown>;
        const namedIds = Object.keys(accounts).filter((id) => id && id !== "default");
        if (!namedIds.includes(accountId)) {
          throw new Error(`accountId "${accountId}" not in channels.${ch}.accounts (available: ${namedIds.join(", ") || "(none)"}).`);
        }
      }
      saveBackup(cfg);
      backupSaved = true;
      if (!b.match) b.match = {};
      b.match.accountId = accountId;
      return cfg;
    });
    return { ok: true, message: `Set bindings[${rest[0]}].match.accountId = "${accountId}". Backup saved. Run \`/quick-setup rollback\` to undo.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `apply binding-missing-account-id: ${msg}${backupSaved ? " (backup saved before failure)" : ""}` };
  }
}

async function applyBindingUnregisteredAgent(rest: string[]): Promise<ApplyResult> {
  const agentId = rest[1]?.trim();
  if (!agentId) {
    return { ok: false, message: "apply binding-unregistered-agent: missing <agentId>. Usage: `/quick-setup apply binding-unregistered-agent <bindingIndex> <agentId>`." };
  }
  let backupSaved = false;
  try {
    await updateConfig((cfg: any) => {
      const bindings = Array.isArray(cfg?.bindings) ? cfg.bindings : [];
      const idxOrErr = parseBindingIndex(rest[0], bindings.length);
      if (typeof idxOrErr === "string") throw new Error(idxOrErr);
      const idx = idxOrErr;
      const known = listAgentIds(cfg as Cfg);
      if (!known.has(agentId)) {
        throw new Error(`agentId "${agentId}" not in agents.list (registered: ${Array.from(known).join(", ") || "(none)"}). Run \`openclaw agents add ${agentId} ...\` first, or pick a registered one.`);
      }
      saveBackup(cfg);
      backupSaved = true;
      bindings[idx].agentId = agentId;
      return cfg;
    });
    return { ok: true, message: `Set bindings[${rest[0]}].agentId = "${agentId}". Backup saved. Run \`/quick-setup rollback\` to undo.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `apply binding-unregistered-agent: ${msg}${backupSaved ? " (backup saved before failure)" : ""}` };
  }
}

const VALID_EMBEDDING_PROVIDERS = new Set([
  "openai", "gemini", "voyage", "mistral", "bedrock",
  "local", "lmstudio", "ollama", "disable",
]);

async function applyEmbeddingProviderCredentials(rest: string[]): Promise<ApplyResult> {
  const target = rest[0]?.trim();
  const provider = rest[1]?.trim()?.toLowerCase();
  const modelPath = rest[2]?.trim();
  if (!target || !provider) {
    return { ok: false, message: "apply embedding-provider-credentials: usage `/quick-setup apply embedding-provider-credentials <target> <provider> [<modelPath>]`. <target>=`defaults` or agent ID; <provider>=openai|gemini|voyage|mistral|bedrock|local|lmstudio|ollama|disable." };
  }
  if (!VALID_EMBEDDING_PROVIDERS.has(provider)) {
    return { ok: false, message: `apply embedding-provider-credentials: unknown provider "${provider}". Valid: ${Array.from(VALID_EMBEDDING_PROVIDERS).join(", ")}.` };
  }
  if (provider === "local" && !modelPath) {
    return { ok: false, message: "apply embedding-provider-credentials: provider=local requires <modelPath> (GGUF file path or hf: URI)." };
  }
  if (provider in REMOTE_PROVIDER_ENV && !hasProviderEnv(provider)) {
    const envList = REMOTE_PROVIDER_ENV[provider].map((n) => `\`${n}\``).join(", ");
    return { ok: false, message: `apply embedding-provider-credentials: provider="${provider}" has no detectable credentials in env [${envList}]. Export one of these first, or pick a different provider (run \`/quick-setup\` to see footer).` };
  }
  let backupSaved = false;
  try {
    await updateConfig((cfg: any) => {
      if (!cfg.agents) cfg.agents = {};
      const agents = cfg.agents;
      let msContainer: any;
      if (target === "defaults") {
        if (!agents.defaults) agents.defaults = {};
        if (!agents.defaults.memorySearch) agents.defaults.memorySearch = {};
        msContainer = agents.defaults.memorySearch;
      } else {
        const list = Array.isArray(agents.list) ? agents.list : [];
        const idx = list.findIndex((e: any) =>
          (typeof e === "object" && e?.id === target) || (typeof e === "string" && e === target)
        );
        if (idx < 0) {
          const known = list.map((e: any) => (typeof e === "string" ? e : e?.id)).filter(Boolean).join(", ");
          throw new Error(`target "${target}" is not "defaults" and not in agents.list (registered: ${known || "(none)"}).`);
        }
        if (typeof list[idx] === "string") {
          throw new Error(`agents.list[${idx}] is a string entry ("${target}"); convert to object \`{ id: "${target}", ... }\` in config first, then retry.`);
        }
        if (!list[idx].memorySearch) list[idx].memorySearch = {};
        msContainer = list[idx].memorySearch;
      }
      saveBackup(cfg);
      backupSaved = true;
      if (provider === "disable") {
        msContainer.enabled = false;
      } else if (provider === "local") {
        msContainer.enabled = true;
        msContainer.provider = "local";
        if (!msContainer.local) msContainer.local = {};
        msContainer.local.modelPath = modelPath;
      } else {
        msContainer.enabled = true;
        msContainer.provider = provider;
      }
      return cfg;
    });
    const what = provider === "disable"
      ? `set memorySearch.enabled=false on ${target}`
      : provider === "local"
      ? `set ${target}.memorySearch.provider="local" + local.modelPath="${modelPath}"`
      : `set ${target}.memorySearch.provider="${provider}"`;
    return { ok: true, message: `${what}. Backup saved. Run \`/quick-setup rollback\` to undo.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `apply embedding-provider-credentials: ${msg}${backupSaved ? " (backup saved before failure)" : ""}` };
  }
}

async function applyGhostDefaultAccount(rest: string[]): Promise<ApplyResult> {
  const channel = rest[0]?.trim();
  if (!channel) {
    return { ok: false, message: "apply ghost-default-account: missing <channel> argument. Usage: `/quick-setup apply ghost-default-account <channel>`." };
  }
  let backupSaved = false;
  try {
    await updateConfig((cfg: any) => {
      const channels = (cfg?.channels ?? {}) as Record<string, any>;
      const ch = channels[channel];
      if (!ch || typeof ch !== "object") {
        throw new Error(`channels.${channel} not found in config.`);
      }
      const accounts = (ch.accounts ?? {}) as Record<string, unknown>;
      if (!("default" in accounts)) {
        throw new Error(`channels.${channel}.accounts.default not present (already removed?).`);
      }
      const namedIds = Object.keys(accounts).filter((id) => id && id !== "default");
      if (namedIds.length === 0) {
        throw new Error(`channels.${channel} has no named accounts; refusing to delete the only entry.`);
      }
      // Save backup before mutating
      saveBackup(cfg);
      backupSaved = true;
      const { default: _drop, ...rest } = accounts;
      ch.accounts = rest;
      return cfg;
    });
    return { ok: true, message: `Removed channels.${channel}.accounts.default. Backup saved to ${BACKUP_PATH}. Run \`/quick-setup rollback\` to undo.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `apply ghost-default-account ${channel}: ${msg}${backupSaved ? " (backup was saved before failure)" : ""}` };
  }
}

function saveBackup(cfg: unknown): void {
  const payload = JSON.stringify({ savedAt: new Date().toISOString(), cfg }, null, 2);
  fs.writeFileSync(BACKUP_PATH, payload, { encoding: "utf8", mode: 0o600 });
}

function loadBackup(): { savedAt: string; cfg: unknown } | null {
  if (!fs.existsSync(BACKUP_PATH)) return null;
  try {
    const raw = fs.readFileSync(BACKUP_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function rollback(): Promise<ApplyResult> {
  const backup = loadBackup();
  if (!backup || !backup.cfg) {
    return { ok: false, message: `No backup found at ${BACKUP_PATH}. Nothing to roll back.` };
  }
  try {
    await updateConfig(() => backup.cfg as any);
    return { ok: true, message: `Restored config from backup saved at ${backup.savedAt}.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `rollback failed: ${msg}` };
  }
}

async function dispatchApply(rest: string[]): Promise<ApplyResult> {
  const ruleId = rest[0]?.trim();
  const tail = rest.slice(1);
  if (!ruleId) {
    return { ok: false, message: "apply: missing <rule> argument. Run `/quick-setup help` for syntax." };
  }
  switch (ruleId) {
    case "ghost-default-account":
      return applyGhostDefaultAccount(tail);
    case "binding-missing-account-id":
      return applyBindingMissingAccountId(tail);
    case "binding-unregistered-agent":
      return applyBindingUnregisteredAgent(tail);
    case "embedding-provider-credentials":
      return applyEmbeddingProviderCredentials(tail);
    case "plugin-install-path-issue":
      return { ok: false, message: `apply ${ruleId}: not supported (requires shell exec, outside config-write scope). Run \`openclaw plugins install <package>\` manually.` };
    default:
      return { ok: false, message: `apply: unknown rule "${ruleId}". Known rules: ${RULES.map((r) => r.id).join(", ")}.` };
  }
}

const quickSetupPlugin = {
  id: "openclaw-quick-setup",
  name: "Quick Setup",
  description: "Detect setup-time silent failures (v0.5.2: 5 rules; apply/rollback for ghost-default-account).",
  register(api: any) {
    api.registerCommand({
      name: "quick-setup",
      description: "Detect & fix setup-time silent failures. Subcommands: brief, apply, rollback, help.",
      acceptsArgs: true,
      handler: async (ctx: any) => {
        const args = normalizeArgs(ctx?.args);
        const { mode, rest } = classifyMode(args);

        if (mode === "help") {
          return { text: helpText() };
        }
        if (mode === "apply") {
          const result = await dispatchApply(rest);
          return { text: `${result.ok ? "OK" : "ERROR"} — ${result.message}` };
        }
        if (mode === "rollback") {
          const result = await rollback();
          return { text: `${result.ok ? "OK" : "ERROR"} — ${result.message}` };
        }

        // detect / brief modes
        let cfg: Cfg;
        try {
          cfg = api.runtime.config.loadConfig() as Cfg;
        } catch (err) {
          return { text: `Failed to load config: ${String(err)}` };
        }

        const briefMode = mode === "brief";
        const lines: string[] = [];
        lines.push(`quick-setup v0.5.2${briefMode ? " brief" : ""}`);
        lines.push("");

        let totalWarn = 0;
        let embeddingHadWarns = false;
        const passRules: string[] = [];

        for (const rule of RULES) {
          const findings = await rule.detect(cfg);
          totalWarn += findings.length;
          if (rule.id === "embedding-provider-credentials" && findings.length > 0) {
            embeddingHadWarns = true;
          }
          if (findings.length === 0) {
            passRules.push(rule.id);
            continue;
          }
          if (briefMode) {
            for (const f of findings) lines.push(`WARN ${rule.id}: ${brief(f)}`);
          } else {
            lines.push(`[${rule.id}]`);
            for (const f of findings) lines.push(`  WARN ${f}`);
            lines.push("");
          }
        }

        if (!briefMode && passRules.length > 0) {
          lines.push(`✓ PASS: ${passRules.join(", ")}`);
          lines.push("");
        }

        if (!briefMode && embeddingHadWarns) {
          lines.push(`Backends — ${summarizeBackendsFooter()}`);
          lines.push("");
        }

        if (totalWarn === 0) {
          lines.push("All checks passed.");
        } else if (briefMode) {
          lines.push("");
          lines.push(`${totalWarn} issue(s). Run \`/quick-setup\` (no args) for full detail.`);
        } else {
          lines.push(`Detected ${totalWarn} issue(s).`);
        }
        return { text: lines.join("\n") };
      },
    });
  },
};

export default quickSetupPlugin;
