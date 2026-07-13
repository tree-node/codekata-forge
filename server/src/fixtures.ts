// テスト・シード共用のサンプル問題(実際にコンパイル・実行可能なKotlin)
import type { GeneratedProblem } from './types.js';

export const sumOfTwoProblem: GeneratedProblem = {
  title: '2数の和',
  description: `## 問題

標準入力から2つの整数が空白区切りで与えられます。その和を出力してください。

### 入力形式

\`\`\`
a b
\`\`\`

### 出力形式

a + b の値を1行で出力する。`,
  theme: '基本演算',
  difficulty: 'easy',
  starterCode: `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    // TODO: a と b の和を出力する
    println(solve(a, b))
}

fun solve(a: Int, b: Int): Int {
    TODO("実装してください")
}
`,
  testCases: [
    { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
    { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
    { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
    { input: '100000 200000\n', expectedOutput: '300000', description: '大きい値' },
  ],
  solutionCode: `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    println(solve(a, b))
}

fun solve(a: Int, b: Int): Int = a + b
`,
  explanation: '入力を空白で分割して整数に変換し、和を出力します。',
};

export const reverseStringProblem: GeneratedProblem = {
  title: '文字列の反転',
  description: `## 問題

標準入力から1行の文字列が与えられます。反転した文字列を出力してください。

### 入力形式

\`\`\`
s
\`\`\`

### 出力形式

s を反転した文字列を1行で出力する。`,
  theme: '文字列操作',
  difficulty: 'easy',
  starterCode: `fun main() {
    val s = readLine()!!.trim()
    // TODO: s を反転して出力する
    println(solve(s))
}

fun solve(s: String): String {
    TODO("実装してください")
}
`,
  testCases: [
    { input: 'hello\n', expectedOutput: 'olleh', description: '英小文字' },
    { input: 'a\n', expectedOutput: 'a', description: '1文字' },
    { input: 'Kotlin\n', expectedOutput: 'niltoK', description: '大文字を含む' },
  ],
  solutionCode: `fun main() {
    val s = readLine()!!.trim()
    println(solve(s))
}

fun solve(s: String): String = s.reversed()
`,
  explanation: 'Kotlin の String.reversed() を使うと簡潔に反転できます。',
};

export const maxOfArrayProblem: GeneratedProblem = {
  title: '配列の最大値',
  description: `## 問題

1行目に整数 n、2行目に n 個の整数が空白区切りで与えられます。最大値を出力してください。

### 入力形式

\`\`\`
n
a1 a2 ... an
\`\`\`

### 出力形式

最大値を1行で出力する。`,
  theme: '配列操作',
  difficulty: 'easy',
  starterCode: `fun main() {
    readLine()
    val nums = readLine()!!.trim().split(" ").map { it.toInt() }
    // TODO: 最大値を出力する
    println(solve(nums))
}

fun solve(nums: List<Int>): Int {
    TODO("実装してください")
}
`,
  testCases: [
    { input: '3\n1 5 3\n', expectedOutput: '5', description: '基本ケース' },
    { input: '1\n-7\n', expectedOutput: '-7', description: '要素1つ(負数)' },
    { input: '5\n2 2 2 2 2\n', expectedOutput: '2', description: '全要素同じ' },
  ],
  solutionCode: `fun main() {
    readLine()
    val nums = readLine()!!.trim().split(" ").map { it.toInt() }
    println(solve(nums))
}

fun solve(nums: List<Int>): Int = nums.max()
`,
  explanation: 'List.max() で最大値を取得できます。手実装する場合はループで比較します。',
};

export const allFixtureProblems: GeneratedProblem[] = [
  sumOfTwoProblem,
  reverseStringProblem,
  maxOfArrayProblem,
];
