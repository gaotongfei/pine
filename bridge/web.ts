import { isIP } from 'node:net'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { mcp } from './sdk.js'

// Only contact Exa, never a model-supplied host. Don't load configured MCP servers,
// expose their other tools, or share the session's working directory or credentials.
async function lookup(name: 'web_search_exa' | 'web_fetch_exa', args: Record<string, unknown>, cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000)
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
  signal.throwIfAborted()
  const client = new mcp.McpClient({ name: 'pine', version: '0.1.0' })
  try {
    await client.connect(new mcp.StreamableHttpTransport({
      url: 'https://mcp.exa.ai/mcp', openGetStream: false, maxMessageBytes: 256 * 1024,
      fetch: (url, init) => fetch(url, {
        ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }),
    }))
    const reply = await client.callTool(name, args, { signal })
    const text = reply.content.filter(c => c.type === 'text').map(c => c.text).join('\n\n').trim()
    if (reply.isError || !text) throw new Error(text.slice(0, 500) || 'No readable web results.')
    const output = text.length > 24_000 ? text.slice(0, 24_000) + '\n… truncated' : text
    return { content: [{ type: 'text' as const, text: output }], details: undefined }
  } finally {
    await client.close()
  }
}

export const webTools: ToolDefinition[] = [
  {
    name: 'web_search', label: 'Search the web',
    description: 'Search the public web with Exa for current information, source URLs and excerpts.',
    parameters: {
      type: 'object', required: ['query'], additionalProperties: false,
      properties: { query: { type: 'string', minLength: 1, maxLength: 500 } },
    },
    execute(_id, { query }: { query: string }, signal) {
      return lookup('web_search_exa', {
        query, numResults: 5, objective: 'Find accurate, up-to-date sources that answer the query. Prefer primary sources.',
      }, signal)
    },
  },
  {
    name: 'web_fetch', label: 'Read web page',
    description: 'Read a public HTTP or HTTPS page with Exa. Use offset to continue a long page.',
    parameters: {
      type: 'object', required: ['url'], additionalProperties: false,
      properties: { url: { type: 'string', maxLength: 4096 }, offset: { type: 'integer', minimum: 0 } },
    },
    execute(_id, { url, offset }: { url: string; offset?: number }, signal) {
      const page = new URL(url)
      const host = page.hostname.replace(/\.$/, '')
      if (!['https:', 'http:'].includes(page.protocol) || page.username || page.password || page.port ||
          !host.includes('.') || isIP(host) || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) {
        throw new Error('Use a public HTTP or HTTPS URL without credentials or a custom port.')
      }
      page.hash = ''
      return lookup('web_fetch_exa', { urls: [page.href], offset, maxCharacters: 20_000 }, signal)
    },
  },
]
