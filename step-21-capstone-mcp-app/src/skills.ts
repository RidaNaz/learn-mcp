/**
 * Skills over MCP. The shared weekly-reorder-review skill for every company,
 * plus a company-playbook skill built from this company's row, served only to
 * that company. The list is private, so one company's rules are never cached
 * for another.
 */
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { SHARED_SKILLS } from "../dist/skills-bundle";
import { renderPlaybookSkill, type Playbook } from "./playbook";

export const SKILL_BASE = "skill://stockroom/";
export const PLAYBOOK_SKILL = "company-playbook";
export const SKILLS_CACHE = { ttlMs: 60_000, cacheScope: "private" as const };

const MARKDOWN = "text/markdown";

let sharedEntries: Promise<Skill[]> | undefined;
function shared(): Promise<Skill[]> {
  sharedEntries ??= Promise.all(Object.entries(SHARED_SKILLS).map(([name, files]) => skillEntry(name, files, { baseUri: SKILL_BASE })));
  return sharedEntries;
}

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

function parse(uri: string): { skill: string; path: string } | null {
  if (!uri.startsWith(SKILL_BASE)) return null;
  const [skill, ...rest] = uri.slice(SKILL_BASE.length).split("/");
  return skill && rest.length ? { skill, path: rest.join("/") } : null;
}

export function skillSource(loadPlaybook: () => Promise<Playbook | null>): SkillSource {
  let playbook: Promise<{ files: Record<string, string>; entry: Skill } | null> | undefined;
  const companyPlaybook = () =>
    (playbook ??= loadPlaybook().then(async (p) => {
      if (!p) return null;
      const files = { "SKILL.md": renderPlaybookSkill(p) };
      return { files, entry: await skillEntry(PLAYBOOK_SKILL, files, { baseUri: SKILL_BASE }) };
    }));
  const all = async () => {
    const extra = await companyPlaybook();
    return extra ? [...(await shared()), extra.entry] : await shared();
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
      const files = target.skill === PLAYBOOK_SKILL ? (await companyPlaybook())?.files : own(SHARED_SKILLS, target.skill);
      const text = files && own(files, target.path);
      return text === undefined ? undefined : { text, mimeType: MARKDOWN };
    },
  };
}

export function skillsExtension(loadPlaybook: () => Promise<Playbook | null>): SkillsExtension {
  return new SkillsExtension({ source: skillSource(loadPlaybook), baseUri: SKILL_BASE, cacheHint: SKILLS_CACHE });
}
