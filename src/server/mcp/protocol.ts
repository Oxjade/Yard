import "server-only"
import { z } from "zod"
import { writeAudit } from "../audit"
import { HttpError } from "../http/errors"
import { log } from "../log"
import { hit } from "../security/rate-limit"
import type { McpCaller } from "./oauth"
import { listToolsFor, mayUse, toolByName } from "./tools"

/**
 * The MCP endpoint's JSON-RPC (Streamable HTTP, stateless, JSON responses only: no SSE stream and
 * no session id, which is all a read-only tool server needs). Written here rather than pulled in
 * from the SDK: it is small, and the connector then adds no dependency to the live site.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const
const LATEST = SUPPORTED_PROTOCOL_VERSIONS[0]

/** The most a tool result may hold, so one call can't flood the conversation. */
const MAX_RESULT_CHARS = 200_000

type JsonRpcId = string | number
type Message = { jsonrpc: "2.0"; id?: JsonRpcId | null; method?: string; params?: unknown; result?: unknown; error?: unknown }

const rpcError = (id: JsonRpcId | null, code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } })
const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result })

const textResult = (value: unknown, isError = false) => {
  let text = typeof value === "string" ? value : JSON.stringify(value, null, 1)
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n… (cut: the result was longer than ${MAX_RESULT_CHARS} characters; ask for a smaller page)`
  return { content: [{ type: "text", text }], isError }
}

/** A tool's failure in words the model can act on; never a stack or a statement. */
function toolFailure(e: unknown, requestId: string) {
  if (e instanceof HttpError) return textResult(`${e.message}${e.fields ? ` ${JSON.stringify(e.fields)}` : ""}`, true)
  if (e instanceof z.ZodError) return textResult(`The arguments aren't valid: ${e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`, true)
  log.error(`[yard] mcp: tool call failed (request ${requestId})`, e)
  return textResult("Something went wrong on Yard's side. Try again.", true)
}

/** Only ids, filters and paging go into the audit row, never free text beyond a search term. */
function auditArgs(args: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) if (v === null || ["string", "number", "boolean"].includes(typeof v) || Array.isArray(v)) out[k] = typeof v === "string" ? v.slice(0, 120) : v
  return out
}

export type McpReply = { status: 200; body: unknown } | { status: 202 }

/** One JSON-RPC message from an authenticated caller. */
export async function handleMessage(raw: unknown, caller: McpCaller, ctx: { requestId: string; ipHash: string | null }): Promise<McpReply> {
  if (Array.isArray(raw)) return { status: 200, body: rpcError(null, -32600, "Batches aren't supported. Send one message per request.") }
  if (!raw || typeof raw !== "object" || (raw as Message).jsonrpc !== "2.0") return { status: 200, body: rpcError(null, -32600, "Not a JSON-RPC 2.0 message.") }
  const msg = raw as Message
  // Notifications and responses (no method with an id): accepted, nothing to answer.
  if (msg.id === undefined || msg.id === null || !msg.method) return { status: 202 }
  const id = msg.id
  if (typeof id !== "string" && typeof id !== "number") return { status: 200, body: rpcError(null, -32600, "The id must be a string or a number.") }
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>

  switch (msg.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : LATEST
      return {
        status: 200,
        body: rpcResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "yard-admin", title: "Yard Control Center", version: "1.0.0" },
          instructions: `You are connected to Yard's Control Center as ${caller.actor.name} (${caller.actor.role}). Every tool is read-only and is recorded in Yard's audit log. Amounts are in minor units of their currency (kobo for NGN). Ask for a shopper's address or phone only when the task needs it.`,
        }),
      }
    }
    case "ping":
      return { status: 200, body: rpcResult(id, {}) }
    case "tools/list":
      return { status: 200, body: rpcResult(id, { tools: listToolsFor(caller.actor) }) }
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : ""
      const tool = toolByName(name)
      if (!tool || !mayUse(caller.actor, tool.access)) return { status: 200, body: rpcError(id, -32602, `Unknown tool: ${name.slice(0, 60)}`) }
      const limit = hit(`mcp.tool:${caller.grantId}`, 120, 60)
      if (!limit.ok) return { status: 200, body: rpcResult(id, textResult(`Too many calls. Wait ${limit.retryAfter} seconds, then try again.`, true)) }
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>
      let result
      try {
        const input = tool.input.parse(args) as Record<string, unknown>
        result = textResult(await tool.run(caller.actor, input))
      } catch (e) {
        result = toolFailure(e, ctx.requestId)
      }
      const audited = await writeAudit({
        actor: { kind: "admin", id: caller.actor.userId, name: caller.actor.name, role: caller.actor.role },
        action: "admin.mcp_tool",
        target: tool.title,
        subjectType: "mcp_grant",
        subjectId: caller.grantId,
        ipHash: ctx.ipHash,
        meta: { tool: tool.name, args: auditArgs(args), client: caller.clientName, failed: result.isError },
      }).then(
        () => true,
        (e) => {
          log.error("[yard] mcp: audit write failed", e)
          return false
        },
      )
      // Every call is audited (the initialize instructions say so): with no audit row, the data isn't returned.
      if (!audited) return { status: 200, body: rpcResult(id, textResult("Yard couldn't record this lookup in its audit log, so the result isn't shown. Try again in a moment.", true)) }
      return { status: 200, body: rpcResult(id, result) }
    }
    default:
      return { status: 200, body: rpcError(id, -32601, `Method not found: ${msg.method.slice(0, 60)}`) }
  }
}
