import { describe, expect, it } from 'vitest';
import {
  ResultSetGrader,
  compareResultSets,
  findForbiddenSqlOperation,
  hasOrderBy,
} from '../graders/resultSetGrader.js';
import { loadPromptFile } from '../services/llm.js';
import type { Problem } from '../types.js';
import { createTestApp, postJson } from './helpers.js';

const SETUP_SQL = `
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER);
INSERT INTO users VALUES (1, 'Alice', 30), (2, 'Bob', 25), (3, 'Carol', NULL);
`;

const EXPECTED_ALL = JSON.stringify({
  columns: ['name', 'age'],
  rows: [
    ['Alice', 30],
    ['Bob', 25],
  ],
});

function sqlProblem(overrides: Partial<Problem> = {}): Problem {
  return {
    id: 1,
    title: 'SQL: 年齢が判明しているユーザー',
    description: 'age が NULL でないユーザーの name と age を返す。',
    category: 'array',
    difficulty: 'easy',
    graderType: 'result-set',
    language: 'sql',
    starterCode: '-- ここに SELECT 文を書いてください\n',
    testCases: [
      { input: SETUP_SQL, expectedOutput: EXPECTED_ALL, description: '基本データ' },
    ],
    solutionCode: 'SELECT name, age FROM users WHERE age IS NOT NULL',
    explanation: '',
    createdAt: '2026-07-12T00:00:00.000Z',
    ...overrides,
  };
}

// 機能13: SQL 対応(result-set Grader)
describe('feature13-sql: result-set 採点 (基準13-2)', () => {
  const grader = new ResultSetGrader();

  it('期待結果セットと一致する SELECT が accepted になる', async () => {
    const result = await grader.grade(sqlProblem(), {
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL',
    });
    expect(result.verdict).toBe('accepted');
    expect(result.score).toBe(1);
    expect(result.details).toHaveLength(1);
    expect(result.details[0]!.passed).toBe(true);
  });

  it('ORDER BY 指定がなければ行順不問で照合する', async () => {
    // 期待は Alice→Bob の順だが、提出は age 昇順(Bob→Alice)で返す
    const result = await grader.grade(sqlProblem(), {
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL ORDER BY age',
    });
    // ORDER BY があるので行順を照合 → 逆順なので不一致
    expect(result.verdict).toBe('wrong_answer');

    // 同じ結果でも ORDER BY を書かなければ行順不問で一致する
    const noOrder = await grader.grade(sqlProblem(), {
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL AND age < 100',
    });
    expect(noOrder.verdict).toBe('accepted');
  });

  it('結果が異なる場合は wrong_answer で expected/actual が返る', async () => {
    const result = await grader.grade(sqlProblem(), {
      code: 'SELECT name, age FROM users',
    });
    expect(result.verdict).toBe('wrong_answer');
    const detail = result.details[0]!;
    expect(detail.passed).toBe(false);
    expect(JSON.parse(detail.expected!)).toEqual(JSON.parse(EXPECTED_ALL));
    expect(JSON.parse(detail.actual!).rows).toHaveLength(3);
  });

  it('SQL の構文エラーは compile_error 相当で返る', async () => {
    const result = await grader.grade(sqlProblem(), { code: 'SELEKT * FROM users' });
    expect(result.verdict).toBe('compile_error');
    expect(result.feedback).toContain('SQL エラー');
  });

  it('破壊的操作(DROP)は使い捨て DB 内で完結し、後続の採点に影響しない (基準13-4)', async () => {
    const drop = await grader.grade(sqlProblem(), { code: 'DROP TABLE users' });
    // クラッシュせず、結果セット不一致として扱われる
    expect(drop.verdict).toBe('wrong_answer');

    // 次の提出は新しい使い捨て DB で採点されるため、正解はそのまま通る(隔離の証明)
    const after = await grader.grade(sqlProblem(), {
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL',
    });
    expect(after.verdict).toBe('accepted');
  });

  it('無限実行(再帰CTE)はタイムアウトで打ち切られる (基準13-4)', async () => {
    const fast = new ResultSetGrader({ runTimeoutMs: 1500 });
    const result = await fast.grade(sqlProblem(), {
      code: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c',
    });
    expect(result.verdict).toBe('timeout');
  }, 30_000);

  it('ATTACH / load_extension は実行前に拒否される (基準13-4)', async () => {
    expect(findForbiddenSqlOperation("ATTACH DATABASE '/etc/x' AS y")).toContain('ATTACH');
    expect(findForbiddenSqlOperation("SELECT load_extension('evil')")).toContain('load_extension');
    expect(findForbiddenSqlOperation('SELECT * FROM users')).toBeNull();

    const result = await grader.grade(sqlProblem(), {
      code: "ATTACH DATABASE '/tmp/x.db' AS other",
    });
    expect(result.verdict).toBe('forbidden');
  });

  it('複数データセットを個別に採点し、部分一致は wrong_answer になる', async () => {
    const emptySetup = 'CREATE TABLE users (id INTEGER, name TEXT, age INTEGER);';
    const problem = sqlProblem({
      testCases: [
        { input: SETUP_SQL, expectedOutput: EXPECTED_ALL, description: '基本データ' },
        {
          input: emptySetup,
          expectedOutput: JSON.stringify({ columns: ['name', 'age'], rows: [] }),
          description: '該当行なし',
        },
      ],
    });
    const ok = await grader.grade(problem, {
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL',
    });
    expect(ok.verdict).toBe('accepted');
    expect(ok.details).toHaveLength(2);

    // 2件目のデータセットだけ不一致になる提出
    const partial = await grader.grade(problem, {
      code: "SELECT 'Alice' AS name, 30 AS age WHERE 1 = 1 UNION ALL SELECT 'Bob', 25",
    });
    expect(partial.verdict).toBe('wrong_answer');
    expect(partial.score).toBe(0.5);
  });
});

describe('feature13-sql: 結果セット比較のユニット', () => {
  const expected = { columns: ['a', 'b'], rows: [[1, 'x'], [2, 'y']] };

  it('行順不問(既定)と ORDER BY 時の順序照合', () => {
    const reversed = { columns: ['a', 'b'], rows: [[2, 'y'], [1, 'x']] };
    expect(compareResultSets(expected, reversed, { orderSensitive: false })).toBe(true);
    expect(compareResultSets(expected, reversed, { orderSensitive: true })).toBe(false);
  });

  it('列名(大文字小文字不問)と行数の不一致を検出する', () => {
    expect(
      compareResultSets(expected, { columns: ['A', 'B'], rows: expected.rows }, { orderSensitive: false }),
    ).toBe(true);
    expect(
      compareResultSets(expected, { columns: ['a', 'c'], rows: expected.rows }, { orderSensitive: false }),
    ).toBe(false);
    expect(
      compareResultSets(expected, { columns: ['a', 'b'], rows: [[1, 'x']] }, { orderSensitive: false }),
    ).toBe(false);
  });

  it('hasOrderBy はコメント内の ORDER BY を無視する', () => {
    expect(hasOrderBy('SELECT * FROM t ORDER BY id')).toBe(true);
    expect(hasOrderBy('SELECT * FROM t -- order by id')).toBe(false);
    expect(hasOrderBy('SELECT * FROM t /* order by */')).toBe(false);
  });
});

describe('feature13-sql: API 統合と問題生成 (基準13-1)', () => {
  it('SQL 問題(データセット1件)を作成し、提出が result-set で採点される', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', {
      title: 'SQL: 年齢が判明しているユーザー',
      description: 'age が NULL でないユーザーを返す。',
      category: 'array',
      difficulty: 'easy',
      graderType: 'result-set',
      language: 'sql',
      starterCode: '-- ここに SELECT 文を書いてください\n',
      testCases: [{ input: SETUP_SQL, expectedOutput: EXPECTED_ALL, description: '基本データ' }],
      solutionCode: 'SELECT name, age FROM users WHERE age IS NOT NULL',
      explanation: '',
    });
    expect(created.status).toBe(201);

    const { json } = await postJson(app, '/api/submissions', {
      problemId: created.json.data.id,
      code: 'SELECT name, age FROM users WHERE age IS NOT NULL',
    });
    expect(json.data.verdict).toBe('accepted');
  });

  it('test-exec 問題は従来どおりテストケース3件以上を要求する(リグレッションなし)', async () => {
    const { app } = createTestApp();
    const { sumOfTwoProblem } = await import('../fixtures.js');
    const res = await postJson(app, '/api/problems', {
      ...sumOfTwoProblem,
      testCases: sumOfTwoProblem.testCases.slice(0, 1),
    });
    expect(res.status).toBe(400);
  });

  it('generate API で language=sql を指定すると graderType=result-set が付与される', async () => {
    const { app } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'medium',
      language: 'sql',
    });
    expect(status).toBe(200);
    expect(json.data.language).toBe('sql');
    expect(json.data.graderType).toBe('result-set');
  });

  it('sql プロンプトは原文の出題方針を保ちつつ SQLite + 新スキーマに適応している', () => {
    const prompt = loadPromptFile('sql');
    // 原文由来の識別フレーズ(テーマ・難易度方針)は保持
    expect(prompt).toContain('JOINによるファンアウト');
    expect(prompt).toContain('半結合・反結合');
    expect(prompt).toContain('実務でつまずきやすい中級の基礎');
    // SQLite 前提 + 新スキーマ
    expect(prompt).toContain('SQLite');
    expect(prompt).toContain('starterCode');
    expect(prompt).toContain('"columns"');
    expect(prompt).not.toContain('problem_md');
  });
});
