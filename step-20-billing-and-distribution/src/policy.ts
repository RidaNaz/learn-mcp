/**
 * Splitting a policy document into PASSAGES: one per numbered rule (book
 * lesson 19.13). One rule per passage means a search returns exactly the rule
 * that answers the question, and its line (the rule's number) is the citation
 * a person can check in seconds. (Whole-document chunks scored 7 of 10 in the
 * book's question set; one per rule scored 10 of 10.)
 *
 * The format is plain Markdown:
 *
 *   # Discounts
 *   1. New customers may get at most 10% off their first order.
 *   2. Orders over PKR 500,000 may get up to 15% off,
 *      with a sales manager's approval.      <- an indented line continues rule 2
 *
 * Used by `npm run embed` and by the add_policy_document tool, so both split
 * documents the same way. No Workers-only imports, so Node can use it too.
 */

export const POLICY_LIMITS = { maxChars: 8000, maxRules: 50, maxRuleChars: 1000 } as const;

export interface PolicyPassage {
  /** The rule's own number: the citation. */
  line: number;
  content: string;
}

export interface PolicyDocument {
  documentId: string;
  title: string;
  passages: PolicyPassage[];
}

/** A document id: lower-case words joined by hyphens, e.g. "credit-terms". */
export const DOCUMENT_ID = /^[a-z][a-z0-9-]{1,39}$/;

/** A clear, recoverable error: what was wrong and how to fix it. */
export class PolicyFormatError extends Error {}

/**
 * Splits `text` into one passage per numbered rule. The title is the first
 * `# ` heading, or `title` if given. Throws PolicyFormatError if the document
 * is empty, too large, or its rule numbers repeat.
 */
export function splitPolicy(documentId: string, text: string, title?: string): PolicyDocument {
  if (!DOCUMENT_ID.test(documentId)) {
    throw new PolicyFormatError(`The document id "${documentId}" must be 2-40 lower-case letters, digits and hyphens, starting with a letter (e.g. "credit-terms").`);
  }
  if (text.length > POLICY_LIMITS.maxChars) {
    throw new PolicyFormatError(`The document is ${text.length} characters; the limit is ${POLICY_LIMITS.maxChars}. Split it into smaller documents.`);
  }

  let heading: string | undefined;
  const passages: PolicyPassage[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === "") continue;
    const h = /^#\s+(.+)$/.exec(line);
    if (h) {
      heading ??= h[1]!.trim();
      continue;
    }
    const rule = /^\s{0,3}(\d{1,3})[.)]\s+(.+)$/.exec(line);
    if (rule) {
      passages.push({ line: Number(rule[1]), content: rule[2]!.trim() });
      continue;
    }
    // An indented line continues the rule above it; anything else is outside a rule.
    const last = passages.at(-1);
    if (last && /^\s+\S/.test(line)) last.content = `${last.content} ${line.trim()}`;
  }

  const finalTitle = (title ?? heading ?? "").trim();
  if (!finalTitle) throw new PolicyFormatError("Give the document a title (a first line like `# Discounts`).");
  if (finalTitle.length > 120) throw new PolicyFormatError("The title must be 120 characters or fewer.");
  if (passages.length === 0) {
    throw new PolicyFormatError("No numbered rules found. Write each rule on its own line, starting with its number: `1. New customers may get…`.");
  }
  if (passages.length > POLICY_LIMITS.maxRules) {
    throw new PolicyFormatError(`The document has ${passages.length} rules; the limit is ${POLICY_LIMITS.maxRules}.`);
  }
  const seen = new Set<number>();
  for (const p of passages) {
    if (p.line < 1 || p.line > 500) throw new PolicyFormatError(`Rule numbers must be between 1 and 500 (found ${p.line}).`);
    if (seen.has(p.line)) throw new PolicyFormatError(`Rule ${p.line} appears twice. Each rule needs its own number, because the number is the citation.`);
    seen.add(p.line);
    if (p.content.length > POLICY_LIMITS.maxRuleChars) {
      throw new PolicyFormatError(`Rule ${p.line} is ${p.content.length} characters; the limit is ${POLICY_LIMITS.maxRuleChars}. Split it into two rules.`);
    }
  }
  return { documentId, title: finalTitle, passages };
}

/** "Discounts, rule 3": how an answer cites a passage. */
export const citation = (title: string, line: number) => `${title}, rule ${line}`;
