import { NavLink } from 'react-router-dom';
import { useAuth } from '../../features/auth/useAuth';

export function AppNav() {
  const { access } = useAuth();
  const isAdmin = access?.isAdmin === true;
  const pending = access?.pendingApprovals ?? 0;

  return (
    <nav className={`app-nav${isAdmin ? ' has-admin' : ''}`} aria-label="მთავარი ნავიგაცია">
      <NavLink to="/queue" end>
        რიგი
      </NavLink>
      <NavLink to="/calendar">
        <span className="nav-calendar">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <rect x="3" y="5" width="18" height="16" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M8 3v4M16 3v4M3 10h18" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
          კალენდარი
        </span>
      </NavLink>
      <NavLink to="/dashboard">სტატისტიკა</NavLink>
      <NavLink to="/profile">პროფილი</NavLink>
      {isAdmin ? (
        <NavLink to="/admin">
          ადმინისტრირება
          {pending > 0 ? <span className="nav-badge">{pending}</span> : null}
        </NavLink>
      ) : null}
    </nav>
  );
}
