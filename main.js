import * as Mindcraft from './src/mindcraft/mindcraft.js';
import settings from './settings.js';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { readFileSync } from 'fs';
import { parseBooleanEnv, parseIntegerEnv, parseJsonEnv, parseJsonObjectEnv } from './src/utils/env.js';
import { andyKeyWarning } from './src/models/andy.js';
import { armSmokeWatchdog, clampSmokeSeconds, SMOKE_DEFAULT_SECONDS } from './src/utils/smoke.js';

function parseArguments() {
    return yargs(hideBin(process.argv))
        .option('profiles', {
            type: 'array',
            describe: 'List of agent profile paths',
        })
        .option('task_path', {
            type: 'string',
            describe: 'Path to task file to execute'
        })
        .option('task_id', {
            type: 'string',
            describe: 'Task ID to execute'
        })
        .option('life', {
            type: 'boolean',
            describe: 'Run the Life Test experiment (life_enabled)'
        })
        .option('smoke', {
            type: 'boolean',
            describe: 'Bounded verification run: agents log in, then exit within 60s'
        })
        .option('smoke_no_llm', {
            type: 'boolean',
            describe: 'Smoke run with every model replaced by an offline stub (no AI API calls); implies --smoke'
        })
        .option('smoke_seconds', {
            type: 'number',
            describe: 'Seconds to stay up after login with --smoke (default 30, max 60)'
        })
        .help()
        .alias('help', 'h')
        .parse();
}
const args = parseArguments();
if (args.life) {
    settings.life_enabled = true;
}
if (args.smoke_no_llm) settings.smoke_no_llm = true;
if (args.smoke || args.smoke_no_llm) {
    settings.smoke_test_seconds = clampSmokeSeconds(args.smoke_seconds ?? SMOKE_DEFAULT_SECONDS) || SMOKE_DEFAULT_SECONDS;
    settings.auto_open_ui = false;
}
if (args.profiles) {
    settings.profiles = args.profiles;
}
if (args.task_path) {
    let tasks = JSON.parse(readFileSync(args.task_path, 'utf8'));
    if (args.task_id) {
        settings.task = tasks[args.task_id];
        settings.task.task_id = args.task_id;
    }
    else {
        throw new Error('task_id is required when task_path is provided');
    }
}

// Parse the individual environment overrides with explicit types. Apply them
// before SETTINGS_JSON to preserve the repository's existing precedence: the
// bulk SETTINGS_JSON object remains the final environment-level override.
const explicitEnvOverrides = {};
if (process.env.MINECRAFT_PORT !== undefined) {
    explicitEnvOverrides.port = parseIntegerEnv(process.env.MINECRAFT_PORT, 'MINECRAFT_PORT', { min: -1, max: 65535 });
}
if (process.env.MINDSERVER_PORT !== undefined) {
    explicitEnvOverrides.mindserver_port = parseIntegerEnv(process.env.MINDSERVER_PORT, 'MINDSERVER_PORT', { min: 1, max: 65535 });
}
if (process.env.PROFILES !== undefined) {
    const profiles = parseJsonEnv(process.env.PROFILES, 'PROFILES');
    if (!Array.isArray(profiles)) {
        throw new Error('PROFILES must be a JSON array.');
    }
    if (profiles.length > 0) {
        explicitEnvOverrides.profiles = profiles;
    }
}
if (process.env.INSECURE_CODING !== undefined) {
    explicitEnvOverrides.allow_insecure_coding = parseBooleanEnv(process.env.INSECURE_CODING, 'INSECURE_CODING');
}
if (process.env.BLOCKED_ACTIONS !== undefined) {
    const blockedActions = parseJsonEnv(process.env.BLOCKED_ACTIONS, 'BLOCKED_ACTIONS');
    if (!Array.isArray(blockedActions)) {
        throw new Error('BLOCKED_ACTIONS must be a JSON array.');
    }
    explicitEnvOverrides.blocked_actions = blockedActions;
}
if (process.env.MAX_MESSAGES !== undefined) {
    explicitEnvOverrides.max_messages = parseIntegerEnv(process.env.MAX_MESSAGES, 'MAX_MESSAGES', { min: 1 });
}
if (process.env.NUM_EXAMPLES !== undefined) {
    explicitEnvOverrides.num_examples = parseIntegerEnv(process.env.NUM_EXAMPLES, 'NUM_EXAMPLES', { min: 0 });
}
if (process.env.LOG_ALL !== undefined) {
    explicitEnvOverrides.log_all_prompts = parseBooleanEnv(process.env.LOG_ALL, 'LOG_ALL');
}
Object.assign(settings, explicitEnvOverrides);

if (process.env.SETTINGS_JSON !== undefined) {
    try {
        Object.assign(settings, parseJsonObjectEnv(process.env.SETTINGS_JSON, 'SETTINGS_JSON'));
    } catch (err) {
        // Preserve the previous startup behavior for a malformed bulk override:
        // report it, then continue with the individually parsed environment values.
        console.error('Failed to parse environment variable for SETTINGS_JSON:', err);
    }
}

// Settings or env can also set smoke_test_seconds; normalise to 0..60.
// smoke_no_llm always implies a bounded run, however it was set.
if (settings.smoke_no_llm === true && !clampSmokeSeconds(settings.smoke_test_seconds)) settings.smoke_test_seconds = SMOKE_DEFAULT_SECONDS;
settings.smoke_test_seconds = clampSmokeSeconds(settings.smoke_test_seconds);
const smokeNames = [];
let lifeController = null;
if (settings.smoke_test_seconds) {
    console.log(`[smoke] bounded run: agents exit ${settings.smoke_test_seconds}s after login${settings.smoke_no_llm === true ? ' (no AI API: models stubbed)' : ''}`);
    // Life mode must exit through its controller (summary written) once the agents are gone.
    if (settings.life_enabled === true) settings.life_exit_on_end = true;
    armSmokeWatchdog(settings, {
        onDeadline: () => lifeController?.stop('smoke deadline'), allStopped: () => smokeNames.length > 0 && smokeNames.every(name => !Mindcraft.getAgentProcess(name)?.running) });
}

if (settings.life_enabled === true) {
    // In life mode the controller spawns the life population; --profiles names that population.
    if (args.profiles) settings.life_profiles = args.profiles;
    if (settings.task) {
        console.warn('Life mode ignores the task settings.');
        delete settings.task;
    }
    settings.load_memory = false;
}
const startupProfiles = settings.life_enabled === true ? settings.life_profiles : settings.profiles;

const loadedProfiles = [];
for (const profile of Array.isArray(startupProfiles) ? startupProfiles : []) {
    try {
        loadedProfiles.push(JSON.parse(readFileSync(profile, 'utf8')));
    } catch {
        // createAgent below reports a profile that cannot be read.
    }
}
const andyWarning = andyKeyWarning(loadedProfiles);
if (andyWarning) console.warn(andyWarning);

await Mindcraft.init(false, settings.mindserver_port, settings.auto_open_ui);

if (settings.life_enabled === true) {
    const { startLifeController } = await import('./src/life/controller.js');
    lifeController = await startLifeController(settings);
}
else for (let profile of settings.profiles) {
    const profile_json = JSON.parse(readFileSync(profile, 'utf8'));
    settings.profile = profile_json;
    smokeNames.push(profile_json.name);
    const result = await Mindcraft.createAgent(settings);
    if (!result.success) {
        console.error(`Failed to create agent ${profile_json.name}: ${result.error}`);
    }
}
