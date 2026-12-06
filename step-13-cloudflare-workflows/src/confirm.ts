/**
 * Server-side confirmation for destructive tools (back from step 2, added to
 * remove_member and add_policy_document in step 9).
 *
 * A sentence like "confirm with the user first" in a tool description is only
 * a request to the model, which can skip it. Here the SERVER refuses to act
 * until the user has said yes:
 *
 *   1. The client can show a form (form-mode elicitation, 2026-07-28): the
 *      server asks the user directly with `input_required`, and the client
 *      retries the same call with the user's answer. The model can't answer
 *      the form for them, and `confirm: true` from the model is ignored.
 *   2. Otherwise, a plain two-call fallback: the first call changes nothing
 *      and returns `needsConfirmation`; only a second call with `confirm: true`,
 *      made after the user agreed in the chat, acts. Step 16 replaces this with
 *      a sealed requestState bound to the company, user, tool and arguments.
 */
import { CLIENT_CAPABILITIES_META_KEY, acceptedContent, inputRequired, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

/** The form the user sees: one tick box. */
export const confirmationForm = z.object({
  confirm: z.boolean().describe("Yes, I confirm"),
});

/** The `confirm` input every destructive tool takes, for the fallback path. */
export const confirmInput = z
  .boolean()
  .optional()
  .describe("Set to true only after the user has explicitly agreed in the conversation. Leave it out on the first call.");

/**
 * Did the client say, on this request, that it can show the user a form?
 * Since 2026-07-28 every request carries its client's capabilities in `_meta`,
 * so a stateless server needs no session to know.
 */
export function canElicit(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  return caps?.elicitation !== undefined;
}

export interface ConfirmationAsk {
  /** The question in the form, naming exactly what will change. */
  question: string;
  /** The fallback's text to the model: what will change and how to confirm. */
  fallback: string;
  /** What the tool says when the user declines the form. */
  declined: string;
}

/**
 * Returns null when the user has confirmed, so the tool may act now. Otherwise
 * returns what the tool must return instead: the form request, the "declined"
 * answer, or the fallback's needsConfirmation answer. Nothing has changed in
 * any of those cases.
 */
export function needsConfirmation(ctx: ServerContext, confirm: boolean | undefined, ask: ConfirmationAsk) {
  if (canElicit(ctx)) {
    const answer = acceptedContent(ctx.mcpReq.inputResponses, "confirm", confirmationForm);
    if (answer?.confirm === true) return null;
    if (ctx.mcpReq.inputResponses?.confirm !== undefined) {
      // The user saw the form and declined, cancelled or left the box unticked.
      return { content: [{ type: "text" as const, text: ask.declined }], structuredContent: { done: false, cancelled: true } };
    }
    return inputRequired({
      inputRequests: { confirm: inputRequired.elicit({ message: ask.question, requestedSchema: confirmationForm }) },
    });
  }
  if (confirm === true) return null;
  return { content: [{ type: "text" as const, text: ask.fallback }], structuredContent: { done: false, needsConfirmation: true } };
}
