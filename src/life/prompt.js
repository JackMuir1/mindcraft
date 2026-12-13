// Fills the $LIFE_* placeholders of the life system prompt.
import settings from '../agent/settings.js';
import { lifeConfig, lifeRulesText } from './rules.js';

/** The birth paragraph: age 0, parents, max age estimate; never the exact deadline. */
export function lifeIntro(name, birth = {}, cfg = lifeConfig(settings)) {
    const parents = Array.isArray(birth.parents) && birth.parents.length
        ? `Your parents are ${birth.parents.join(' and ')} (generation ${birth.generation ?? 1}).`
        : 'You are one of the first agents in this world (generation 0).';
    const estimate = Number.isFinite(birth.max_age_estimate) ? `about ${birth.max_age_estimate} s` : 'unknown';
    return `You are ${name}. You were just born: your age is 0 s. ${parents} Your maximum age is ${estimate} `
        + `(life-seconds; 1 life-second = ${cfg.time_scale} real second${cfg.time_scale === 1 ? '' : 's'}). You do not know the exact moment you will die.`;
}

export async function renderLifePrompt(prompt, agent) {
    const cfg = lifeConfig(settings);
    if (prompt.includes('$LIFE_INTRO')) prompt = prompt.replaceAll('$LIFE_INTRO', lifeIntro(agent.name, settings.life_birth || {}, cfg));
    if (prompt.includes('$LIFE_RULES')) prompt = prompt.replaceAll('$LIFE_RULES', lifeRulesText(cfg));
    if (prompt.includes('$LIFE_STATE')) prompt = prompt.replaceAll('$LIFE_STATE', agent.life ? await agent.life.statusText() : '');
    return prompt;
}
