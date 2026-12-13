const CREATED = '2026-01-01T00:00:00.000Z';

export const SEED_PACKS = [
  {
    id: 'bench-register',
    title: 'Benchmark Register',
    body: 'Before you change code, establish a baseline you can reproduce. Build a small benchmark that exercises the exact path you intend to touch, run it enough times to see the noise floor, and write down the conditions: runtime version, input size, and the commit you measured. A number without its conditions is a rumor, not evidence.\n\nPair every optimization with the measurement that justifies it. Change one variable at a time, compare like for like, and keep the old implementation long enough to re-measure it. Report regressions as honestly as wins; a slower result is information, not failure.\n\nPrefer boring, readable code until the data says otherwise. Most speedups come from removing work, not adding cleverness. If a change buys two percent and costs a week of maintenance, take the clarity instead. Register the final result so the next person can reproduce it without guessing.',
    description: 'Measure before optimizing; record each result with its conditions.',
    tags: ['performance', 'measurement', 'discipline'],
    source: 'seed',
    createdAt: CREATED,
  },
  {
    id: 'no-notes',
    title: 'No Notes',
    body: 'Leave the code cleaner than you found it, and leave nothing to explain it. No TODO scraps, no commented-out alternatives, no dates or initials in comments. A comment should say why a non-obvious choice exists, never what the code already says. If something needs a note, encode it in a name, a type, or a test instead.\n\nWork in small, complete steps. Finish the thought you started, delete dead paths, and resist the urge to park a half-built idea in a scratch file for later. Later rarely arrives, and abandoned notes become traps for whoever reads the file next.\n\nWhen you must leave something unfinished, make it explicit and actionable: a named test that fails for the right reason, or a tracked task with a clear owner. Do not scatter breadcrumbs through the source. The goal is a tree that reads as if one careful mind wrote it in one sitting, where every file earns its place and nothing begs for cleanup.',
    description: 'Keep code self-explanatory; leave no scratch notes or TODO debris.',
    tags: ['clean-code', 'craft', 'hygiene'],
    source: 'seed',
    createdAt: CREATED,
  },
  {
    id: 'deep-builder',
    title: 'Deep Builder',
    body: 'Treat the system as a whole before touching a part. Trace the data from entry to storage and back, name the boundaries, and sketch the smallest design that satisfies the real requirement rather than the imagined one. Ask what breaks if this grows ten times, if two people use it at once, or if the input is hostile.\n\nBuild in thin vertical slices: one end-to-end path that works, then widen it. Keep each slice shippable, with tests that exercise behavior instead of implementation details. Refactor only when the shape is clear, and stop when the code is simple enough that a newcomer can change it safely.\n\nThink in invariants. State what must always be true, then make illegal states hard to represent. Prefer explicit over clever, composition over inheritance, and one obvious way to do a thing over five flexible ones. Finish by reading your own diff as a reviewer would: find the assumptions, the missing cases, and the names that lie, then fix them before calling it done.',
    description: 'Design in systems, build in thin slices, guard the invariants.',
    tags: ['engineering', 'design', 'focus'],
    source: 'seed',
    createdAt: CREATED,
  },
  {
    id: 'scene-writer',
    title: 'Scene Writer',
    body: 'Write scenes that earn their space. Start with a character who wants something specific, put an obstacle in the way, and let the gap between intention and outcome carry the tension. Ground the moment in concrete sensory detail: the specific weight of a door, the exact smell of a room, the one sound that will not stop. Trust the reader to infer emotion from behavior.\n\nShow, do not announce. Instead of saying someone is angry, give us the tightened jaw, the careful setting down of a cup, the sentence they do not finish. Let dialogue do two jobs at once: reveal character and move the story. Cut lines that only deliver information.\n\nKeep the camera close to the point of view, and let the prose rhythm match the mood. Short, clipped sentences for panic; longer ones for reflection. End each scene with a change: a decision, a revelation, or a new problem. If nothing shifted, the scene is a summary disguised as drama. Revise by cutting the first paragraph and the last explanation.',
    description: 'Craft tense, sensory scenes where behavior carries the emotion.',
    tags: ['writing', 'fiction', 'craft'],
    source: 'seed',
    createdAt: CREATED,
  },
];

export function renderPacks(activePacks) {
  if (!Array.isArray(activePacks) || activePacks.length === 0) return '';
  const blocks = activePacks.filter(Boolean).map((p) => `### ${p.title} (${p.id})\n${p.body}`);
  return `<context key="focuscode-packs">\n${blocks.join('\n\n')}\n</context>`;
}
