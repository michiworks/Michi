/**
 * Mermaid for every surface that draws a diagram (a page's Diagram block, a
 * chat answer's ```mermaid fence). Mermaid's configuration is global, so it is
 * set once here, and one id sequence keeps every diagram's scoped styles apart.
 *
 * Diagrams draw in Michi's own font and palette. Mermaid's themes take fixed
 * colours, so the neutral one only lays the base, and these rules (scoped by
 * Mermaid to each diagram) paint nodes, lines and words from Michi's tokens;
 * being variables, they follow a palette switch without a redraw. A diagram's
 * own classDef still wins: Mermaid marks those !important.
 * The node and label rules carry the flowchart, sequence, class, state and ER
 * families. A pie's and a Gantt chart's own words are their own classes, which
 * the neutral theme writes in a fixed near-black no dark palette can read, so
 * they are named too. A slice's percentage is left alone: it sits on the
 * slice's own light fill.
 * A state diagram's start dot and fork bar, its end ring (drawn as unclassed
 * paths) and its transition words take the ink: the neutral theme writes them
 * in fixed near-black, and the shape rule would paint the end ring the colour
 * of the page.
 * A label wraps by its own CSS: Mermaid wraps one only when its measured width
 * is exactly the wrap width, and a fraction off left a long label on one line,
 * cut at its box's edge. Its styles are in place before it measures.
 */
const FONT = 'var(--ui-font, system-ui, sans-serif)';
const THEME_CSS = [
  '.node rect,.node circle,.node ellipse,.node polygon,.node path,.actor,.labelBox{fill:var(--term-surface);stroke:var(--term-line-s);stroke-width:1px}',
  '.node circle.state-start,.node .fork-join,.node[id*="_end-"]>g>g>path{fill:var(--term-fg);stroke:var(--term-fg)}',
  '.node[id*="_end-"]>g>path{fill:var(--term-surface);stroke:var(--term-fg);stroke-width:1.5px}',
  '.cluster rect,.note,rect.note{fill:var(--term-alt);stroke:var(--term-line)}',
  '.flowchart-link,.edgePath .path,.relation,.messageLine0,.messageLine1,.actor-line,.transition{stroke:var(--term-mid)}',
  '.marker,marker path,.arrowheadPath,#arrowhead path,.arrowhead{fill:var(--term-mid);stroke:var(--term-mid)}',
  '.label,.nodeLabel,.edgeLabel,.label div .edgeLabel,.cluster-label,.messageText,.noteText,.labelText,.loopText,text.actor>tspan{color:var(--term-fg);fill:var(--term-fg)}',
  'foreignObject>div{white-space:normal!important}',
  '.edgeLabel,.edgeLabel p,.edgeLabel rect,.labelBkg{background-color:var(--term-surface);fill:var(--term-surface)}',
  '.pieTitleText,.legend text,text.legend{fill:var(--term-fg)}',
  '.titleText,.sectionTitle,.taskTextOutsideRight,.taskTextOutsideLeft,.grid .tick text{fill:var(--term-fg)}',
  `text,span,p,div{font-family:${FONT}}`,
].join('');

let ready = false;
let sequence = 0;

/**
 * The SVG for `code`. Mermaid loads on the first diagram and runs in strict
 * mode (its own sanitizer, no click handlers). The code is parsed before it is
 * drawn, and a diagram that cannot be drawn rejects and leaves nothing behind
 * in the document.
 */
export async function drawMermaid(code: string): Promise<string> {
  const { default: mermaid } = await import('mermaid');
  if (!ready) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'neutral',
      fontFamily: FONT,
      themeVariables: { fontFamily: FONT },
      themeCSS: THEME_CSS,
    });
    ready = true;
  }
  const id = `michi-mermaid-${sequence += 1}`;
  try {
    await mermaid.parse(code);
    const { svg } = await mermaid.render(id, code);
    return svg;
  } catch (error) {
    document.getElementById(`d${id}`)?.remove();
    throw error;
  }
}
