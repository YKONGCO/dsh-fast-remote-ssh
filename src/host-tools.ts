/**
 * Adapter from the Rust backend's MCP tool metadata to native DSH tools.
 *
 * The backend exposes the same tool set through `/api/mcp_tools` and
 * `/api/mcp_tool`, so the host can register them directly on `ctx.tools`
 * without a separate MCP client row, credentials or patch rewriting.
 */

export interface HostToolSpec {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface HostToolRegistry {
  register(definition: Record<string, unknown>): unknown;
}

export interface HostToolResult {
  isError: boolean;
  text: string;
}

export interface HostToolBridge {
  callTool(name: string, args: unknown, signal?: AbortSignal): Promise<HostToolResult>;
}

const TOOL_PREFIX = "remote_ssh";

/** Convert one backend tool description into a registry-ready DSH definition. */
export function createHostTool(bridge: HostToolBridge, spec: HostToolSpec): Record<string, unknown> {
  const rawName = spec.name;
  return {
    name: `${TOOL_PREFIX}_${rawName}`,
    description: spec.description?.trim() || `Remote SSH tool: ${rawName}`,
    parameters: spec.inputSchema ?? { type: "object", properties: {} },
    output: {
      schema: { type: "string" },
      render: (_args: unknown, value: unknown) => [
        { type: "text", text: typeof value === "string" ? value : String(value ?? "") },
      ],
    },
    async execute(args: unknown, exec?: { signal?: AbortSignal }): Promise<string> {
      const result = await bridge.callTool(rawName, args ?? {}, exec?.signal);
      if (result.isError) {
        throw new Error(result.text || `Remote SSH tool "${rawName}" failed`);
      }
      return result.text;
    },
  };
}
