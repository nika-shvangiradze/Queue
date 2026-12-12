import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { PasswordField } from '../../../shared/ui/PasswordField';
import { Header } from '../../queue/components/Header';
import { messageFromError, validateEmail, validatePassword } from '../../queue/lib/errors';
import { supabase } from '../../../shared/lib/supabase';
import { requestPasswordReset, resendVerification, updatePassword } from '../api/authApi';
import { CaptchaField } from '../components/CaptchaField';
import { captchaConfig } from '../captcha';

function captchaRequired(): boolean {
  return captchaConfig() !== null;
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | undefined>();
  const onToken = useCallback((token: string | undefined) => setCaptchaToken(token), []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const emailError = validateEmail(email);
    if (emailError) {
      setError(emailError);
      return;
    }
    if (captchaRequired() && !captchaToken) {
      setError('გთხოვთ, დაადასტუროთ, რომ რობოტი არ ხართ.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await requestPasswordReset(email, captchaToken);
      setDone(true);
    } catch (caught) {
      setError(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="app-shell auth-shell">
      <Header />
      <h2>პაროლის აღდგენა</h2>
      {done ? (
        <p className="session-note" role="status">
          თუ ეს ელფოსტა რეგისტრირებულია, პაროლის აღდგენის ბმული გაიგზავნა.
        </p>
      ) : (
        <form className="join-form" onSubmit={(event) => void handleSubmit(event)}>
          <TextField
            id="forgot-email"
            label="ელფოსტა"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <CaptchaField onToken={onToken} />
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending}>
            {pending ? 'იგზავნება...' : 'ბმულის გაგზავნა'}
          </Button>
        </form>
      )}
      <p className="auth-links">
        <Link to="/login">შესვლაზე დაბრუნება</Link>
      </p>
    </main>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setReady(Boolean(data.session));
    });
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') setReady(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    if (password !== confirm) {
      setError('პაროლები არ ემთხვევა.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await updatePassword(password);
      navigate('/login', { replace: true });
    } catch (caught) {
      setError(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="app-shell auth-shell">
      <Header />
      <h2>ახალი პაროლი</h2>
      {!ready ? (
        <p className="session-note">აღდგენის ბმული მოწმდება. თუ გვერდი არ განახლდა, თავიდან მოითხოვეთ ბმული.</p>
      ) : (
        <form className="join-form" onSubmit={(event) => void handleSubmit(event)}>
          <PasswordField
            id="reset-password"
            label="ახალი პაროლი"
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            minLength={8}
            required
          />
          <PasswordField
            id="reset-password-confirm"
            label="გაიმეორეთ პაროლი"
            name="passwordConfirm"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            minLength={8}
            required
          />
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending}>
            {pending ? 'იგზავნება...' : 'პაროლის შენახვა'}
          </Button>
        </form>
      )}
    </main>
  );
}

export function VerifyEmailPage() {
  const location = useLocation();
  const email = typeof location.state === 'object' && location.state && 'email' in location.state
    ? String((location.state as { email?: string }).email ?? '')
    : '';
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <main className="app-shell auth-shell">
      <Header />
      <h2>დაადასტურეთ ელფოსტა</h2>
      <p className="session-note">
        რეგისტრაციის დასასრულებლად გახსენით ელფოსტაზე გამოგზავნილი ბმული. დადასტურების შემდეგ შეგიძლიათ შეხვიდეთ.
      </p>
      {email ? (
        <Button
          variant="secondary"
          onClick={() => {
            setError(null);
            void resendVerification(email)
              .then(() => setMessage('დადასტურების წერილი თავიდან გაიგზავნა.'))
              .catch((caught: unknown) => setError(messageFromError(caught)));
          }}
        >
          წერილის თავიდან გაგზავნა
        </Button>
      ) : null}
      {message ? <p className="session-note">{message}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="auth-links">
        <Link to="/login">შესვლა</Link>
      </p>
    </main>
  );
}

export function AuthCallbackPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void supabase.auth.getSession().then(({ data, error: sessionError }) => {
        if (sessionError) {
          setError(messageFromError(sessionError));
          return;
        }
        if (data.session?.user.email_confirmed_at) {
          navigate('/', { replace: true });
          return;
        }
        navigate('/login', { replace: true });
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [navigate]);

  return (
    <main className="app-shell auth-shell">
      <Header />
      <p className="loading-state">{error ?? 'ელფოსტა მოწმდება...'}</p>
    </main>
  );
}
