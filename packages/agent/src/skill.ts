import { readFileSync } from 'node:fs'

let cached: string | undefined

/** SKILL.md without its front matter: the agent's playbook. */
export function skill(): string {
  cached ??= readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .trim()
  return cached
}

export function systemPrompt(): string {
  return skill()
}

export function strongSystemPrompt(): string {
  return `${skill()}\n\n## This turn: second reading\n\nA faster model could not classify the replies below. Read each one carefully and record the kind that fits, with a word-for-word quote. If it is genuinely unclear, record \`unclear\`: the customer will read it. Then act on what follows (form, confirmation link) and stop.`
}
