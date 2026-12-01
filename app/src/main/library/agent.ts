import type { ChatHistoryItem, ChatModelFunctions, LlamaTextJSON } from 'node-llama-cpp'
import type { LibrarySource } from '../../shared/types'
import type { AgentStep } from '../../shared/askAgent'
import type { History } from './prompt'
import { agentInstructions, agentQuestion } from './agentPrompt'
import { askTools, ReadArgumentError, type ReadSelection, type AskTools, type ToolResult } from './agentTools'
import { citedIn, normalizeCitations, tidyCitations } from '../../shared/citations'
import { t, language } from '../../shared/i18n'
import { withoutPreamble } from '../../shared/answerPreamble'

const MODELS = new Set(['gemma-4-e4b', 'gemma-4-e4b-compact', 'gpt-oss-20b', 'gemma-4-26b-a4b', 'gemma-4-26b-a4b-compact', 'gpt-oss-120b'])
export const agentEnabled = (enabled: boolean, modelId?: string): boolean => enabled && MODELS.has(modelId ?? '')
export const AGENT_ROUNDS = 4
export const AGENT_MS = 60000
export const RESULT_TOKENS = 1500
export type AgentReadTrace = Partial<ReadSelection> & { name: string; args: unknown; status: 'executed' | 'rejected' | 'failed' | 'unavailable' | 'skipped'; origin?: 'follow-up'; result?: unknown; error?: string }
export type AgentCall = { name: string; args: unknown; raw?: LlamaTextJSON }
export type AgentRequest = { history: ChatHistoryItem[]; tools?: ChatModelFunctions; requireSearch?: boolean; diagnostics?: boolean; maxTokens: number }
export type AgentResponse = { text: string; history: ChatHistoryItem[]; calls: AgentCall[]; read: number; written: number; stopReason?: string; unparsedToolSyntax?: boolean; controlSyntax?: boolean; diagnostics?: { rawResponse: string; rawStream: string; cleanResponse: string; cut: boolean; continuationSuffix?: string; responseSegments?: string[]; stopTrigger?: (string | number)[] | null } }
export type AgentModel = { contextSize: number; count(texts: string[]): Promise<number[]>; turn(req: AgentRequest, onToken: (text: string) => void, signal?: AbortSignal): Promise<AgentResponse> }

/** Cut with the loaded tokenizer, including the notice in the allowance. */
async function cut(text: string, tokens: number, count: AgentModel['count']): Promise<string> {
  if ((await count([text]))[0] <= tokens) return text
  const tail = '\n[Text cut to fit the source limit.]'
  let low = 0, high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if ((await count([text.slice(0, mid) + tail]))[0] <= tokens) low = mid
    else high = mid - 1
  }
  return text.slice(0, low) + tail
}

/** Abort even a slow search; its late result must never add sources or steps. */
async function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void work.catch(() => {}); throw signal.reason }
  let abort: () => void = () => {}
  const stopped = new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }) })
  try { return await Promise.race([work, stopped]) } finally { signal.removeEventListener('abort', abort) }
}

export async function runAgent(o: { tools: AskTools; model: AgentModel; question: string; history: History; follow?: string[]; now: number; signal?: AbortSignal; onRead?: (trace: AgentReadTrace) => void; onStep?: (s: AgentStep) => void; onSources?: (s: LibrarySource[]) => void; onToken?: (text: string) => void; onReset?: () => void; clock?: () => number }) {
  const clock = o.clock ?? performance.now.bind(performance), start = clock()
  const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), AGENT_MS)
  const signal = o.signal ? AbortSignal.any([o.signal, deadline.signal]) : deadline.signal
  const exploration = new AbortController(), explorationTimer = setTimeout(() => exploration.abort(), AGENT_MS - 10000)
  const exploring = AbortSignal.any([signal, exploration.signal])
  const count: AgentModel['count'] = texts => untilStopped(o.model.count(texts), signal)
  const sources: LibrarySource[] = [], steps: AgentStep[] = []
  let rounds = 0, read = 0, written = 0, answer = '', streamed = '', canStream = false, recovering = false, priorPartial = ''
  const step = (s: AgentStep) => { if (!signal.aborted) { steps.push(s); o.onStep?.(s) } }
  // Leave room for function definitions, call syntax and the final answer without shifting old history.
  let remaining = Math.max(0, o.model.contextSize - 4096)
  const pack = async (result: ToolResult, budget: number) => {
    const output: { meetings?: ToolResult['meetings']; sources: Array<{ n: number; meeting_id: string; title: string; date: string; day: string; at_ms: number | null; text: string }>; note?: string } = { sources: [], ...(result.note ? { note: result.note } : {}) }
    const size = async () => (await count([JSON.stringify(output)]))[0]
    const markCut = () => { output.note = `${result.note ?? ''} Remaining results cut to fit the source limit.`.trim() }
    if (result.meetings) {
      output.meetings = []
      for (const m of result.meetings) {
        output.meetings.push(m)
        if (await size() > budget - 80) { output.meetings.pop(); markCut(); break }
      }
    }
    for (const item of result.items) {
      const existing = sources.find(s => s.meetingId === item.meetingId && s.atMs === item.atMs && s.excerpt === item.text)
      const room = budget - await size() - 160
      if (room < 80) { markCut(); break }
      const text = await cut(item.text, Math.min(RESULT_TOKENS - 80, room), count)
      const n = existing?.n ?? sources.length + 1
      const entry = { n, meeting_id: item.meetingId, title: item.title, date: new Date(item.startedAt).toISOString(), day: new Date(item.startedAt).toLocaleDateString('en-US', { weekday: 'long' }), at_ms: item.atMs, text }
      output.sources.push(entry)
      if (await size() > budget - 40) { output.sources.pop(); markCut(); break }
      if (!existing) sources.push({ n, meetingId: item.meetingId, title: item.title, startedAt: item.startedAt, atMs: item.atMs, excerpt: text })
      if (text !== item.text) markCut()
    }
    o.onSources?.([...sources])
    return output
  }
  try {
    signal.throwIfAborted()
    const head = o.tools.headStart(o.question, o.follow, o.history.at(-1)?.question)
    if (head.clarification) {
      if ('unresolved' in head.clarification) answer = t('Which meeting do you mean?')
      else {
        const { title, dates } = head.clarification
        const labels = dates.slice(0, 2).map(date => new Intl.DateTimeFormat(language(), { year: 'numeric', month: 'short', day: 'numeric' }).format(date))
        if (dates.length > 2) labels.push(t('another date'))
        answer = t('Which {title} meeting do you mean, {dates}?', { title: title.replace(/\s+/g, ' ').slice(0, 100), dates: new Intl.ListFormat(language(), { type: 'disjunction' }).format(labels) })
      }
      o.onSources?.([]); o.onToken?.(answer)
      return { answer, sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: false }
    }
    const searchContext = { meetingIds: head.searchIds, people: head.people, ...(head.followed ? { previousQuestion: o.history.at(-1)?.question } : {}) }
    let mustSearch = !head.items.length || !!head.followed || !!head.needsTranscript, searched = false, supplemented = false
    const summaryOnlyFollow = () => !!head.followed && head.searchIds?.length === 1 && sources.length > 0 && sources.every(s => s.atMs === null)
    const execute = async (call: AgentCall, allowed: boolean, origin?: 'follow-up') => {
      const trace: AgentReadTrace = { name: call.name, args: call.args, status: 'skipped', ...(origin ? { origin } : {}) }
      let packed: string | Awaited<ReturnType<typeof pack>> = 'Tool round limit reached. Answer from existing sources.'
      if (allowed && remaining >= 400 && !signal.aborted && clock() - start < AGENT_MS - 10000) {
        try {
          const got = await untilStopped(o.tools.call(call.name, call.args, { ...searchContext, onSelection: selection => Object.assign(trace, selection) }), exploring)
          signal.throwIfAborted()
          packed = await pack(got, Math.min(RESULT_TOKENS, remaining))
          if (!got.unavailable) searched = true
          trace.status = got.unavailable ? 'unavailable' : 'executed'
          step(got.step)
        } catch (e) {
          if (signal.aborted) throw e
          trace.status = e instanceof ReadArgumentError ? 'rejected' : 'failed'
          packed = e instanceof ReadArgumentError ? e.message.slice(0, 400) : 'This read could not finish. Try another read or answer from existing sources.'
          trace.error = packed
          step({ kind: 'failed' })
        }
      }
      trace.result = packed
      o.onRead?.(trace)
      remaining -= (await count([JSON.stringify(packed)]))[0]
      return packed
    }
    const recent = o.history.slice(-4)
    const question = await cut(o.question, 1200, count)
    const promptOf = () => agentQuestion(question, recent, o.now)
    const instructionsTokens = (await count([agentInstructions]))[0]
    while (recent.length && (await count([promptOf()]))[0] + instructionsTokens > remaining / 2) recent.shift()
    const prompt = promptOf()
    remaining -= (await count([prompt]))[0] + instructionsTokens
    const headText = JSON.stringify(await pack(head, Math.min(3000, remaining)))
    remaining -= (await count([headText]))[0]
    if (head.meetings?.length) step(head.step)
    for (const title of new Set(sources.map(s => s.title))) step({ kind: 'summary', title })
    let history: ChatHistoryItem[] = [{ type: 'system', text: agentInstructions }, { type: 'user', text: prompt + '\n<initial_sources>\n' + headText + '\n</initial_sources>' }, { type: 'model', response: [] }]
    while (!signal.aborted) {
      const final = recovering || supplemented || rounds >= AGENT_ROUNDS || exploration.signal.aborted || clock() - start >= AGENT_MS - 10000 || remaining < 400
      if (final && mustSearch && !searched) throw new Error('The search did not finish before the answer budget ended')
      if (final && !recovering && !supplemented) {
        step({ kind: 'limit' })
        history = [...history, { type: 'user', text: 'Answer now using the sources already read, or ask one short clarifying question. Do not call more tools.' }, { type: 'model', response: [] }]
      }
      streamed = ''
      canStream = (searched || final) && !recovering && !summaryOnlyFollow()
      let result: AgentResponse
      try { result = await untilStopped(o.model.turn({ history, ...(final ? {} : { tools: askTools, requireSearch: mustSearch && !searched }), maxTokens: 1024 }, text => { if (!signal.aborted && (final || !exploring.aborted)) { streamed += text; if (canStream) o.onToken?.(text) } }, final ? signal : exploring), final ? signal : exploring) } catch (e) {
        if (signal.aborted || !exploration.signal.aborted || final) throw e
        o.onReset?.()
        continue
      }
      read += result.read; written += result.written
      history = result.history
      result.text = normalizeCitations(result.text, sources)
      if (!result.calls.length || final) {
        if (!result.text.trim()) {
          if (!recovering && (searched || final && sources.length > 0) && clock() - start < AGENT_MS && remaining >= 200) {
            recovering = true
            priorPartial = streamed
            if (!priorPartial.trim()) o.onReset?.()
            remaining -= result.written + 100
            history = [...history, { type: 'user', text: 'The last response did not contain an answer. Write a plain answer now using the initial summaries and every source already read. Do not emit thinking, control tags or tool calls. If the completed searches found no answer, say so briefly.' }, { type: 'model', response: [] }]
            continue
          }
          if (!streamed.trim() && !priorPartial.trim()) o.onReset?.()
          throw new Error('The model did not finish an answer')
        }
        if (mustSearch && !searched) throw new Error('The model did not complete the required search')
        const cited = new Set(citedIn(result.text))
        if (!final && !searched && !sources.some(s => cited.has(s.n))) {
          mustSearch = true
          remaining -= result.written + 100
          o.onReset?.()
          history = [...history, { type: 'user', text: 'Search for the requested information before answering or concluding it is missing. Use the previous question and current meeting IDs for a follow-up. Choose topic keywords or the parsed date range, not an unrelated date.' }, { type: 'model', response: [] }]
          continue
        }
        // shortcut: recognize English absence replies alongside the existing English follow-up parsing.
        const absent = /\b(?:don't|do not|doesn't|does not) (?:hold|contain|include|provide)\b|\b(?:cannot|can't|couldn't) (?:find|answer)\b/i.test(result.text)
        if (!final && searched && summaryOnlyFollow() && !supplemented && absent && !cited.size && rounds < AGENT_ROUNDS && remaining - result.written - 100 >= 400 && !exploring.aborted && clock() - start < AGENT_MS - 10000) {
          supplemented = true
          rounds++
          remaining -= result.written + 100
          o.onReset?.()
          const packed = await execute({ name: 'get_transcript', args: { meeting_id: head.searchIds![0], from_ms: 0, to_ms: 300000 } }, true, 'follow-up')
          // This application-initiated read is evidence, never a fabricated model function call.
          history = [...history, { type: 'user', text: 'The search only returned summary evidence. The application read one bounded transcript window for this follow-up. Use all initial and retrieved sources to answer now without more tools. This is only a window, not a complete transcript search.\n<additional_sources>\n' + JSON.stringify(packed) + '\n</additional_sources>' }, { type: 'model', response: [] }]
          continue
        }
        if (!canStream) { if (priorPartial) o.onReset?.(); o.onToken?.(result.text) }
        answer = result.text; break
      }
      o.onReset?.()
      rounds++
      remaining -= result.written + 100
      // The worker constrains parallel calls to one; reject an unexpected batch without executing it.
      for (const call of result.calls) {
        const packed = await execute(call, result.calls.length === 1)
        const last = history.at(-1)
        if (last?.type !== 'model') throw new Error('Model history must end in a response')
        // Copy only the last container; all earlier turns and function results remain unchanged.
        history = [...history.slice(0, -1), { ...last, response: [...last.response, { type: 'functionCall', startsNewChunk: call === result.calls[0], name: call.name, params: call.args, result: packed, ...(call.raw ? { rawCall: call.raw } : {}) }] }]
      }
    }
  } catch (e) {
    if (!deadline.signal.aborted || o.signal?.aborted) throw e
    answer = canStream ? streamed : priorPartial
  } finally { clearTimeout(timer); clearTimeout(explorationTimer) }
  if (!answer.trim() && !deadline.signal.aborted) throw new Error('The model did not finish an answer')
  return { answer: tidyCitations(withoutPreamble(answer), sources), sources, steps, rounds, seconds: (clock() - start) / 1000, read, written, timedOut: deadline.signal.aborted }
}
