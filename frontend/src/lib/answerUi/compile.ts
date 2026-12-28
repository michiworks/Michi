import { ANSWER_UI_LIMITS } from 'michi-shared';

export interface AnswerUiCompileResult {
  /** Function body taking h, useState and Fragment, returning the top-level nodes. */
  code: string;
  /** An unfinished tail was dropped or auto-closed. */
  pending: boolean;
  /** A finished part of the source could not be compiled. */
  error?: string;
}

interface Expression {
  code: string;
  complete: boolean;
  hasToken: boolean;
}

const emptyProgram = 'const __michiOut = [];\nreturn __michiOut;';
const jsxPredecessors = new Set(['', '(', ',', '[', '{', '=', ':', '?', '!', '&', '|', '=>', 'return']);
const regexPredecessors = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await', 'in', 'of']);
const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|nbsp);/gi, (entity, name: string) => {
    if (name[0] !== '#') return entities[name] ?? entity;
    const value = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
      ? String.fromCodePoint(value) : '\ufffd';
  });
}

/** The JSX whitespace cleanup used by Babel: indentation is not a text node. */
function cleanText(text: string): string {
  const lines = decodeEntities(text).split(/\r\n|\n|\r/).map(line => line.replace(/\t/g, ' '));
  let lastNonEmpty = 0;
  lines.forEach((line, index) => { if (/[^ ]/.test(line)) lastNonEmpty = index; });
  return lines.map((line, index) => {
    if (index !== 0) line = line.replace(/^ +/, '');
    if (index !== lines.length - 1) line = line.replace(/ +$/, '');
    return line && index !== lastNonEmpty ? `${line} ` : line;
  }).join('');
}

class Scanner {
  private pos = 0;
  pending = false;

  constructor(private readonly source: string) {}

  program(): string {
    const statements = ['const __michiOut = [];'];
    while (this.pos < this.source.length) {
      if (this.source.startsWith('<script>', this.pos)) {
        const end = this.source.indexOf('</script>', this.pos + 8);
        if (end === -1) {
          this.unfinished();
          break;
        }
        statements.push(`${this.source.slice(this.pos + 8, end)}\n;`);
        this.pos = end + 9;
        continue;
      }
      if ('<script>'.startsWith(this.source.slice(this.pos))) {
        this.unfinished();
        break;
      }
      const closer = this.closingTag();
      if (closer !== undefined) {
        if (closer === null) break;
        continue;
      }
      const node = this.node([]);
      if (node !== undefined) statements.push(`__michiOut.push(${node});`);
    }
    statements.push('return __michiOut;');
    return statements.join('\n');
  }

  private unfinished(): void {
    this.pending = true;
    this.pos = this.source.length;
  }

  private spaces(): void {
    while (/\s/.test(this.source[this.pos] ?? '') && this.pos < this.source.length) this.pos++;
  }

  private isElement(): boolean {
    return /^<(?:[A-Z]|>)/.test(this.source.slice(this.pos));
  }

  /** undefined: text, null: incomplete closer, string: a consumed closer. */
  private closingTag(): string | null | undefined {
    const rest = this.source.slice(this.pos);
    if (!/^<\/(?:[A-Z]|>|$)/.test(rest)) return undefined;
    const match = /^<\/([A-Z][\w$]*|)\s*>/.exec(rest);
    if (match) {
      this.pos += match[0].length;
      return match[1];
    }
    if (!rest.includes('>')) {
      this.unfinished();
      return null;
    }
    throw new SyntaxError('Invalid closing tag');
  }

  private node(ancestors: string[]): string | undefined {
    if (this.isElement()) return this.element(ancestors);
    if (ancestors.length > 0 && this.source[this.pos] === '{') {
      this.pos++;
      const expression = this.javascript('}', '{');
      if (!expression.complete) this.unfinished();
      return expression.complete && expression.hasToken ? `(${expression.code}\n)` : undefined;
    }
    const start = this.pos;
    while (this.pos < this.source.length) {
      if (this.isElement() || (ancestors.length > 0 && this.source[this.pos] === '{')
        || /^<\/(?:[A-Z]|>|$)/.test(this.source.slice(this.pos))
        || (ancestors.length === 0 && this.source.startsWith('<script>', this.pos))) break;
      // A lone '<' and the beginning of a script are not stable text yet.
      if (this.source[this.pos] === '<' && (this.pos === this.source.length - 1
        || (ancestors.length === 0 && '<script>'.startsWith(this.source.slice(this.pos))))) break;
      this.pos++;
    }
    let text = this.source.slice(start, this.pos);
    if (this.pos === this.source.length) {
      const stable = text.replace(/&(?:#(?:x[\da-f]*|\d*)?|[a-z]*)$/i, '');
      if (stable !== text) this.pending = true;
      text = stable;
    } else if (this.pos === start) {
      this.unfinished();
    }
    text = cleanText(text);
    return text && (ancestors.length > 0 || text.trim()) ? JSON.stringify(text) : undefined;
  }

  private element(ancestors: string[]): string | undefined {
    this.pos++; // <
    const fragment = this.source[this.pos] === '>';
    const tag = fragment ? '' : /^[A-Z][\w$]*/.exec(this.source.slice(this.pos))![0];
    this.pos += tag.length;
    const props: string[] = [];
    let selfClosing = false;
    for (;;) {
      this.spaces();
      if (this.pos >= this.source.length) {
        this.unfinished();
        return undefined;
      }
      if (this.source[this.pos] === '>') {
        this.pos++;
        break;
      }
      if (this.source[this.pos] === '/') {
        if (this.pos + 1 === this.source.length) {
          this.unfinished();
          return undefined;
        }
        if (this.source[this.pos + 1] !== '>') throw new SyntaxError('Expected />');
        this.pos += 2;
        selfClosing = true;
        break;
      }
      const name = /^[A-Za-z_$][\w$:-]*/.exec(this.source.slice(this.pos))?.[0];
      if (!name || fragment) throw new SyntaxError('Invalid attribute');
      this.pos += name.length;
      this.spaces();
      let value = 'true';
      if (this.source[this.pos] === '=') {
        this.pos++;
        this.spaces();
        const quote = this.source[this.pos];
        if (quote === '"' || quote === "'") {
          const end = this.source.indexOf(quote, this.pos + 1);
          if (end === -1) {
            this.unfinished();
            return undefined;
          }
          value = JSON.stringify(decodeEntities(this.source.slice(this.pos + 1, end)));
          this.pos = end + 1;
        } else if (quote === '{') {
          this.pos++;
          const expression = this.javascript('}', '{');
          if (!expression.complete) {
            this.unfinished();
            return undefined;
          }
          if (!expression.hasToken) throw new SyntaxError('Empty attribute expression');
          value = `(${expression.code}\n)`;
        } else if (this.pos === this.source.length) {
          this.unfinished();
          return undefined;
        } else {
          throw new SyntaxError('Expected a quoted attribute or expression');
        }
      }
      props.push(`${JSON.stringify(name)}: ${value}`);
    }

    const children: string[] = [];
    if (!selfClosing) {
      const open = [...ancestors, tag];
      let closed = false;
      while (this.pos < this.source.length) {
        const before = this.pos;
        const closer = this.closingTag();
        if (closer === null) break;
        if (closer !== undefined) {
          if (closer === tag) {
            closed = true;
            break;
          }
          if (ancestors.includes(closer)) {
            this.pos = before; // Let the matching ancestor consume it.
            closed = true;
            break;
          }
          continue;
        }
        const child = this.node(open);
        if (child !== undefined) children.push(child);
      }
      if (!closed) this.pending = true;
    }
    const type = fragment ? 'Fragment' : JSON.stringify(tag);
    return `h(${type}, ${props.length ? `{${props.join(', ')}}` : 'null'}${children.map(child => `, ${child}`).join('')})`;
  }

  /** Scan JS delimiters, preserving JS verbatim except for nested JSX. */
  private javascript(end: string, previous: string): Expression {
    let code = '';
    let hasToken = false;
    while (this.pos < this.source.length) {
      const char = this.source[this.pos];
      if (char === end) {
        this.pos++;
        return { code, complete: true, hasToken };
      }
      if (/\s/.test(char)) {
        code += char;
        this.pos++;
        continue;
      }
      if (this.source.startsWith('//', this.pos)) {
        const lineEnd = /[\r\n\u2028\u2029]/.exec(this.source.slice(this.pos + 2));
        if (!lineEnd) break;
        const newline = this.pos + 2 + lineEnd.index;
        code += this.source.slice(this.pos, newline + 1);
        this.pos = newline + 1;
        continue;
      }
      if (this.source.startsWith('/*', this.pos)) {
        const close = this.source.indexOf('*/', this.pos + 2);
        if (close === -1) break;
        code += this.source.slice(this.pos, close + 2);
        this.pos = close + 2;
        continue;
      }
      hasToken = true;
      if (char === "'" || char === '"') {
        const literal = this.quoted(char);
        if (literal === undefined) break;
        code += literal;
        previous = 'value';
      } else if (char === '`') {
        const literal = this.template();
        if (literal === undefined) break;
        code += literal;
        previous = 'value';
      } else if ('([{'.includes(char)) {
        this.pos++;
        const nested = this.javascript(({ '(': ')', '[': ']', '{': '}' } as const)[char as '(' | '[' | '{'], char);
        if (!nested.complete) break;
        previous = ({ '(': ')', '[': ']', '{': '}' } as const)[char as '(' | '[' | '{'];
        code += char + nested.code + previous;
      } else if (')]}'.includes(char)) {
        throw new SyntaxError('Mismatched expression delimiter');
      } else if (char === '<' && this.isElement() && jsxPredecessors.has(previous)) {
        const element = this.element([]);
        if (element === undefined || this.pos === this.source.length) break;
        code += element;
        previous = 'value';
      } else if (char === '/' && (!/^(?:[$\w]+|\)|\])$/.test(previous) || regexPredecessors.has(previous))) {
        const literal = this.regex();
        if (literal === undefined) break;
        code += literal;
        previous = 'value';
      } else {
        const token = /^(?:[$A-Za-z_][$\w]*|\d[\w.]*|=>)/.exec(this.source.slice(this.pos))?.[0] ?? char;
        this.pos += token.length;
        code += token;
        previous = /^\d/.test(token) ? 'value' : token;
      }
    }
    return { code, complete: false, hasToken };
  }

  private quoted(quote: string): string | undefined {
    const start = this.pos++;
    while (this.pos < this.source.length) {
      const char = this.source[this.pos++];
      if (char === '\\') this.pos++;
      else if (char === quote) return this.source.slice(start, this.pos);
    }
    return undefined;
  }

  private template(): string | undefined {
    this.pos++;
    let code = '`';
    while (this.pos < this.source.length) {
      const char = this.source[this.pos++];
      code += char;
      if (char === '`') return code;
      if (char === '\\') {
        if (this.pos === this.source.length) break;
        code += this.source[this.pos++];
      } else if (char === '$' && this.source[this.pos] === '{') {
        this.pos++;
        const expression = this.javascript('}', '{');
        if (!expression.complete) break;
        code += `{${expression.code}}`;
      }
    }
    return undefined;
  }

  private regex(): string | undefined {
    const start = this.pos++;
    let characterClass = false;
    while (this.pos < this.source.length) {
      const char = this.source[this.pos++];
      if (char === '\\') this.pos++;
      else if (char === '[') characterClass = true;
      else if (char === ']') characterClass = false;
      else if (char === '/' && !characterClass) {
        while (/[a-z]/i.test(this.source[this.pos] ?? '') && this.pos < this.source.length) this.pos++;
        return this.source.slice(start, this.pos);
      }
    }
    return undefined;
  }
}

export function compileAnswerUi(source: string, _opts: { final: boolean }): AnswerUiCompileResult {
  const limited = source.length > ANSWER_UI_LIMITS.sourceChars;
  const scanner = new Scanner(source.slice(0, ANSWER_UI_LIMITS.sourceChars));
  try {
    const code = scanner.program();
    // Syntax validation only; user code executes exclusively in the sandbox.
    // A scanner cannot decide whether arbitrary, delimiter-balanced JS is valid.
    new Function('h', 'useState', 'Fragment', code);
    return { code, pending: limited || scanner.pending };
  } catch (error) {
    return {
      code: emptyProgram,
      pending: limited || scanner.pending,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
