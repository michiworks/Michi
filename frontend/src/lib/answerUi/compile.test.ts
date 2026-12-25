// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ANSWER_UI_LIMITS } from 'michi-shared';
import { compileAnswerUi } from './compile';

interface Node {
  type: string;
  props: Record<string, unknown> | null;
  children: unknown[];
}

const h = (type: string, props: Node['props'], ...children: unknown[]): Node => ({ type, props, children });
const useState = (value: unknown) => [value, () => {}];

function run(source: string, final = true): unknown[] {
  const result = compileAnswerUi(source, { final });
  expect(result.error, source).toBeUndefined();
  return new Function('h', 'useState', 'Fragment', result.code)(h, useState, 'Fragment');
}

function stable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'function' ? item.toString() : item));
}

// Each segment ends a script or a top-level element. These boundaries are an
// independent oracle for which nodes must already be committed at a prefix.
const programs = [
  [
    { source: '<script>const items = [{id: 1, name: "One"}, {id: 2, name: "Two"}];</script>', nodes: 0 },
    { source: '<Stack>{items.map(i => <Row key={i.id}>{[i.name].map(name => <Text>{name}</Text>)}</Row>)}</Stack>', nodes: 1 },
    { source: '<Divider />', nodes: 2 },
  ],
  [
    { source: '<Text>{`brace } and <Text> ${`${1 + 2} nested`} ${(<Badge>JSX</Badge>).type}`}</Text>', nodes: 1 },
    { source: '<Text>{(() => { // } <Row>\n /* } </Text> */ return "safe"; })()}</Text>', nodes: 2 },
    { source: '<Text>Fish &amp; chips &#x1F36A; &nbsp; &#39; &#62;</Text>', nodes: 3 },
  ],
  [
    { source: '<Text>Before</Text>', nodes: 1 },
    { source: '<script>const [n, setN] = useState(10); // trailing comment</script>', nodes: 1 },
    { source: '<Slider value={n} onChange={setN} />', nodes: 2 },
    { source: '<script>const doubled = n * 2;</script>', nodes: 2 },
    { source: '<Text>{doubled} raised</Text>', nodes: 3 },
  ],
  [
    { source: '<script>const a = 12; const b = 3;</script>', nodes: 0 },
    { source: '<><Text>{a / b / 2}</Text><Text>{/[}/<]/.test("}") ? <Badge enabled /> : null}</Text></>', nodes: 1 },
    { source: '<Card title="A &quot;quote&quot;"><Text>{a < b ? "less" : "more"}</Text>{/* nothing */}</Card>', nodes: 2 },
  ],
];

describe('compileAnswerUi', () => {
  it('runs the article example in one scope and preserves its handler', () => {
    let count = 10;
    const source = '<script>const [n, setN] = useState(10)</script>'
      + '<Text>{n * 2} raised</Text>'
      + '<Button onClick={() => setN(n + 1)}>Sell a cookie</Button>';
    const result = compileAnswerUi(source, { final: true });
    expect(result.pending).toBe(false);
    expect(result.error).toBeUndefined();
    const tree = new Function('h', 'useState', 'Fragment', result.code)(
      h, (initial: number) => [initial, (next: number) => { count = next; }], 'Fragment',
    ) as Node[];
    expect(tree[0]).toEqual(h('Text', null, 20, ' raised'));
    expect(tree[1]).toEqual(h('Button', { onClick: expect.any(Function) }, 'Sell a cookie'));
    (tree[1].props!.onClick as () => void)();
    expect(count).toBe(11);
  });

  it.each(programs.map((segments, index) => ({ segments, index })))(
    'emits valid functions and preserves completed nodes at every prefix of program $index',
    ({ segments }) => {
      const source = segments.map(segment => segment.source).join('\n');
      const fullTree = stable(run(source)) as unknown[];
      let completed = 0;
      let committedTree: unknown[] = [];
      const boundaries = new Map<number, number>();
      let end = 0;
      for (const segment of segments) {
        end += segment.source.length;
        boundaries.set(end, segment.nodes);
        end++; // The newline between segments.
      }
      for (let length = 0; length <= source.length; length++) {
        const prefix = source.slice(0, length);
        const result = compileAnswerUi(prefix, { final: false });
        expect(result.error, `prefix ${length}: ${prefix}`).toBeUndefined();
        // Construction checks syntax; invocation also catches lost declarations
        // and accidental evaluation of an unfinished expression.
        const tree = new Function('h', 'useState', 'Fragment', result.code)(h, useState, 'Fragment');
        completed = boundaries.get(length) ?? completed;
        expect(tree.length, `prefix ${length}`).toBeGreaterThanOrEqual(committedTree.length);
        expect(stable(tree.slice(0, committedTree.length)), `prefix ${length}`).toEqual(committedTree);
        expect(stable(tree.slice(0, completed)), `prefix ${length}`).toEqual(fullTree.slice(0, completed));
        if (boundaries.has(length)) {
          expect(tree.length, `completed boundary ${length}`).toBe(completed);
          committedTree = stable(tree) as unknown[];
        }
      }
      expect(compileAnswerUi(source, { final: true }).pending).toBe(false);
    },
  );

  it('compiles nested JSX in expressions, templates, and return statements', () => {
    expect(run(programs[0].map(segment => segment.source).join(''))).toEqual([
      h('Stack', null, [
        h('Row', { key: 1 }, [h('Text', null, 'One')]),
        h('Row', { key: 2 }, [h('Text', null, 'Two')]),
      ]),
      h('Divider', null),
    ]);
    expect(run(programs[1][0].source)).toEqual([h('Text', null, 'brace } and <Text> 3 nested Badge')]);
    expect(run('<Text>{(() => { return <Badge>{({nested: <Text>yes</Text>}).nested}</Badge>; })()}</Text>'))
      .toEqual([h('Text', null, h('Badge', null, h('Text', null, 'yes')))]);
  });

  it('auto-closes complete starts and drops unfinished starts, attributes, and expressions', () => {
    for (const tail of ['<Sli', '<Slider value={n', '<Text title="unfinished', '{items.map(i => <Row>', '{`unfinished ${1']) {
      const source = `<Stack><Text>Ready</Text>${tail}`;
      for (const final of [false, true]) {
        expect(run(source, final)).toEqual([h('Stack', null, h('Text', null, 'Ready'))]);
        expect(compileAnswerUi(source, { final }).pending).toBe(true);
      }
    }
    expect(run('<Stack><Card><Text>partial')).toEqual([
      h('Stack', null, h('Card', null, h('Text', null, 'partial'))),
    ]);
  });

  it('keeps complete scripts in source order and drops an unfinished script without executing code in the compiler', () => {
    const source = '<Text>First</Text><script>throw new Error("only in worker");</script>';
    expect(compileAnswerUi(source, { final: true }).error).toBeUndefined();
    expect(run('<Text>First</Text><script>const unfinished =')).toEqual([h('Text', null, 'First')]);
    expect(run('<script>let n = 1</script><Text>{n}</Text><script>n += 1</script><Text>{n}</Text>'))
      .toEqual([h('Text', null, 1), h('Text', null, 2)]);
  });

  it('recovers mismatched and stray closers without losing following siblings', () => {
    expect(run('</Ghost><Stack><Card><Text>Yes</Stack><Text>After</Text></Row>')).toEqual([
      h('Stack', null, h('Card', null, h('Text', null, 'Yes'))),
      h('Text', null, 'After'),
    ]);
    expect(compileAnswerUi('<Card></Ghost></Card>', { final: true }).pending).toBe(false);
  });

  it('keeps lowercase markup as text, accepts unknown components, and handles fragments and bare props', () => {
    expect(run('<div value={notJavaScript}>plain</div><><Unknown enabled disabled={false} />{/* comment */}</>')).toEqual([
      '<div value={notJavaScript}>plain</div>',
      h('Fragment', null, h('Unknown', { enabled: true, disabled: false })),
    ]);
    expect(run('<Text>{/* comment */}{// another\n}ok</Text>')).toEqual([h('Text', null, 'ok')]);
  });

  it('cleans JSX text and decodes entities in text and quoted attributes', () => {
    expect(run('<Text title=\'&lt;x&gt; &amp; &quot; &#39; &#x1f36a; &nbsp; \\\'>\n  Hello\n  world\n</Text>'))
      .toEqual([h('Text', { title: '<x> & " \' 🍪 \u00a0 \\' }, 'Hello world')]);
    expect(run('<Stack>\n <Text>A</Text>\n <Text>B</Text>\n</Stack>'))
      .toEqual([h('Stack', null, h('Text', null, 'A'), h('Text', null, 'B'))]);
    expect(run('<Text>left <Text>middle</Text> right</Text>'))
      .toEqual([h('Text', null, 'left ', h('Text', null, 'middle'), ' right')]);
    expect(run('<Row><Text>A</Text> <Text>B</Text></Row>'))
      .toEqual([h('Row', null, h('Text', null, 'A'), ' ', h('Text', null, 'B'))]);
    expect(run('<Text>&#65;&#x42;&#1114112;&unknown;</Text>'))
      .toEqual([h('Text', null, 'AB\ufffd&unknown;')]);
  });

  it('retains unfinished text except a partial entity or lone angle bracket', () => {
    for (const tail of ['&am', '&#x1F', '&', '<']) {
      expect(run(`<Text>hello ${tail}`)).toEqual([h('Text', null, 'hello ')]);
      expect(compileAnswerUi(`hello ${tail}`, { final: false }).pending).toBe(true);
      expect(run(`hello ${tail}`)).toEqual(['hello ']);
    }
    expect(run('hello')).toEqual(['hello']);
    expect(compileAnswerUi('hello', { final: false }).pending).toBe(false);
  });

  it('distinguishes division and comparisons from regex and JSX', () => {
    expect(run('<Text>{12 / 3 / 2}{(12) / 3}{[12][0] / 3}{3.5 / 2}{1 < 2}{2 < Number("3")}'
      + '{/[/}]/.test("/")}{(() => { return /}/.test("}"); })()}</Text>'))
      .toEqual([h('Text', null, 2, 4, 4, 1.75, true, true, true, true)]);
    expect(run('<Text>{1 // a CR ends this comment\r + 2}</Text>')).toEqual([h('Text', null, 3)]);
  });

  it('reports malformed finished source while still returning a syntactically valid body', () => {
    for (const source of ['<Text>{1 +}</Text>', '<script>const = ;</script>', '<Text value=unquoted />', '<Text>{(1]}</Text>']) {
      for (const final of [false, true]) {
        const result = compileAnswerUi(source, { final });
        expect(result.error).toBeTruthy();
        expect(() => new Function('h', 'useState', 'Fragment', result.code)).not.toThrow();
      }
    }
  });

  it('limits the source before parsing and marks truncation as pending', () => {
    const start = '<Text>Ready</Text>';
    const source = start + ' '.repeat(ANSWER_UI_LIMITS.sourceChars - start.length) + '<Text>Ignored</Text>';
    expect(run(source)).toEqual([h('Text', null, 'Ready')]);
    expect(compileAnswerUi(source, { final: true }).pending).toBe(true);
    expect(compileAnswerUi(source.slice(0, ANSWER_UI_LIMITS.sourceChars), { final: true }).pending).toBe(false);
  });
});
