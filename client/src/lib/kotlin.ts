// Kotlin 言語(シンタックスハイライト)を Monaco に登録する。
// Monaco 本体は AMD 版を実行時ロードするため、インスタンスは Editor の
// beforeMount から受け取る(monaco-editor パッケージは型のみ使用)。
import type { Monaco } from '@monaco-editor/react';
import type { languages } from 'monaco-editor';

const KOTLIN_KEYWORDS = [
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in',
  'interface', 'is', 'null', 'object', 'package', 'return', 'super', 'this', 'throw',
  'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while', 'by', 'catch',
  'constructor', 'delegate', 'dynamic', 'field', 'file', 'finally', 'get', 'import',
  'init', 'param', 'property', 'receiver', 'set', 'setparam', 'where', 'abstract',
  'annotation', 'companion', 'const', 'crossinline', 'data', 'enum', 'expect',
  'external', 'final', 'infix', 'inline', 'inner', 'internal', 'lateinit', 'noinline',
  'open', 'operator', 'out', 'override', 'private', 'protected', 'public', 'reified',
  'sealed', 'suspend', 'tailrec', 'vararg', 'it',
];

const KOTLIN_TYPES = [
  'Int', 'Long', 'Short', 'Byte', 'Float', 'Double', 'Boolean', 'Char', 'String',
  'Unit', 'Any', 'Nothing', 'List', 'MutableList', 'Map', 'MutableMap', 'Set',
  'MutableSet', 'Array', 'IntArray', 'Pair', 'Triple', 'Sequence',
];

const monarch: languages.IMonarchLanguage = {
  defaultToken: '',
  keywords: KOTLIN_KEYWORDS,
  typeKeywords: KOTLIN_TYPES,
  operators: [
    '=', '>', '<', '!', '~', '?', ':', '==', '<=', '>=', '!=', '&&', '||', '++', '--',
    '+', '-', '*', '/', '&', '|', '^', '%', '<<', '>>', '>>>', '+=', '-=', '*=', '/=',
    '&=', '|=', '^=', '%=', '<<=', '>>=', '>>>=', '->', '..', '?:', '!!', '?.',
  ],
  symbols: /[=><!~?:&|+\-*/^%]+/,
  escapes: /\\(?:[btnfr"'\\$]|u[0-9A-Fa-f]{4})/,
  tokenizer: {
    root: [
      [/[a-zA-Z_$][\w$]*/, {
        cases: {
          '@typeKeywords': 'type',
          '@keywords': 'keyword',
          '@default': 'identifier',
        },
      }],
      { include: '@whitespace' },
      [/[{}()[\]]/, '@brackets'],
      [/@symbols/, { cases: { '@operators': 'operator', '@default': '' } }],
      [/\d*\.\d+([eE][-+]?\d+)?[fFdD]?/, 'number.float'],
      [/0[xX][0-9a-fA-F_]+L?/, 'number.hex'],
      [/\d[\d_]*L?/, 'number'],
      [/[;,.]/, 'delimiter'],
      [/"""/, 'string', '@rawstring'],
      [/"([^"\\]|\\.)*$/, 'string.invalid'],
      [/"/, 'string', '@string'],
      [/'[^\\']'/, 'string'],
      [/'/, 'string.invalid'],
    ],
    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/\/\*/, 'comment', '@comment'],
      [/\/\/.*$/, 'comment'],
    ],
    comment: [
      [/[^/*]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[/*]/, 'comment'],
    ],
    string: [
      [/[^\\"$]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\$\{/, 'string.interpolation', '@interpolation'],
      [/\$[a-zA-Z_]\w*/, 'string.interpolation'],
      [/\\./, 'string.escape.invalid'],
      [/"/, 'string', '@pop'],
    ],
    rawstring: [
      [/[^"$]+/, 'string'],
      [/\$\{/, 'string.interpolation', '@interpolation'],
      [/\$[a-zA-Z_]\w*/, 'string.interpolation'],
      [/"""/, 'string', '@pop'],
      [/"/, 'string'],
    ],
    interpolation: [
      [/\}/, 'string.interpolation', '@pop'],
      { include: 'root' },
    ],
  },
};

export function registerKotlin(monaco: Monaco): void {
  if (monaco.languages.getLanguages().some((l) => l.id === 'kotlin')) return;
  monaco.languages.register({ id: 'kotlin', extensions: ['.kt', '.kts'] });
  monaco.languages.setLanguageConfiguration('kotlin', {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
  });
  monaco.languages.setMonarchTokensProvider('kotlin', monarch);
}
