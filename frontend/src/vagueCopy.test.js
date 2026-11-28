import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// A .js test, as the other tests in src/ that read files are: src/ is typechecked without Node's types.

/**
 * UX-CT-02: a button names the action it triggers, and a failure says
 * Couldn’t; UX-CT-05: an aria-label starts with a capital. RULES check the
 * text the frontend can show: string literals, template text and JSX text in
 * src/. Comments, types and console output are not shown, and tests, src/test/
 * and the vendored blocks, which keep their upstream copy, are not read.
 *
 * PENDING lists, per rule, the files that still break it and exactly how many
 * strings each has. A file may not gain one, and an entry above the file's
 * count, or for a file that is gone, fails too, so each list only shrinks:
 * reword a string in a listed file and lower its entry. Text written for a
 * model rather than a person gets a structural exemption, as noMetaAgentCopy's
 * isKeyword exempts search keywords, never a PENDING entry.
 */
/** @type {Record<string, Record<string, number>>} */
const PENDING = {
  'name the action': {},
  'no Oops': {},
  'write Couldn’t': {
    'components/NewWorkspaceDialog.tsx': 1,
    'components/terminal/BackendTerminalPane.tsx': 2,
    'components/terminal/ComposerModelPicker.tsx': 1,
    'components/terminal/ComposerPermissionControl.tsx': 2,
    'components/terminal/CrewMemoryControl.tsx': 2,
    'components/terminal/DiffModal.tsx': 1,
    'components/terminal/FilePane.tsx': 1,
    'components/terminal/FilesPane.tsx': 2,
    'components/terminal/InterruptedTurnsNotice.tsx': 2,
    'components/terminal/Lightbox.tsx': 1,
    'components/terminal/MessageBlock.tsx': 2,
    'components/terminal/TPane.tsx': 3,
    'components/terminal/TerminalPane.tsx': 1,
    'components/terminal/TerminalShell.tsx': 1,
    'components/terminal/WarmFailedBanner.tsx': 1,
    'components/terminal/agentRuns/AgentRunControls.tsx': 4,
    'components/terminal/companion/CompanionGetStarted.tsx': 1,
    'components/terminal/companion/CompanionPanel.tsx': 1,
    'components/terminal/companion/CompanionSettings.tsx': 1,
    'components/terminal/delegation/DelegationPolicyReceipt.tsx': 2,
    'components/terminal/manage/FolderList.tsx': 2,
    'components/terminal/manage/ManageComposer.tsx': 7,
    'components/terminal/pages/WorkspaceManage.tsx': 1,
    'components/terminal/pages/Workspaces.tsx': 1,
    'components/terminal/pages/settings/BackgroundPane.tsx': 2,
    'components/terminal/pages/settings/BedrockConfigPanel.tsx': 3,
    'components/terminal/pages/settings/DelegationPane.tsx': 3,
    'components/terminal/pages/settings/ExperimentalPane.tsx': 1,
    'components/terminal/pages/settings/ModelPane.tsx': 1,
    'components/terminal/pages/settings/TrashPane.tsx': 2,
    'components/terminal/pages/settings/UpdatePane.tsx': 1,
    'components/terminal/pages/settings/connectionProblem.ts': 2,
    'components/terminal/pageview/PagePicker.tsx': 1,
    'components/terminal/scheduled/ScheduledBlockedExecutions.tsx': 1,
    'components/terminal/scheduled/ScheduledJobDetail.tsx': 1,
    'components/terminal/scheduled/ScheduledRunPage.tsx': 2,
    'components/terminal/source/SourcePopover.tsx': 1,
    'components/terminal/spaces/AssistantHistory.tsx': 3,
    'components/terminal/spaces/MaintenanceStatus.tsx': 1,
    'components/terminal/spaces/NativePageDocument.tsx': 3,
    'components/terminal/spaces/NativeThreadCards.tsx': 1,
    'components/terminal/spaces/PagePane.tsx': 1,
    'components/terminal/spaces/PagePreview.tsx': 1,
    'components/terminal/spaces/SpaceSettings.tsx': 1,
    'components/terminal/spaces/SpaceView.tsx': 5,
    'components/terminal/spaces/SpacesPage.tsx': 1,
    'components/terminal/spaces/components/BuiltinComponents.tsx': 1,
    'components/terminal/spaces/components/ComponentLibrary.tsx': 4,
    'components/terminal/spaces/components/CustomBlock.tsx': 1,
    'components/terminal/spaces/components/SandboxFrame.tsx': 2,
    'components/terminal/spaces/home/SpacesHome.tsx': 1,
    'components/terminal/spaces/home/WorkspaceHome.tsx': 1,
    'components/terminal/spaces/layoutRules/LayoutPreferencesEditor.tsx': 1,
    'components/terminal/spaces/layoutRules/useLayoutRules.ts': 1,
    'components/terminal/spaces/usePageActions.tsx': 1,
    'components/terminal/spaces/usePageBlockDrag.ts': 2,
    'components/terminal/useComposerAttachments.ts': 1,
    'hooks/useAgentModeCatalog.ts': 1,
    'hooks/usePaneModeCatalog.ts': 1,
    'lib/clipboard.ts': 1,
    'services/api/artifacts.ts': 3,
    'services/api/assistant.ts': 1,
    'services/api/backendConnections.ts': 1,
    'services/api/persistence.ts': 1,
    'services/api/prefs.ts': 1,
    'services/api/remoteOperation.ts': 1,
    'services/api/remoteRecovery.ts': 2,
    'services/api/remoteUpdate.ts': 2,
    'services/api/remoteWorkspaces.ts': 1,
    'services/api/stream.ts': 2,
    'services/openWorkspaceFile.ts': 1,
    'services/permissionPreferences.ts': 1,
    'services/remoteDiagnosticAgent.ts': 1,
    'state/chatHydration.ts': 2,
    'state/chatStore.tsx': 10,
    'state/extractNodeTree.ts': 1,
    'state/metaAgent/metaAgentUpdate.ts': 2,
    'state/metaAgent/spacesFirstRun.ts': 1,
    'state/metaAgent/useMetaAgentOverview.ts': 1,
    'state/pages/resourceCache.ts': 1,
    'state/pages/usePage.ts': 3,
    'state/pages/usePageMaintenance.ts': 1,
  },
  'capitalize aria-label': {},
};

const SRC = dirname(fileURLToPath(import.meta.url));

/**
 * Each rule sees a string's text with &nbsp; read as a space. `start`: the
 * text begins what is shown (not template text after an expression); `whole`:
 * the text is all of it (a literal or JSX text), so "My pick: ${x}" passes.
 */
const RULES = {
  'name the action': (text, { start, whole }) => (start && /^(?:Submit|Proceed)\b/.test(text))
    || /^(?:OK[.!]?|Continue\?)$/.test(text) || /\bclick here\b/i.test(text) || (whole && /^My(?:\s+\S+){1,2}$/.test(text)),
  'no Oops': (text) => /\boops\b|\bsomething went wrong\b/i.test(text),
  'write Couldn’t': (text) => /\bcould not\b|\bfailed to\b/i.test(text),
};
const ARIA_LABEL = 'capitalize aria-label';
const ARIA_LABEL_NAMES = new Set(['aria-label', 'ariaLabel']);

/** Every .ts/.tsx source under src/: tests, src/test/ and vendor-blocks left out. */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return (entry.name === 'test' && dir === SRC) || entry.name === 'vendor-blocks' || entry.name === 'node_modules' ? [] : sourceFiles(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

const shownText = (text) => text.replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/\s+/g, ' ').trim();

const isConsoleCall = (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
  && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console';

/** The literals an aria-label value can start with: either branch of ?:, ?? and ||, the left of +, not one inside a template's `${}`. */
function labelStarts(node) {
  if (!node) return [];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node];
  if (ts.isTemplateExpression(node)) return [node.head];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return labelStarts(node.expression);
  if (ts.isConditionalExpression(node)) return [...labelStarts(node.whenTrue), ...labelStarts(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken) return labelStarts(node.left);
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...labelStarts(node.left), ...labelStarts(node.right)];
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return labelStarts(node.right);
  }
  return [];
}

const nameText = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null);

/** The value given as an aria-label: a JSX attribute, an object property, or setAttribute('aria-label', …). */
function ariaLabelValue(node) {
  if (ts.isJsxAttribute(node) && ARIA_LABEL_NAMES.has(node.name.getText())) {
    return node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
  }
  if (ts.isPropertyAssignment(node) && ARIA_LABEL_NAMES.has(nameText(node.name))) return node.initializer;
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setAttribute'
    && node.arguments.length === 2 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'aria-label') {
    return node.arguments[1];
  }
  return undefined;
}

/** What a source shows that breaks a rule, by rule, as `line: text`. */
function copyFindings(text, fileName) {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = {};
  const add = (rule, node, shown) => {
    const at = node.getStart(file) + Math.max(0, node.getText(file).search(/\S/));
    (found[rule] ??= []).push(`${file.getLineAndCharacterOfPosition(at).line + 1}: ${shown}`);
  };
  const visit = (node) => {
    if (ts.isTypeNode(node) || isConsoleCall(node)) return;
    const whole = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node);
    const start = whole || ts.isTemplateHead(node);
    if (start || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const shown = shownText(node.text);
      for (const [rule, breaks] of Object.entries(RULES)) if (shown && breaks(shown, { start, whole })) add(rule, node, shown);
    }
    for (const literal of labelStarts(ariaLabelValue(node))) {
      if (/^[a-z]/.test(literal.text)) add(ARIA_LABEL, literal, shownText(literal.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The file's text, or null when it went away while the tree was read (another change in progress). */
function readSource(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Where the files' strings and PENDING disagree, by rule: `found` lists what
 * a file shows, `allowed` what PENDING lets it. A file above its entry gained
 * a string; one below it (or an entry for a file that is gone) is an entry to
 * lower or drop, so nobody can add strings back up to a stale allowance.
 */
function ratchetProblems(foundByRule, pending) {
  const problems = {};
  for (const rule of new Set([...Object.keys(foundByRule), ...Object.keys(pending)])) {
    const byFile = foundByRule[rule] ?? {};
    const allowance = pending[rule] ?? {};
    for (const name of new Set([...Object.keys(byFile), ...Object.keys(allowance)])) {
      const found = byFile[name] ?? [];
      const allowed = allowance[name] ?? 0;
      if (found.length !== allowed) (problems[rule] ??= {})[name] = { allowed, found };
    }
  }
  return problems;
}

describe('the frontend’s button names and failure words', () => {
  it('break no rule outside the files PENDING lists, which list exactly what they still show', () => {
    const foundByRule = {};
    for (const path of sourceFiles(SRC)) {
      const name = relative(SRC, path).split(sep).join('/');
      const text = readSource(path);
      if (text === null) continue;
      for (const [rule, found] of Object.entries(copyFindings(text, path))) (foundByRule[rule] ??= {})[name] = found;
    }
    expect(ratchetProblems(foundByRule, PENDING)).toEqual({});
  }, 30_000); // It parses every source file: seconds on a busy machine.

  it('fails a file above its allowance, below it, or gone, rule by rule, so each list only shrinks', () => {
    const found = {
      'name the action': { 'a.tsx': ['3: Click here'], 'new.tsx': ['9: Submit'] },
      'no Oops': { 'b.ts': ['1: Oops', '2: Something went wrong'] },
    };
    const pending = { 'name the action': { 'a.tsx': 1 }, 'no Oops': { 'b.ts': 1, 'stale.ts': 2 }, 'write Couldn’t': { 'lower.ts': 1 } };
    expect(ratchetProblems(found, pending)).toEqual({
      'name the action': { 'new.tsx': { allowed: 0, found: ['9: Submit'] } },
      'no Oops': { 'b.ts': { allowed: 1, found: ['1: Oops', '2: Something went wrong'] }, 'stale.ts': { allowed: 2, found: [] } },
      'write Couldn’t': { 'lower.ts': { allowed: 1, found: [] } },
    });
  });

  it('finds vague names, Oops, Could not and lowercase aria-labels in shown text, not in ids, types, comments or console output', () => {
    const probe = [
      'export const A = () => <Button>Click here</Button>;',
      'export const B = () => <button>Oops, try again</button>;',
      "const item = { id: 'x', label: 'Submit', run };",
      'const count = `Submit (${n})`;',
      'export const C = () => <button title="OK">Click&nbsp;here</button>;',
      "const ask = ['Continue?', 'My workspaces'];",
      "toast.error('Failed to save'); throw new Error('Could not load');",
      'export const D = () => <i aria-label="delete row" />;',
      "export const E = () => <i aria-label={open ? 'close' : 'Open'} />;",
      "el.setAttribute('aria-label', 'close ' + name); const props = { ariaLabel: `preview ${name}` };",
      "const I = <i aria-label={label ?? 'close'} />, J = <i aria-label={(x || 'open') as string} />, K = <i aria-label={on && 'hide'} />;",
      // Line 12 on: nothing here breaks a rule.
      "export const F = () => <button type=\"submit\" onClick={() => sendAnswer('submit')}>Send</button>;",
      "switch (state) { case 'ok': break; } type K = 'Submit' | `Failed to ${string}`;",
      "console.warn('[pages] could not open'); // Click here",
      "const done = { label: 'Done', onSelect }; const today = <span>Done today</span>; const yes = { yes: 'Yes' };",
      'export const G = () => <b aria-label=" active">{title}</b>;',
      'export const H = () => <b aria-label={`${name} options`} />;',
      "const words = ['Couldn’t save', 'Submitted', `My pick: ${x}`];",
    ].join('\n');
    expect(copyFindings(probe, 'probe.tsx')).toEqual({
      'name the action': ['1: Click here', '3: Submit', '4: Submit (', '5: OK', '5: Click here', '6: Continue?', '6: My workspaces'],
      'no Oops': ['2: Oops, try again'],
      'write Couldn’t': ['7: Failed to save', '7: Could not load'],
      'capitalize aria-label': ['8: delete row', '9: close', '10: close', '10: preview', '11: close', '11: open', '11: hide'],
    });
  });
});
