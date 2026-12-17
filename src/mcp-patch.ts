/**
 * Serializing and repairing the plugin-managed MCP client row in a DSH profile
 * patch file (`cordis.patch.yml`). Kept free of host-service imports so the
 * text handling can be unit-tested.
 */

export const MCP_ENTRY_ID = "dsh-remote-ssh-mcp";
export const MCP_CLIENT_PACKAGE = "@deepseek-ai/dsh-mcp-client";
export const MCP_TOKEN_ENV = "DSH_REMOTE_SSH_MCP_TOKEN";

export const MANAGED_AUTH_CREDENTIAL = `Bearer \${credential:${MCP_TOKEN_ENV}}`;

/**
 * Canonical profile-patch row for the MCP client. Every field is emitted as
 * plain YAML (JSON-quoted scalars and a `"Bearer ${credential:…}"` template),
 * never as a `!!js` expression: an unquoted `Bearer …` payload is not valid
 * JavaScript, so the loader rejects the row with "Invalid or unexpected token"
 * and the MCP tools never appear.
 */
export function renderMcpBlock(
  serverName: string,
  url: string,
  authorizationYaml: string,
  expandTemplates: boolean,
): string {
  const lines = [
    "# dsh-remote-ssh: MCP server row managed by the plugin.",
    "- insert:",
    `    - id: ${MCP_ENTRY_ID}`,
    `      name: ${JSON.stringify(MCP_CLIENT_PACKAGE)}`,
    "      config:",
    `        serverName: ${JSON.stringify(serverName)}`,
    "        transport: streamable-http",
    `        url: ${JSON.stringify(url)}`,
  ];
  if (expandTemplates) lines.push("        expandTemplates: true");
  lines.push("        headers:", `          Authorization: ${authorizationYaml}`);
  return lines.join("\n");
}

/** Remove any plugin-managed MCP rows from top-level `- insert:` items. */
export function stripManagedMcpRows(text: string): string {
  const lines = text.split(/\r?\n/);
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^-\s/.test(lines[i])) starts.push(i);
  }
  if (starts.length === 0) return text;
  const out: string[] = lines.slice(0, starts[0]);
  let changed = false;
  for (let s = 0; s < starts.length; s++) {
    const start = starts[s];
    const end = s + 1 < starts.length ? starts[s + 1] : lines.length;
    const block = lines.slice(start, end);
    if (!/^-\s+insert:\s*(#.*)?$/.test(block[0] ?? "")) {
      out.push(...block);
      continue;
    }
    const kept: string[] = [block[0]];
    let changedHere = false;
    for (let j = 1; j < block.length; ) {
      const row = /^(\s+)-\s+id:\s*["']?dsh-remote-ssh-mcp["']?\s*(#.*)?$/.exec(block[j]);
      if (!row) {
        kept.push(block[j]);
        j++;
        continue;
      }
      changedHere = true;
      const indent = row[1].length;
      j++;
      while (j < block.length) {
        const line = block[j];
        const indentOf = line.length - line.trimStart().length;
        if (line.trim() !== "" && indentOf <= indent) break;
        j++;
      }
    }
    if (changedHere) changed = true;
    const rowsLeft = kept.some((line, index) => index > 0 && /^\s+-\s/.test(line));
    if (!rowsLeft) {
      while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
      if (out.length > 0 && /^#\s*dsh-remote-ssh:/.test(out[out.length - 1])) out.pop();
    } else {
      out.push(...kept);
    }
  }
  return changed ? out.join("\n") : text;
}

