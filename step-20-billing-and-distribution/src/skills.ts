/**
 * Skills over MCP (step 10), with the SDK's own extension
 * (@modelcontextprotocol/server/ext/skills).
 *
 * What the SDK does for us: the skills/list and skills/get methods, the
 * skill:// resource template that resources/read uses for skill files,
 * declaring the io.modelcontextprotocol/skills capability, checking every
 * entry (frontmatter, digests, sizes) and adding the cache fields.
 *
 * What we decide here:
 *  - WHICH skills each caller sees. The shared monthly-sales-review skill
 *    (skills/ in the repo, packed by scripts/build-skills.ts) for everyone,
 *    plus the company-playbook skill built from THIS company's row in Neon,
 *    only when its admins have written one. The company comes from the
 *    verified tenant context, never from a URI or any other input: every
 *    company asks for the same URI and gets its own content.
 *  - The CACHE SCOPE: private, because the list and the playbook depend on
 *    the caller. A shared cache must never hand one company's playbook to
 *    another. ttlMs is short, so an admin's change reaches clients quickly.
 *
 * The SkillSource is built per request, like the server, and keeps nothing
 * after it.
 */
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { SHARED_SKILLS } from "../dist/skills-bundle";
import { renderPlaybookSkill, type Playbook } from "./playbook";

/** Every skill this server serves lives under this URI: skill://stockroom/<skill>/<file>. */
export const SKILL_BASE = "skill://stockroom/";
export const PLAYBOOK_SKILL = "company-playbook";
/** 60 seconds, private to the caller (see above). */
export const SKILLS_CACHE = { ttlMs: 60_000, cacheScope: "private" as const };

const MARKDOWN = "text/markdown";

/** The shared skills' entries (digests), worked out once per isolate from the bundled files: code, not data. */
let sharedEntries: Promise<Skill[]> | undefined;
function shared(): Promise<Skill[]> {
  sharedEntries ??= Promise.all(Object.entries(SHARED_SKILLS).map(([name, files]) => skillEntry(name, files, { baseUri: SKILL_BASE })));
  return sharedEntries;
}

/** A record's own entry only, so a URI like skill://stockroom/constructor/x finds nothing. */
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** Splits skill://stockroom/<skill>/<path> into its skill and file path. */
function parse(uri: string): { skill: string; path: string } | null {
  if (!uri.startsWith(SKILL_BASE)) return null;
  const [skill, ...rest] = uri.slice(SKILL_BASE.length).split("/");
  return skill && rest.length ? { skill, path: rest.join("/") } : null;
}

/**
 * The skills for ONE caller. `loadPlaybook` reads the caller's company
 * playbook from Neon (in a read-only transaction for that company); it runs
 * at most once per request, and only when the playbook is actually needed.
 */
export function skillSource(loadPlaybook: () => Promise<Playbook | null>): SkillSource {
  let playbook: Promise<{ files: Record<string, string>; entry: Skill } | null> | undefined;
  const companyPlaybook = () =>
    (playbook ??= loadPlaybook().then(async (p) => {
      if (!p) return null;
      const files = { "SKILL.md": renderPlaybookSkill(p) };
      return { files, entry: await skillEntry(PLAYBOOK_SKILL, files, { baseUri: SKILL_BASE }) };
    }));
  const all = async () => {
    const own = await companyPlaybook();
    return own ? [...(await shared()), own.entry] : await shared();
  };

  return {
    async list() {
      return { skills: await all() };
    },
    async get(uri) {
      const target = parse(uri);
      if (!target || target.path !== "SKILL.md") return undefined;
      if (target.skill === PLAYBOOK_SKILL) return (await companyPlaybook())?.entry;
      return (await shared()).find((s) => s.uri === uri);
    },
    async read(uri) {
      const target = parse(uri);
      if (!target) return undefined;
      // Shared files never touch the database.
      const files = target.skill === PLAYBOOK_SKILL ? (await companyPlaybook())?.files : own(SHARED_SKILLS, target.skill);
      const text = files && own(files, target.path);
      return text === undefined ? undefined : { text, mimeType: MARKDOWN };
    },
  };
}

/** The skills extension for one request; attach it to that request's server. */
export function skillsExtension(loadPlaybook: () => Promise<Playbook | null>): SkillsExtension {
  return new SkillsExtension({ source: skillSource(loadPlaybook), baseUri: SKILL_BASE, cacheHint: SKILLS_CACHE });
}
