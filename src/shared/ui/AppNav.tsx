import { NavLink } from 'react-router-dom';

export function AppNav() {
  return (
    <nav className="app-nav" aria-label="მთავარი ნავიგაცია">
      <NavLink to="/" end>
        რიგი
      </NavLink>
      <NavLink to="/dashboard">სტატისტიკა</NavLink>
      <NavLink to="/profile">პროფილი</NavLink>
    </nav>
  );
}
