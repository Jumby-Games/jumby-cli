import pc from "picocolors";
import { JumbyApiClient } from "../lib/api-client.js";
import { resolveApiUrl } from "../lib/auth.js";
import { printJson } from "../lib/output.js";

interface SkillsOptions {
  apiUrl?: string;
  json?: boolean;
}

export async function runSkillsList(options: SkillsOptions): Promise<void> {
  const client = new JumbyApiClient({ apiUrl: await resolveApiUrl(options.apiUrl) });
  const result = await client.listSkills();
  if (options.json) {
    printJson(result);
    return;
  }

  console.log(result.skills.map((skill) => [
    `${pc.bold(skill.slug)} — ${skill.title}`,
    `  ${skill.description}`,
    `  When to use: ${skill.whenToUse}`,
    `  Referenced files: ${skill.referencedFiles.join(", ") || "(none)"}`,
  ].join("\n")).join("\n\n"));
}

export async function runSkillsRead(
  slug: string,
  files: string[],
  options: SkillsOptions
): Promise<void> {
  const client = new JumbyApiClient({ apiUrl: await resolveApiUrl(options.apiUrl) });
  const result = await client.readSkill(slug, files);
  if (options.json) {
    printJson(result);
    return;
  }

  process.stdout.write(result.skill.markdown);
  for (const file of result.skill.files) {
    process.stdout.write(`\n\n---\n\n## Referenced file: ${file.path}\n\n${file.markdown}`);
  }
}
