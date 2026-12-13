import { useCallback, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../useAuth';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { PasswordField } from '../../../shared/ui/PasswordField';
import { Header } from '../../queue/components/Header';
import { validateName } from '../../queue/lib/names';
import {
  messageFromError,
  normalizePlateInput,
  validateEmail,
  validatePassword,
  validatePlate,
} from '../../queue/lib/errors';
import { normalizeGeorgianPhone, validateGeorgianPhone } from '../../queue/lib/phone';
import { registerDriver } from '../api/authApi';
import { fetchMyAccess } from '../api/accessApi';
import { destinationAfterLogin } from '../access';
import { CaptchaField } from '../components/CaptchaField';
import { captchaConfig } from '../captcha';

function captchaRequired(): boolean {
  return captchaConfig() !== null;
}

export function RegisterPage() {
  const navigate = useNavigate();
  const { ready, isRegistered, access, accessReady } = useAuth();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [plate, setPlate] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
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
    const firstError = validateName(firstName);
    const lastError = validateName(lastName);
    const plateError = validatePlate(plate);
    const emailError = validateEmail(email);
    const phoneError = validateGeorgianPhone(phone);
    const passwordError = validatePassword(password);
    const localError = firstError ?? lastError ?? plateError ?? emailError ?? phoneError ?? passwordError;
    if (localError) {
      setError(localError);
      return;
    }
    if (captchaRequired() && !captchaToken) {
      setError('გთხოვთ, დაადასტუროთ, რომ რობოტი არ ხართ.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await registerDriver({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        vehiclePlate: normalizePlateInput(plate),
        email,
        phone: normalizeGeorgianPhone(phone) ?? phone,
        password,
        captchaToken,
      });
      const access = await fetchMyAccess();
      navigate(destinationAfterLogin(access), { replace: true });
    } catch (caught) {
      setError(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="app-shell auth-shell">
      <Header />
      <h2>რეგისტრაცია</h2>
      <p className="privacy-note">ერთი ანგარიში ერთ ავტომობილზე. ოჯახის წევრებს შეუძლიათ იგივე ანგარიშით შესვლა.</p>
      <form className="join-form" onSubmit={(event) => void handleSubmit(event)} autoComplete="on">
        <TextField
          id="register-first-name"
          label="სახელი"
          name="firstName"
          autoComplete="given-name"
          value={firstName}
          onChange={(event) => setFirstName(event.target.value)}
          maxLength={40}
          required
        />
        <TextField
          id="register-last-name"
          label="გვარი"
          name="lastName"
          autoComplete="family-name"
          value={lastName}
          onChange={(event) => setLastName(event.target.value)}
          maxLength={40}
          required
        />
        <TextField
          id="register-plate"
          label="ავტომობილის ნომერი"
          name="vehiclePlate"
          autoComplete="off"
          value={plate}
          onChange={(event) => setPlate(event.target.value)}
          maxLength={16}
          required
        />
        <TextField
          id="register-email"
          label="ელფოსტა"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <label className="field" htmlFor="register-phone">
          <span>ტელეფონის ნომერი</span>
          <span className="phone-input">
            <span className="phone-prefix" aria-hidden="true">
              +995
            </span>
            <input
              id="register-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="5XX XX XX XX"
              maxLength={20}
              required
            />
          </span>
        </label>
        <p className="privacy-note">
          თქვენი საკონტაქტო ნომერი ხელმისაწვდომი იქნება დამტკიცებული მომხმარებლებისთვის, სანამ აქტიურად
          ელოდებით ან იტენებით. ნომერი ინახება +995 ფორმატში და შეიძლება შეიყვანოთ ქვეყნის კოდით ან მის გარეშე.
        </p>
        <PasswordField
          id="register-password"
          label="პაროლი"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          minLength={8}
          required
        />
        <CaptchaField onToken={onToken} />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending} className="primary-action">
          <span>{pending ? 'იგზავნება...' : 'რეგისტრაცია'}</span>
          <span aria-hidden="true">→</span>
        </Button>
      </form>
      <p className="auth-links">
        <Link to="/login">უკვე გაქვთ ანგარიში? შესვლა</Link>
      </p>
    </main>
  );
}
