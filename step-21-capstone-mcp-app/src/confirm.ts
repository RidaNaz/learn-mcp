/**
 * Server-side confirmation for destructive tools. Step 2 started it, step 9
 * added it to remove_member and add_policy_document, and step 16 seals it.
 *
 * Telling the model "confirm with the user first" is only a request, and the
 * model can skip it. Here the SERVER refuses to act until the user has said
 * yes. Since step 16 it also refuses a yes it can't prove it asked for.
 *
 *   1. The client can show a form (form-mode elicitation, 2026-07-28).
 *      - The first call returns `input_required`: a form asking the user to TYPE
 *        a word the tool names (the person's email, the document id, CLEAR or
 *        REPLACE), plus a sealed `requestState`.
 *      - The client retries with the user's answer and the same `requestState`.
 *      - On the retry, the server acts only if that state verifies and the
 *        typed word matches.
 *      - Answers sent without a state the server sealed are refused. This is
 *        the step 15 gap: a client could send "accept" on the first call.
 *   2. The client can't show forms (the two-call fallback).
 *      - The first call changes nothing. It returns a summary and a sealed
 *        `confirmation_token`.
 *      - Only a second call that sends that token back, after the user agreed
 *        in the chat, acts. `confirm: true` no longer exists, so the model
 *        can't skip the first call.
 *
 * The seal is MCP SDK v2's createRequestStateCodec: HMAC-SHA256 with a key
 * from the Worker secret CONFIRM_STATE_KEY, an expiry, and a constant-time
 * check. The codec binds only what our `bind` function gives it, so `bindValue`
 * below is the whole security argument.
 *
 * The codec is built per call rather than through the SDK's server-wide
 * `requestState.verify` hook. That hook runs before the tool and can't see the
 * tool's name or arguments. Building it inside the tool, where it can bind
 * both, means a confirmation for one action can't confirm another.
 */
import {
  CLIENT_CAPABILITIES_META_KEY,
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";

/** JSON with keys sorted at every level, so equal arguments give equal text (what a sealed confirmation is bound to). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** How long a confirmation stays valid: long enough to read the form, too short to keep. */
export const CONFIRM_TTL_SECONDS = 300;

/** The form the user sees: one text box, for the word the tool names. */
export const confirmationForm = z.object({
  confirm_text: z.string().max(300).describe("Type it exactly to confirm"),
});

/** The fallback's input on every destructive tool. */
export const confirmationTokenInput = z
  .string()
  .min(10)
  .max(2000)
  .optional()
  .describe(
    "Leave this out on the first call. That call changes nothing and returns a confirmation_token. Send that token back ONLY after the user has explicitly agreed in the conversation.",
  );

/** Who asks: the verified company and user of this request (never tool input). */
export interface Asker {
  orgId: string;
  userId: string;
}

/** What the sealed state holds (signed, not secret: never put a secret here). */
interface ConfirmState {
  purpose: "confirm";
  mode: "form" | "token";
}

/**
 * EVERYTHING the seal is bound to. It's a version tag, then the company, the
 * user, the tool and the tool's arguments in canonical JSON (key order doesn't
 * matter), separated by NUL characters.
 *
 * A state minted for another company, another user, another tool or other
 * arguments gets a different binding tag, and the codec refuses it ('bind').
 * The codec adds the expiry and the HMAC itself.
 */
export function bindValue(asker: Asker, tool: string, args: Record<string, unknown>): string {
  return ["stockroom.confirm.v1", asker.orgId, asker.userId, tool, canonicalJson(args)].join("\u0000");
}

/** A codec for this one action. `ttlSeconds` is overridable only so tests can mint an expired state. */
export function confirmationCodec(key: string, asker: Asker, tool: string, args: Record<string, unknown>, ttlSeconds = CONFIRM_TTL_SECONDS) {
  const bound = bindValue(asker, tool, args);
  return createRequestStateCodec<ConfirmState>({ key, ttlSeconds, bind: () => bound });
}

/**
 * Did the client say, on this request, that it can show the user a form?
 * Since 2026-07-28 every request carries its client's capabilities in `_meta`,
 * so a stateless server needs no session to know.
 */
export function canElicit(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { form?: unknown } } | undefined;
  return caps?.elicitation?.form !== undefined;
}

/** URL mode is separate from form mode; clients can support either or both. */
export function canElicitUrl(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: { url?: unknown } } | undefined;
  return caps?.elicitation?.url !== undefined;
}

export function urlElicitationParams(url: string, elicitationId: string, message: string) {
  return { mode: "url" as const, url, elicitationId, message };
}

export interface ConfirmationAsk {
  /** The question in the form, naming exactly what will change. */
  question: string;
  /** What the user must type: an email, a document id, or a word like CLEAR. */
  typed: string;
  /** The fallback's text to the model: what will change and how to confirm. */
  fallback: string;
  /** What the tool says when the user declines the form or types something else. */
  declined: string;
}

export interface ConfirmationCheck {
  /** The HMAC key: the CONFIRM_STATE_KEY secret. */
  key: string;
  asker: Asker;
  tool: string;
  /** The tool's arguments WITHOUT confirmation_token, exactly as the handler received them. */
  args: Record<string, unknown>;
  /** The fallback's confirmation_token, if the model sent one. */
  token: string | undefined;
  ask: ConfirmationAsk;
}

/** Why a confirmation is refused. It's the same message whatever the cause, so it tells an attacker nothing. */
export const REFUSED =
  "Not done: this confirmation is missing, expired, changed, or belongs to another person or action, so the server refused it. Nothing was changed. Start again without a confirmation_token, and ask the user.";

const refused = () => ({ isError: true, content: [{ type: "text" as const, text: REFUSED }] });

/** Verifies a sealed state, or null. The codec's reason (mac, bind, expired, malformed) stays in here. */
async function opened(codec: ReturnType<typeof confirmationCodec>, state: string, ctx: ServerContext): Promise<ConfirmState | null> {
  try {
    const value = await codec.verify(state, ctx);
    return value?.purpose === "confirm" ? value : null;
  } catch {
    return null;
  }
}

/** Case and outer spaces don't matter; anything else does. */
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Returns null when the user has confirmed THIS action, so the tool may act
 * now. Otherwise it returns what the tool must return instead: the form
 * request, a refusal, the "declined" answer, or the fallback's token. Nothing
 * has changed in any of those cases.
 */
export async function requireConfirmation(ctx: ServerContext, check: ConfirmationCheck) {
  const codec = confirmationCodec(check.key, check.asker, check.tool, check.args);

  if (canElicit(ctx)) {
    const responses = ctx.mcpReq.inputResponses;
    if (responses?.confirm === undefined) {
      // First round: ask, and seal what we asked about.
      return inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${check.ask.question}\n\nTo confirm, type: ${check.ask.typed}`,
            requestedSchema: confirmationForm,
          }),
        },
        requestState: await codec.mint({ purpose: "confirm", mode: "form" }, ctx),
      });
    }
    // A retry carrying answers: they count only with OUR sealed state for this action.
    const raw = ctx.mcpReq.requestState<unknown>();
    const state = typeof raw === "string" ? await opened(codec, raw, ctx) : null;
    if (state?.mode !== "form") return refused();
    const answer = acceptedContent(responses, "confirm", confirmationForm);
    if (!answer || !sameText(answer.confirm_text, check.ask.typed)) {
      return { content: [{ type: "text" as const, text: check.ask.declined }], structuredContent: { done: false, cancelled: true } };
    }
    return null;
  }

  // The two-call fallback.
  if (check.token === undefined) {
    const token = await codec.mint({ purpose: "confirm", mode: "token" }, ctx);
    return {
      content: [{ type: "text" as const, text: `${check.ask.fallback} The confirmation_token is valid for ${CONFIRM_TTL_SECONDS / 60} minutes, only for this action, these arguments and this user.` }],
      structuredContent: { done: false, needsConfirmation: true, confirmation_token: token },
    };
  }
  const state = await opened(codec, check.token, ctx);
  return state?.mode === "token" ? null : refused();
}
