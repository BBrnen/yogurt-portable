import { t } from './i18n'

// Future approval steps belong in this discriminated union, linked to a tool call and its exact proposed change.
// Keep awaiting approval, dismissed and applied (with Undo) distinct; a proposed change is never a completed step.
export type AgentStep = { kind: 'found'; count: number } | { kind: 'summary' | 'transcript'; title: string } | { kind: 'words' | 'meaning'; query: string; count: number } | { kind: 'limit' | 'failed' }
export function agentStepText(step: AgentStep): string {
  switch (step.kind) {
    case 'found': return t('Found {count} meetings.', { count: step.count })
    case 'summary': return t('Read the summary of {title}.', { title: step.title })
    case 'transcript': return t('Read part of the transcript of {title}.', { title: step.title })
    case 'words': return t('Searched for “{query}” and found {count} meetings.', { query: step.query, count: step.count })
    case 'meaning': return t('Searched by meaning and found {count} meetings.', { count: step.count })
    case 'limit': return t('Answering from what was found.')
    case 'failed': return t('That search could not finish.')
  }
}
