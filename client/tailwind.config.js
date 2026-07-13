/** @type {import('tailwindcss').Config} */
// デザイントークン(CLAUDE.md「デザイントークン」節)をここで一元定義する。
// - プライマリ: #0D9488(teal)/ アクセント: #F97316(orange)
// - 難易度: easy=#22C55E, medium=#EAB308, hard=#EF4444
// - エディタ画面: ダーク(bg #1E1E2E)/ その他: ライト(bg #FAFAFA)
// - フォント: UI=Inter, コード=JetBrains Mono / 角丸: 8px / スペーシング: 4pxグリッド(Tailwind標準)
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      screens: {
        // 解答画面の3ペイン用: 「768px 以下は縦積み」(基準15-4)なので 769px 以上で横並びにする
        desk: '769px',
      },
      colors: {
        primary: {
          DEFAULT: '#0D9488',
          hover: '#0F766E',
          light: '#14B8A6',
          50: '#F0FDFA',
          100: '#CCFBF1',
          800: '#115E59',
        },
        accent: {
          DEFAULT: '#F97316',
          hover: '#EA580C',
          50: '#FFF7ED',
        },
        difficulty: {
          easy: '#22C55E',
          medium: '#EAB308',
          hard: '#EF4444',
        },
        canvas: '#FAFAFA',
        editor: {
          bg: '#1E1E2E',
          surface: '#28283C',
          raised: '#32324A',
          border: '#3D3D5C',
          text: '#E4E4F0',
          muted: '#9C9CB8',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      borderRadius: {
        DEFAULT: '8px',
      },
    },
  },
  plugins: [],
};
