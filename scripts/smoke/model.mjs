// A stand-in for a model server, for scripts/smoke-self.sh only. It speaks the OpenAI chat-completions API that
// Ollama, LM Studio and llama.cpp speak, and "reads" broker replies with one fixed rule: a message that says "We have
// deleted ..." is recorded as deleted, quoting that sentence. Anything else gets a plain "Nothing to do." It never
// calls anyone. Each request is logged as one line, so the script can check that the calls really came here.

import { createServer } from 'node:http'

const KEY = process.env.SMOKE_MODEL_KEY
const chunk = (model, delta, finish = null) => `data: ${JSON.stringify({ id: 'smoke', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

/** The next step, from the conversation so far: a tool call, or null when there is nothing (more) to do. */
function next(messages, tools) {
  if (!tools.has('read_inbox') || !tools.has('record_reply')) return null
  const results = messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
  if (!results.length) return [{ name: 'read_inbox', arguments: {} }]
  if (results.length > 1) return null
  const calls = []
  for (const part of results[0].split(/(?=^Message \S+ · request )/m)) {
    const id = part.match(/^Message (\S+) · request /)?.[1]
    const quote = part.match(/We have deleted[^.\n]*\./)?.[0]
    if (id && quote) calls.push({ name: 'record_reply', arguments: { messageId: id, kind: 'deleted', quote } })
  }
  return calls.length ? calls : null
}

createServer((req, res) => {
  let text = ''
  req.on('data', (d) => (text += d))
  req.on('end', () => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      console.log('refused: wrong key')
      return res.writeHead(401).end()
    }
    const body = JSON.parse(text)
    const calls = next(body.messages, new Set((body.tools ?? []).map((t) => t.function.name)))
    console.log(`model=${body.model} -> ${calls ? calls.map((c) => c.name).join(',') : 'done'}`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (calls) {
      res.write(chunk(body.model, { role: 'assistant', content: null, tool_calls: calls.map((c, index) => ({ index, id: `call_${Date.now()}_${index}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }))
      res.write(chunk(body.model, {}, 'tool_calls'))
    } else {
      res.write(chunk(body.model, { role: 'assistant', content: 'Nothing to do.' }))
      res.write(chunk(body.model, {}, 'stop'))
    }
    res.end('data: [DONE]\n\n')
  })
}).listen(11434, '0.0.0.0', () => console.log('stand-in model listening'))
