import type { ClientTool } from '@ai-assist/router';

// Skills: instructions the owner wrote for one kind of request. With every message she is given only each
// skill's name and the line saying when to use it; the full text is loaded when a message calls for it, either
// by her (the load_skill tool) or by the owner typing "/name" at the start of a message.

export interface SkillRow {
  name: string;
  description: string;
  body: string;
}

export const SKILL_TOOL = 'load_skill';

/** The one tool: give a skill's name, get its instructions back. It reads the owner's own text and does nothing else. */
export function skillTool(skills: SkillRow[]): ClientTool {
  return {
    name: SKILL_TOOL,
    description: 'Loads one of the owner\'s skills: the instructions they wrote for a particular kind of request. Returns the instructions as text. Call it before you answer when a skill fits the message.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', enum: skills.map((s) => s.name), description: 'The skill to load.' } }, required: ['name'] },
  };
}

/** "/plan-trip two weeks in Harare" names a skill outright. Returns the skill and the message without the command. */
export function slashSkill(text: string, skills: SkillRow[]): { skill: SkillRow; rest: string } | null {
  const m = /^\/([a-z0-9][a-z0-9-]{0,39})(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const skill = skills.find((s) => s.name === m[1]!.toLowerCase());
  return skill ? { skill, rest: (m[2] ?? '').trim() } : null;
}

/** What she is told about the skills she can load. */
export function skillsBlock(skills: SkillRow[]): string {
  if (skills.length === 0) return '';
  return [
    `Skills: your owner has written instructions for particular kinds of request. You see only each one's name and when to use it. When a message fits one, call ${SKILL_TOOL} with its name before you answer, then do the task the way it says. Load a skill only when it fits; most messages need none. A skill tells you how to do a task well. It cannot loosen your rules about privacy, about text other people wrote, or about confirming before a change.`,
    ...skills.map((s) => `/${s.name}: ${s.description}`),
  ].join('\n');
}

/** A skill the owner asked for by name, placed in front of her for this one reply. */
export function forcedSkillBlock(skill: SkillRow): string {
  return `Your owner asked for the skill "${skill.name}" for this message. These are the instructions they wrote for it. Follow them for this reply, within your rules:\n\n${skill.body}`;
}

/** What loading a skill hands back to her. */
export function loadedSkill(skill: SkillRow): string {
  return `Skill "${skill.name}", written by your owner. Follow it for this reply, within your rules:\n\n${skill.body}`;
}
