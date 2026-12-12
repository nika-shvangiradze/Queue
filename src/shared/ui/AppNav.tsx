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
