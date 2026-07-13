import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import ProblemListPage from './pages/ProblemListPage';
import ProblemPage from './pages/ProblemPage';
import ReviewsPage from './pages/ReviewsPage';
import HistoryPage from './pages/HistoryPage';
import HistoryDetailPage from './pages/HistoryDetailPage';
import DashboardPage from './pages/DashboardPage';
import SettingsPage from './pages/SettingsPage';
import ReviewBadge from './components/ReviewBadge';

function navClass(dark: boolean) {
  return ({ isActive }: { isActive: boolean }): string =>
    `px-3 py-2 rounded text-sm font-medium transition-colors ${
      isActive
        ? 'bg-primary text-white'
        : dark
          ? 'text-editor-muted hover:bg-editor-raised hover:text-editor-text'
          : 'text-slate-600 hover:bg-primary-50 hover:text-primary-800'
    }`;
}

export default function App() {
  const location = useLocation();
  // デザイントークン: 解答(エディタ)画面はダーク、その他はライト
  const isEditorScreen = /^\/problems\/\d+/.test(location.pathname);

  return (
    <div
      data-testid="app-shell"
      data-theme={isEditorScreen ? 'dark' : 'light'}
      className={`min-h-screen flex flex-col ${
        isEditorScreen
          ? // デスクトップの解答画面は IDE 的に高さ固定(結果パネルはエディタを押し縮める)
            'bg-editor-bg desk:max-h-screen desk:overflow-hidden'
          : 'bg-canvas'
      }`}
    >
      <header
        className={
          isEditorScreen
            ? 'bg-editor-surface border-b border-editor-border'
            : 'bg-white border-b border-slate-200'
        }
      >
        <nav className="max-w-7xl mx-auto px-4 py-2.5 flex items-center gap-4">
          <Link
            to="/"
            className={`text-lg font-bold ${isEditorScreen ? 'text-editor-text' : 'text-slate-900'}`}
          >
            ⚒️ CodeKata <span className="text-primary">Forge</span>
          </Link>
          {/* 学習の動線順: 生成 → (解答は文脈遷移) → 復習 → 記録 → 分析。設定は右端に分離 */}
          <div className="flex gap-1">
            <NavLink to="/" end className={navClass(isEditorScreen)}>
              問題生成
            </NavLink>
            <NavLink to="/reviews" className={navClass(isEditorScreen)}>
              復習キュー
            </NavLink>
            <NavLink to="/history" className={navClass(isEditorScreen)}>
              学習記録
            </NavLink>
            <NavLink to="/dashboard" className={navClass(isEditorScreen)}>
              ダッシュボード
            </NavLink>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <ReviewBadge />
            <NavLink
              to="/settings"
              className={navClass(isEditorScreen)}
              aria-label="設定"
            >
              ⚙ 設定
            </NavLink>
          </div>
        </nav>
      </header>
      <main
        className={
          isEditorScreen
            ? 'flex-1 w-full flex flex-col min-h-0'
            : 'flex-1 max-w-7xl w-full mx-auto px-4 py-6'
        }
      >
        <Routes>
          <Route path="/" element={<ProblemListPage />} />
          <Route path="/problems/:id" element={<ProblemPage />} />
          <Route path="/reviews" element={<ReviewsPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/history/:submissionId" element={<HistoryDetailPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
    </div>
  );
}
