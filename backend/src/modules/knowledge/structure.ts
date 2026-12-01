import { z } from 'zod';

/**
 * Guided knowledge capture: the questions, the structured document they
 * become, and how one is turned into the other.
 *
 * Structuring goes through one function, `structure()`. Today it is rule-based
 * and only rearranges what the employee wrote — it never adds facts. In Phase 7
 * an AI provider can sit behind the same function; its output is validated
 * against `contentSchema`, and the rule-based version remains the fallback, so
 * capture works whether or not AI is configured.
 */

export const QUESTIONS = [
  { key: 'whatItDoes', label: 'What does this process do?', required: true },
  { key: 'whyRequired', label: 'Why is it required?', required: true },
  { key: 'systems', label: 'What systems are involved?', required: false },
  { key: 'howItWorks', label: 'How does it normally work?', required: true },
  { key: 'triggers', label: 'What triggers it?', required: false },
  { key: 'dependencies', label: 'What are the dependencies?', required: false },
  { key: 'commonFailures', label: 'What are common failures?', required: false },
  { key: 'howDetect', label: 'How do you detect problems?', required: false },
  { key: 'howRecover', label: 'How do you recover?', required: false },
  { key: 'undocumented', label: 'What is undocumented?', required: false },
  { key: 'whoTakesOver', label: 'Who should take over?', required: false },
  { key: 'successorShouldKnow', label: 'What should the successor know?', required: false },
] as const;
export type AnswerKey = (typeof QUESTIONS)[number]['key'];

const answer = z.string().trim().max(4000).optional().transform((v) => v || undefined);
export const answersSchema = z
  .object(Object.fromEntries(QUESTIONS.map((q) => [q.key, answer])) as Record<AnswerKey, typeof answer>)
  .superRefine((value, ctx) => {
    for (const q of QUESTIONS) {
      if (q.required && (value[q.key]?.length ?? 0) < 10) ctx.addIssue({ code: 'custom', path: [q.key], message: 'Please answer this in a sentence or two.' });
    }
  });
export type Answers = z.infer<typeof answersSchema>;

const line = z.string().trim().min(1).max(600);
const lines = z.array(line).max(40).default([]);
const para = z.string().trim().max(4000).default('');
export const contentSchema = z.object({
  summary: z.string().trim().min(1, 'Add a summary.').max(1500),
  purpose: para,
  scope: para,
  dependencies: lines,
  procedure: lines,
  commonIssues: lines,
  troubleshooting: para,
  recovery: para,
  relatedSystems: lines,
  /** What the owner said is not written down anywhere else. */
  gaps: para,
  successorNotes: para,
});
export type Content = z.infer<typeof contentSchema>;

/** Splits an answer into separate items: one per line or bullet, else one per sentence. */
function items(text: string | undefined, sentenceSplit = true): string[] {
  if (!text) return [];
  const byLine = text.split(/\r?\n|;/).map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  if (byLine.length > 1 || !sentenceSplit) return byLine.slice(0, 40);
  return (text.match(/[^.!?]+[.!?]?/g) ?? [text]).map((s) => s.trim()).filter((s) => s.length > 2).slice(0, 40);
}
const list = (text: string | undefined) => (text ? text.split(/\r?\n|,|;/).map((s) => s.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean).slice(0, 40) : []);
const firstSentence = (text: string) => (text.match(/^[^.!?]+[.!?]?/)?.[0] ?? text).trim();

/**
 * Arranges the owner's answers into the documentation sections.
 * Nothing is invented: a section the owner did not cover stays empty and is
 * shown as "not provided", so gaps are visible rather than papered over.
 */
export function structure(a: Answers): { content: Content; generatedBy: 'rules'; emptySections: string[] } {
  const content: Content = {
    summary: firstSentence(a.whatItDoes ?? ''),
    purpose: a.whyRequired ?? '',
    // The first sentence is the summary; scope is whatever else they said it covers, and when it applies.
    scope: [(a.whatItDoes ?? '').slice(firstSentence(a.whatItDoes ?? '').length).trim(), a.triggers ? `Triggered by: ${a.triggers}` : ''].filter(Boolean).join('\n\n'),
    dependencies: items(a.dependencies, false),
    procedure: items(a.howItWorks),
    commonIssues: items(a.commonFailures),
    troubleshooting: a.howDetect ?? '',
    recovery: a.howRecover ?? '',
    relatedSystems: list(a.systems),
    gaps: a.undocumented ?? '',
    successorNotes: a.successorShouldKnow ?? '',
  };
  const emptySections = Object.entries(content).filter(([, v]) => (Array.isArray(v) ? v.length === 0 : !v)).map(([k]) => k);
  return { content, generatedBy: 'rules', emptySections };
}
