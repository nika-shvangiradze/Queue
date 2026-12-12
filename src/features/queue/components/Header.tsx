export function Header() {
  return (
    <header className="app-header">
      <div className="logo" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="42" height="42">
          <rect x="3" y="3" width="42" height="42" rx="14" fill="none" stroke="currentColor" strokeWidth="3" />
          <path d="M27 8 L16 26 H24 L21 40 L34 21 H26 Z" fill="currentColor" />
        </svg>
      </div>
      <div className="header-rule" aria-hidden="true" />
      <div>
        <h1>დატენვის რიგი</h1>
        <p>მერიის უფასო დამტენი</p>
      </div>
    </header>
  );
}
