import { randomUUID } from 'node:crypto'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { ASK_USER, type Update } from '../shared/protocol.js'

export const questionGuidance = 'Use ask_user to clarify a missing requirement or preference before proceeding when different answers would materially change the result. Check available context first. Do not ask about routine decisions or request secrets.'

export function createQuestions(id: string, emit: (event: Update) => void) {
  let pending: { requestId: string; resolve: (text: string | null) => void } | undefined

  function answer(requestId: string, text: string | null) {
    if (!pending || pending.requestId !== requestId) throw new Error('This question is no longer waiting for an answer.')
    if (text !== null && (typeof text !== 'string' || !text.trim())) throw new Error('Enter an answer or skip the question.')
    pending.resolve(text?.trim() ?? null)
  }

  const tool: ToolDefinition = {
    name: ASK_USER, label: 'Ask user',
    description: 'Pause for the user to answer one focused clarifying question. Offer short choices when helpful. The user can always type a different answer. Call this alone, before taking actions that depend on the answer.',
    promptSnippet: 'Ask the user a clarifying question and wait for their answer',
    promptGuidelines: [questionGuidance],
    executionMode: 'sequential', exposure: 'model-only',
    parameters: {
      type: 'object', required: ['question'], additionalProperties: false,
      properties: {
        question: { type: 'string', pattern: '\\S', maxLength: 1000 },
        options: {
          type: 'array', maxItems: 4, uniqueItems: true,
          description: 'Optional choices, recommended choice first. Omit for open-ended questions.',
          items: { type: 'string', pattern: '\\S', maxLength: 200 },
        },
      },
    },
    async execute(_callId, { question, options = [] }: { question: string; options?: string[] }, signal) {
      signal?.throwIfAborted()
      if (pending) throw new Error('Wait for the current question to be answered first.')
      // Providers may reuse tool call IDs, even across interrupts in the same session.
      const requestId = randomUUID()
      const reply = await new Promise<string | null>(resolve => {
        const abort = () => finish(null)
        function finish(text: string | null) {
          signal?.removeEventListener('abort', abort)
          pending = undefined
          emit({ id, type: 'question', question: null })
          resolve(text)
        }
        pending = { requestId, resolve: finish }
        signal?.addEventListener('abort', abort, { once: true })
        emit({ id, type: 'question', question: { requestId, text: question, options } })
      })
      signal?.throwIfAborted()
      const text = reply === null
        ? 'The user skipped this question. Do not ask it again or assume consent.'
        : 'User answered: ' + reply
      return { content: [{ type: 'text', text }], details: { question, answer: reply } }
    },
  }
  return { tool, answer }
}
