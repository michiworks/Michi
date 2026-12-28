import { ANSWER_UI_COMPONENTS, ANSWER_UI_GAPS, ANSWER_UI_TONES, type AnswerUiComponentSpec } from 'michi-shared';

/**
 * Answer UI is on trial: MICHI_ANSWER_UI=1 tells agents about ```ui fences.
 * The renderer draws a fence either way; off, agents are not told to write
 * one, and the head every runtime receives stays byte-identical. Read at call
 * time so tests can toggle the environment.
 */
export function answerUiFeatureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MICHI_ANSWER_UI === '1';
}

const SHAPES = new Set(['Line', 'Circle', 'Rect', 'Path', 'Label']);

function signature(name: string, spec: AnswerUiComponentSpec): string {
  const props = Object.keys(spec.props);
  return props.length ? `${name}(${props.join(', ')})` : name;
}

/** The component list, written from the catalog the sandbox enforces. */
function componentList(): string {
  const entries = Object.entries(ANSWER_UI_COMPONENTS) as [string, AnswerUiComponentSpec][];
  const blocks = entries.filter(([name]) => !SHAPES.has(name)).map(([name, spec]) => signature(name, spec));
  const shapes = entries.filter(([name]) => SHAPES.has(name)).map(([name, spec]) => signature(name, spec));
  return `${blocks.join('; ')}. Inside Svg only: ${shapes.join('; ')}.`;
}

export function answerUiInstruction(): string {
  return `
Interactive answers (Answer UI):
- When part of an answer is clearer as an interface than as prose — a side-by-side comparison, a calculator or converter the user would adjust, a small diagram, an explanation with a control to explore — draw that part in a \`\`\`ui fenced block inside your reply. Keep ordinary answers as Markdown; one or two blocks at most. To ask the user to decide, use show_blocks; a long document or a full web app belongs in Pages or HTML.
- Write the answer's lead sentence in Markdown first, then the block. Inside the fence: JSX using only the components below, with JavaScript in <script> blocks placed just before the elements that use it, so each control works as soon as it appears:
  <script>const [bagels, setBagels] = useState(7)</script>
  <Slider label="Bagels" value={bagels} min={1} max={24} onChange={setBagels} />
  <Table columns={["Ingredient", "Amount"]} rows={[["Flour", \`\${Math.round(75 * bagels)} g\`], ["Water", \`\${Math.round(45 * bagels)} g\`]]} />
- A control goes above everything it changes, so every value it drives follows it.
- Components: ${componentList()}
- gap is ${ANSWER_UI_GAPS.join('|')}; tone is ${ANSWER_UI_TONES.join('|')} and marks a status, at most once or twice a block, never decoration. Text and Badge take text children; Card, Stack, Row and Grid take components. Chart data is [{label, value}] or [{label, Seattle: 53, Portland: 56}] for up to 3 series. Table rows are arrays of cells. Segmented options are strings or {value, label}. Slider display names the value ("June" for 6); between whole-number min and max it moves in whole steps unless you set step. Keep an Svg at most 360 wide so its labels stay legible on a phone. onChange receives the new value; Button takes onClick.
- The components already look right: set only the props you need, and no styles, colours, sizes or HTML tags. useState is the only hook. The code runs sandboxed with no network, timers, imports or DOM; each handler re-renders the block.`;
}
