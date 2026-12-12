import { useCallback, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { PasswordField } from '../../../shared/ui/PasswordField';
import { Header } from '../../queue/components/Header';
import { messageFromError, validateEmail } from '../../queue/lib/errors';
import { signInDriver } from '../api/authApi';
import { fetchMyAccess } from '../api/accessApi';
import { destinationAfterLogin } from '../access';
import { useAuth } from '../useAuth';
import { CaptchaField } from '../components/CaptchaField';
import { captchaConfig } from '../captcha';

function captchaRequired(): boolean {
  return captchaConfig() !== null;
}

export function LoginPage() {
  const { isRegistered, ready, access, accessReady } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | undefined>();
  const onToken = useCallback((token: string | undefined) => setCaptchaToken(token), []);

  if (!ready || (isRegistered && !accessReady)) {
    return (
      <main className="app-shell">
        <p className="loading-state">იტვირთება...</p>
      </main>
    );
  }

  if (isRegistered && access) {
    return <Navigate to={destinationAfterLogin(access)} replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const emailError = validateEmail(email);
    if (emailError) {
      setError(emailError);
      return;
    }
    if (!password) {
      setError('შეიყვანეთ პაროლი.');
      return;
    }
    if (captchaRequired() && !captchaToken) {
      setError('გთხოვთ, დაადასტუროთ, რომ რობოტი არ ხართ.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await signInDriver({ email, password, remember, captchaToken });
      const accessResult = await fetchMyAccess();
      navigate(destinationAfterLogin(accessResult), { replace: true });
    } catch (caught) {
      setError(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="app-shell auth-shell">
      <Header />
      <h2>შესვლა</h2>
      <form className="join-form" onSubmit={(event) => void handleSubmit(event)}>
        <TextField
          id="login-email"
          label="ელფოსტა"
          name="email"
          type="email"
          autoComplete="username"
          inputMode="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <PasswordField
          id="login-password"
          label="პაროლი"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        <label className="check-row">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <span>დამიმახსოვრე</span>
        </label>
        <CaptchaField onToken={onToken} />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending} className="primary-action">
          <span>{pending ? 'იგზავნება...' : 'შესვლა'}</span>
          <span aria-hidden="true">→</span>
        </Button>
      </form>
      <p className="privacy-note">დავიწყებული პაროლი ავტომატურად ვერ აღდგება. პაროლის შეცვლა შესაძლებელია მხოლოდ შესვლის შემდეგ.</p>
      <p className="auth-links">
        <Link to="/register">რეგისტრაცია</Link>
      </p>
    </main>
  );
}
