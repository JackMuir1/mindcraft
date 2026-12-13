---
name: life-chronicle
description: Turns a Life Test run folder (bots/_life/<run_id>) into chronicle.html, a page styled like a history textbook. It covers the run's settings, its statistics, a retelling of what the agents said and did, notable moments and an analysis of how to make life last longer. Use when asked to summarize, chronicle, report on or write up a life run.
argument-hint: "[run_id or run folder; default: latest run]"
model: haiku
context: fork
allowed-tools: Read, Write, Edit, Bash(node:*)
---

# Life Test chronicle

You write the **words** of a history of one Life Test run. Scripts do everything else:
- `extract.mjs` computes every number, table and chart and numbers every message.
- `template.html` holds all of the page's design and markup.
- `build.mjs` checks your work and puts it into the template.

**You never write HTML.** You write one JSON file of plain-text prose.

Run every command from the project root (the folder that has `main.js`). The run to chronicle is: `$ARGUMENTS`.
If that is empty, use the latest run.

## Steps

1. **Extract the records:**
   ```
   node .claude/skills/life-chronicle/scripts/extract.mjs $ARGUMENTS
   ```
   It prints the run folder and writes `<run>/chronicle/facts.json` and `<run>/chronicle/digest.md`.

2. **Read `<run>/chronicle/digest.md`, all of it.** It is your only source. Don't open `events.jsonl`, `output.log` or
   `facts.json`; they are large and the digest already has what you need. The digest gives:
   - the settings and the statistics;
   - the cast, with each agent's final memory in its own words;
   - automated observations `A1…`;
   - a time-ordered log of events, messages `M1…`, thoughts and failures.

3. **Write `<run>/chronicle/narrative.json`** with the shape below. It must be valid JSON, written with the Write tool.

4. **Build the page:**
   ```
   node .claude/skills/life-chronicle/scripts/build.mjs $ARGUMENTS
   ```
   If it lists problems, fix exactly those in `narrative.json` (use Edit) and run it again. Repeat until it prints
   `Wrote …/chronicle.html`.

5. **Reply** with the path of `chronicle.html` and three to five lines on the run's story and its most important lesson.

## narrative.json

All values are plain text: no HTML, no Markdown. Times are life-seconds, as in the digest (`t=`). A quotation is
always a message id (`"M12"`), never typed-out text. The page prints the message verbatim from the records, so you
can't misquote anyone.

```json
{
  "title": "The Rise and Fall of the First Six",
  "subtitle": "A history of run 20261213-053440, in which four founders sought heirs under a crowded sky",
  "epigraph": { "message": "M1" },
  "preface": ["One or two paragraphs: what this world was, who lived in it, and what this history covers."],
  "chapters": [
    {
      "title": "The Courtship of Names",
      "from_s": 0,
      "to_s": 50,
      "margin": "Optional one-sentence side note, such as a striking number from this period.",
      "paragraphs": ["At least two paragraphs per chapter.", "…"],
      "sources": ["M1", "M6"]
    }
  ],
  "notable_moments": [
    { "t": 50.9, "kind": "birth", "title": "Mira is conceived", "text": "Two or three sentences on why it mattered.", "source": "M12" }
  ],
  "figures": [
    { "name": "Adam", "epithet": "the Much-Sought", "portrait": "Three to five sentences on this agent's character and deeds, from the records." }
  ],
  "analysis": {
    "overview": "One paragraph: why the population ended when it did, and what most limited its longevity.",
    "findings": [
      {
        "title": "Conversations blocked one another",
        "impact": "high",
        "evidence": "What the records show, with numbers and times from the digest.",
        "recommendation": "A concrete change to settings, prompts, tools or the harness that would make lives longer.",
        "observations": ["A9"]
      }
    ]
  },
  "epilogue": ["One closing paragraph."]
}
```

Rules that `build.mjs` enforces:
- **Required:** `title`, `preface`, at least 2 `chapters` (each with at least 2 paragraphs), at least 3 `notable_moments`,
  and `analysis` with an `overview` and at least 2 `findings`.
- **Optional:** `subtitle`, `epigraph`, `margin`, `sources`, `figures`, `epilogue`.
- **Moment kinds:** `kind` is one of `birth`, `death`, `alliance`, `rivalry`, `rejection`, `failure`, `first` or `turning_point`.
- **Impact:** `impact` is `high`, `medium` or `low`.
- **Ids must exist:** every `M…` and `A…` must be in the digest, and every `figures[].name` must be an agent of the run.
- **Text:** each string is under 2,500 characters.

## How to write it

**Voice:** a history textbook. Use the past tense and the third person, and keep the tone measured. Name the agents,
and treat their conversations as the historical record of real figures. Describe motives the way a historian does:
"the records suggest", "Eve appears to have", never as certain fact.

**Chapters:** write 3 to 6, in time order, and cover the whole run. Each has a clear theme ("The Courtship of Names",
"The Crowded Years", "The Last Day"). Use `from_s`/`to_s` from the log. Give each chapter 1 to 3 `sources`: the
messages that best show what happened, such as proposals, agreements, refusals and pleas.

**Retell the interactions:**
- who approached whom, and in what words;
- who was turned away by an automatic "I'm talking to someone else" refusal;
- who agreed on which child name;
- who was born to whom;
- how each life ended.

Weave the numbers in where they matter ("by 107 s the population had reached its cap of six"). The statistics
already have their own chapter, so don't list them.

**Notable moments:** pick 5 to 10:
- firsts: the first message, the first proposal, the first birth;
- turning points: the cap being reached, a rejection that changed partners, a failed handshake;
- every death;
- anything strange, such as an agent trying to talk to a human, or a mass ending.

**Figures:** one entry for each agent who did something worth recording, which is usually all of them. A good epithet
sums up the agent ("the Persistent", "the Unanswered").

**Analysis:** this is the most useful section for the researcher, so be concrete. Write 4 to 7 findings, ordered by
impact. Start from the automated observations, and cite them in `observations`. For each finding, say what limited
longevity or reproduction and what to change: settings (`life_population_cap`, `life_handshake_timeout`, …), the
agents' prompts or goal, tools, or harness bugs.

Keep a harness or logging defect (for example meal detection, or a mass exit with code 1) apart from an agent
behaviour, and say which is which. Never present a measurement artefact as something an agent did.

**Truth:** every fact must come from the digest. If the records don't say something, don't invent it. You may note
the gap ("the records are silent on…").

**Empty runs:** if the run has few or no messages, write a shorter history: 2 chapters and 3 moments. Say plainly that
the records hold little correspondence.
