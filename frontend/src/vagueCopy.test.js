import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// A .js test, as the other tests in src/ that read files are: src/ is typechecked without Node's types.

/**
 * UX-CT-02: a button names the action it triggers, and a failure says
 * Couldn’t; UX-CT-05: an aria-label starts with a capital; UX-CT-06: the
 * voice is plain, with no sales words and no emoji standing in for an icon
 * (components/terminal/icons.tsx has the marks). RULES check the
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
    'components/terminal/ComposerPermissionControl.tsx': 2,
    'components/terminal/CrewMemoryControl.tsx': 2,
    'components/terminal/DiffModal.tsx': 1,
    'components/terminal/FilePane.tsx': 1,
    'components/terminal/FilesPane.tsx': 2,
    'components/terminal/InterruptedTurnsNotice.tsx': 2,
    'components/terminal/Lightbox.tsx': 1,
    'components/terminal/MessageBlock.tsx': 2,
    'components/terminal/TerminalShell.tsx': 1,
    'components/terminal/WarmFailedBanner.tsx': 1,
    'components/terminal/companion/CompanionGetStarted.tsx': 1,
    'components/terminal/companion/CompanionPanel.tsx': 1,
    'components/terminal/companion/CompanionSettings.tsx': 1,
    'components/terminal/delegation/DelegationPolicyReceipt.tsx': 2,
    'components/terminal/manage/FolderList.tsx': 2,
    'components/terminal/manage/ManageComposer.tsx': 5,
    'components/terminal/pages/WorkspaceManage.tsx': 1,
    'components/terminal/pages/settings/BackgroundPane.tsx': 1,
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
    'state/chatStore.tsx': 9,
    'state/extractNodeTree.ts': 1,
    'state/metaAgent/metaAgentUpdate.ts': 2,
    'state/metaAgent/spacesFirstRun.ts': 1,
    'state/metaAgent/useMetaAgentOverview.ts': 1,
    'state/pages/resourceCache.ts': 1,
    'state/pages/usePage.ts': 3,
    'state/pages/usePageMaintenance.ts': 1,
  },
  'capitalize aria-label': {},
  'call it a chat': {},
  'call it a workspace': {},
  'say Needs you': {},
  'no sales words': {},
  'no emoji for an icon': {},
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
  'call it a chat': (text, { node, fileName }) => /\bnodes?\b/i.test(text.replace(/\bNode\.js\b/g, ''))
    && !isTechnicalTerm(node, text, fileName),
  'call it a workspace': (text) => /\bBy project\b/i.test(text),
  'say Needs you': (text) => /\bwaiting on you\b/i.test(text),
  'no sales words': (text) => /\b(?:elevate|supercharg\w*|unleash\w*|streamlin\w*|empower\w*|seamless(?:ly)?|effortless(?:ly)?|cutting-edge|next-gen\w*|game-?chang\w*|revolutioni[sz]\w*|blazing(?:ly)?)\b/i.test(text),
  // Emoji drawn as emoji, and ⚠, which stands in for WarningIcon. Arrows and check boxes (↗ ↩ ☑) are type.
  'no emoji for an icon': (text) => /[\p{Emoji_Presentation}\u{FE0F}\u{26A0}]/u.test(text),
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

// These strings describe the wire format to the model, never UI copy.
const MODEL_COPY = {
  'state/contextBudget.ts': ['Referenced node is unavailable in this workspace.', '=== Referenced node:'],
  'state/chatStore.tsx': ['The user referenced the following chat nodes. Short conversations are'],
};
// Internal diagnostics and binding origins are not labels or user-facing errors.
const INTERNAL_COPY = {
  'state/chatStore.tsx': ['workspace not found for node', 'unknown parent node', 'createMergedChat requires at least 2 source nodes'],
  'state/nodeChanges.ts': ['[nodeChanges] a dispatch changed nodes its action did not name (touchedNodeIds):'],
  'state/nodeBindingResolution.ts': ['node'],
};
// Serialized links, API paths and generated markup retain their protocol spelling.
const CODE_COPY = {
  'components/terminal/MessageBlock.tsx': ['" data-mention-kind="node" data-node-id="'],
  'components/terminal/companion/CompanionPanel.tsx': ['.terminal-dashboard > [data-node-id]:not([aria-hidden])'],
  'components/terminal/workflows/WorkflowRunPane.tsx': ['workflow-node-'],
  'lib/nodeMentionTokens.ts': ['@node:', '@node:(remote:'],
  'state/assistant/assistantContext.ts': ['(michi://node/', 'michi://node/'],
  'config/backendIdentity.ts': ['node:', 'node:remote:'],
  'services/api/persistence.ts': ['/nodes/', '/nodes'],
  'services/api/sessions.ts': ['/nodes/'],
  'services/api/autoContinue.ts': ['/nodes/'],
  'services/serverAttention.ts': [':node:'],
  'services/attention/policy.ts': ['node:'],
  'state/chatStore.tsx': ['/nodes/'],
};

/** Protocol discriminants, selectors, paths and metric keys keep their stored names. */
function isTechnicalTerm(node, text, fileName) {
  const name = fileName.split(sep).join('/');
  if ([MODEL_COPY, INTERNAL_COPY, CODE_COPY].some((allowlist) => Object.entries(allowlist)
    .some(([path, texts]) => name.endsWith(path) && texts.includes(text)))) return true;
  if (ts.isTemplateHead(node) && /^[?&][a-z][\w.-]*=$/i.test(text)) return true;
  let parent = node.parent;
  if (ts.isTemplateSpan(parent)) parent = parent.parent;
  if (ts.isTemplateExpression(parent)) parent = parent.parent;
  if (ts.isAsExpression(parent)) parent = parent.parent;
  if (ts.isJsxExpression(parent)) parent = parent.parent;
  if (ts.isJsxAttribute(parent) && /^(?:id|className|data-.+)$/.test(parent.name.getText())) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (name.endsWith('lib/mermaidDiagram.ts') && /^\.node\b/.test(text)) return true;
  if (ts.isPropertyAssignment(parent) && (parent.name === node
    || ['id', 'key', 'token', 'nodeId', 'kind', 'type', 'entity', 'source'].includes(nameText(parent.name)))) return true;
  if (ts.isVariableDeclaration(parent) && parent.name.getText() === 'token' && text === 'node:') return true;
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
    && (['querySelector', 'querySelectorAll', 'closest', 'getAttribute'].includes(parent.expression.name.text)
      || (/^data-/.test(text) && ['hasAttribute', 'setAttribute'].includes(parent.expression.name.text)))) return true;
  if (ts.isBinaryExpression(parent) && [
    ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ].includes(parent.operatorToken.kind)) return true;
  // A property asked for ('node' in row), and a stored key looked up (held.has of node: and an id).
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword && parent.left === node) return true;
  if (ts.isTemplateHead(node) && text === 'node:' && ts.isCallExpression(parent)
    && ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'has') return true;
  if (ts.isCaseClause(parent)) return true;
  if (!/^nodes?$/.test(text)) return false;
  if (ts.isArrayLiteralExpression(parent)) {
    // Stored metric keys, shell program names and API schema keys are never captions.
    const holder = ts.isNewExpression(parent.parent) ? parent.parent.parent : parent.parent;
    if (ts.isVariableDeclaration(holder)
      && ['METRICS', 'SHELL_PROGRAMS'].includes(holder.name.getText())) return true;
    return ['config/backendIdentity.ts', 'services/api/backup.ts'].some((path) => name.endsWith(path));
  }
  if (ts.isCallExpression(parent)) {
    const callee = ts.isPropertyAccessExpression(parent.expression) ? parent.expression.name.text : parent.expression.getText();
    return ['useState', 'countsFor', 'onMentionClick', 'noteMessageRequest', 'goneFromCompleteRead', 'push', 'noteHeld'].includes(callee);
  }
  return false;
}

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
      for (const [rule, breaks] of Object.entries(RULES)) if (shown && breaks(shown, { start, whole, node, fileName })) add(rule, node, shown);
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

  it('rejects implementation terms in labels while preserving protocol names and Node.js', () => {
    const probe = [
      '<button>Merge selected nodes</button>;',
      'const description = `node · ${count} messages`;',
      "plural(count, 'node'); const title = 'Archived nodes';",
      "<button title='By project'>By project</button>;",
      'const waiting = `${count} waiting on you`; <h3>Nothing is waiting on you</h3>;',
      "const item = { kind: 'node', id: `node-${id}` }; if (kind === 'node') {}",
      '<div className="workflow-node" data-kind="node">Node.js setup</div>;',
      "type Kind = 'node'; console.warn('unknown node'); // Archived nodes",
      "const labels = ['nodes']; const label = 'nodes' as const;",
      '<Widget caption="nodes" /><span>node-details</span>;',
      'const query = `&nodes=${ids}`;',
      "const rows = 'node' in row && held.has(`node:${id}`); toast(`node:${id}`);",
    ].join('\n');
    expect(copyFindings(probe, 'probe.tsx')).toEqual({
      'call it a chat': ['1: Merge selected nodes', '2: node ·', '3: node', '3: Archived nodes', '9: nodes', '9: nodes', '10: nodes', '10: node-details', '12: node:'],
      'call it a workspace': ['4: By project', '4: By project'],
      'say Needs you': ['5: waiting on you', '5: Nothing is waiting on you'],
    });
  });

  it('finds sales words and emoji standing in for icons, not arrows, check boxes or the words in a comment', () => {
    const probe = [
      '<h2>Supercharge your reviews</h2>;',
      "const tip = 'Sync settings seamlessly across machines';",
      '<span>⚠ Deleted on disk</span>;',
      "const title = `🚀 ${name} is ready`; const done = '✅ Done';",
      "const warn = '⚠️ Offline';",
      // Line 6 on: nothing here breaks a rule.
      "const link = 'Code Browser ↗'; const box = '☑ '; const back = '↩';",
      '<span><WarningIcon size="sm" aria-hidden />Deleted on disk</span>; // seamlessly, 🚀',
      "const plain = 'Assign bugs, track progress and ship updates';",
    ].join('\n');
    expect(copyFindings(probe, 'probe.tsx')).toEqual({
      'no sales words': ['1: Supercharge your reviews', '2: Sync settings seamlessly across machines'],
      'no emoji for an icon': ['3: ⚠ Deleted on disk', '4: 🚀', '4: ✅ Done', '5: ⚠️ Offline'],
    });
  });
});
