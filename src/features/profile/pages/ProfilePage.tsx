import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Header } from '../../queue/components/Header';
import { AppNav } from '../../../shared/ui/AppNav';
import { Button } from '../../../shared/ui/Button';
import { TextField } from '../../../shared/ui/TextField';
import { PasswordField } from '../../../shared/ui/PasswordField';
import { validateName } from '../../queue/lib/names';
import {
  messageFromError,
  normalizePlateInput,
  validateEmail,
  validatePassword,
  validatePlate,
} from '../../queue/lib/errors';
import {
  fetchProfile,
  requestAccountDeletion,
  updateProfileName,
  updateProfilePhone,
  updateProfilePlate,
} from '../../dashboard/api/dashboardApi';
import { normalizeGeorgianPhone, validateGeorgianPhone } from '../../queue/lib/phone';
import { changeEmail, changePassword, signOutDriver } from '../../auth/api/authApi';
import { supabase } from '../../../shared/lib/supabase';
import { MyReservationCard } from '../../reservations/components/MyReservationCard';

export function ProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const profile = useQuery({
    queryKey: ['my-profile'],
    queryFn: fetchProfile,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const [firstName, setFirstName] = useState<string | null>(null);
  const [lastName, setLastName] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [plate, setPlate] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [phoneFormOpen, setPhoneFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const shownFirst = firstName ?? profile.data?.firstName ?? '';
  const shownLast = lastName ?? profile.data?.lastName ?? '';
  const shownEmail = email ?? profile.data?.email ?? '';
  const shownPlate = plate ?? profile.data?.vehiclePlate ?? '';
  const savedPhone = profile.data?.phoneE164 ?? '';
  const shownPhone = phone ?? savedPhone;
  const missingPhone = Boolean(profile.data) && !savedPhone;

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['my-profile'] });
    await queryClient.invalidateQueries({ queryKey: ['my-dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['queue-contact-flags'] });
  };

  const saveName = useMutation({
    mutationFn: () => updateProfileName(shownFirst, shownLast),
    onSuccess: refresh,
  });
  const savePlate = useMutation({
    mutationFn: () => updateProfilePlate(normalizePlateInput(shownPlate)),
    onSuccess: refresh,
  });
  const savePhone = useMutation({
    mutationFn: () => updateProfilePhone(normalizeGeorgianPhone(shownPhone) ?? shownPhone),
    onSuccess: async () => {
      setPhone(null);
      setPhoneFormOpen(false);
      await refresh();
    },
  });

  async function handleName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nameError = validateName(shownFirst) ?? validateName(shownLast);
    if (nameError) {
      setError(nameError);
      return;
    }
    setError(null);
    try {
      await saveName.mutateAsync();
      setMessage('სახელი და გვარი განახლდა.');
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function handleEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const emailError = validateEmail(shownEmail);
    if (emailError) {
      setError(emailError);
      return;
    }
    setError(null);
    try {
      await changeEmail(shownEmail);
      await refresh();
      setMessage('ელფოსტა შეიცვალა.');
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function handlePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const passwordError = validatePassword(nextPassword);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    setError(null);
    try {
      await changePassword(currentPassword, nextPassword);
      setCurrentPassword('');
      setNextPassword('');
      setMessage('პაროლი შეიცვალა.');
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function handlePlate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const plateError = validatePlate(shownPlate);
    if (plateError) {
      setError(plateError);
      return;
    }
    setError(null);
    try {
      await savePlate.mutateAsync();
      setMessage('ავტომობილის ნომერი განახლდა.');
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function handlePhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phoneError = validateGeorgianPhone(shownPhone);
    if (phoneError) {
      setError(phoneError);
      return;
    }
    setError(null);
    try {
      await savePhone.mutateAsync();
      setMessage('ტელეფონის ნომერი შენახულია.');
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function leave(allDevices: boolean) {
    setError(null);
    try {
      await signOutDriver(allDevices);
      queryClient.clear();
      navigate('/login', { replace: true });
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  async function removeAccount() {
    const confirmed = window.confirm('ანგარიში წაიშლება. გსურთ გაგრძელება?');
    if (!confirmed) return;
    setError(null);
    try {
      await requestAccountDeletion();
      await supabase.auth.signOut({ scope: 'local' });
      queryClient.clear();
      navigate('/register', { replace: true });
    } catch (caught) {
      setError(messageFromError(caught));
    }
  }

  return (
    <main className="app-shell with-nav">
      <Header />
      <AppNav />
      <h2>პროფილი</h2>
      <MyReservationCard />
      {profile.isLoading ? <p className="loading-state">იტვირთება...</p> : null}
      {profile.error ? (
        <p className="form-error" role="alert">
          {messageFromError(profile.error)}
        </p>
      ) : null}

      {profile.data ? (
        <section className="profile-card">
          <p>
            {profile.data.firstName} {profile.data.lastName}
          </p>
          <p>{profile.data.email}</p>
          <p>ავტომობილი: {profile.data.vehiclePlate || 'არ არის მითითებული'}</p>
          <p>ტელეფონი: {profile.data.phoneE164 || 'არ არის დამატებული'}</p>
          <p>ელფოსტა გამოიყენება მხოლოდ შესვლისთვის.</p>
          {!profile.data.profileComplete ? (
            <p className="banner" role="status">
              შეავსეთ სახელი, გვარი და ავტომობილის ნომერი, სანამ რიგში ჩადგებით.
            </p>
          ) : null}
        </section>
      ) : null}

      {profile.data ? (
        <section className="profile-card contact-section" aria-labelledby="contact-heading">
          <h3 id="contact-heading">საკონტაქტო ინფორმაცია</h3>
          {missingPhone ? (
            <p className="banner phone-missing-banner" role="status">
              გთხოვთ, დაამატოთ ტელეფონის ნომერი
            </p>
          ) : null}
          <p className="privacy-note">
            თქვენი საკონტაქტო ნომერი ხელმისაწვდომი იქნება დამტკიცებული მომხმარებლებისთვის, სანამ აქტიურად
            ელოდებით ან იტენებით.
          </p>
          {missingPhone && !phoneFormOpen ? (
            <Button type="button" onClick={() => setPhoneFormOpen(true)}>
              ტელეფონის ნომრის დამატება
            </Button>
          ) : null}
          {!missingPhone || phoneFormOpen ? (
            <form className="join-form" onSubmit={(event) => void handlePhone(event)}>
              <label className="field" htmlFor="profile-phone">
                <span>ტელეფონის ნომერი</span>
                <span className="phone-input">
                  <span className="phone-prefix" aria-hidden="true">
                    +995
                  </span>
                  <input
                    id="profile-phone"
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    value={shownPhone}
                    onChange={(event) => setPhone(event.target.value)}
                    placeholder="5XX XX XX XX"
                    maxLength={20}
                    required
                  />
                </span>
              </label>
              <Button type="submit" disabled={savePhone.isPending}>
                {missingPhone ? 'ტელეფონის ნომრის შენახვა' : 'ტელეფონის ნომრის განახლება'}
              </Button>
            </form>
          ) : null}
        </section>
      ) : null}

      <form className="join-form" onSubmit={(event) => void handleName(event)}>
        <TextField
          id="profile-first-name"
          label="სახელი"
          name="firstName"
          autoComplete="given-name"
          value={shownFirst}
          onChange={(event) => setFirstName(event.target.value)}
          maxLength={40}
          required
        />
        <TextField
          id="profile-last-name"
          label="გვარი"
          name="lastName"
          autoComplete="family-name"
          value={shownLast}
          onChange={(event) => setLastName(event.target.value)}
          maxLength={40}
          required
        />
        <Button type="submit" disabled={saveName.isPending}>
          სახელის შენახვა
        </Button>
      </form>

      <form className="join-form" onSubmit={(event) => void handleEmail(event)}>
        <TextField
          id="profile-email"
          label="ელფოსტა"
          name="email"
          type="email"
          autoComplete="email"
          value={shownEmail}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <Button type="submit">ელფოსტის შეცვლა</Button>
      </form>

      <form className="join-form" onSubmit={(event) => void handlePassword(event)}>
        <PasswordField
          id="profile-current-password"
          label="მიმდინარე პაროლი"
          name="currentPassword"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
        />
        <PasswordField
          id="profile-next-password"
          label="ახალი პაროლი"
          name="newPassword"
          autoComplete="new-password"
          value={nextPassword}
          onChange={(event) => setNextPassword(event.target.value)}
          minLength={8}
          required
        />
        <Button type="submit">პაროლის შეცვლა</Button>
      </form>

      <form className="join-form" onSubmit={(event) => void handlePlate(event)}>
        <TextField
          id="profile-plate"
          label="ავტომობილის ნომერი"
          name="vehiclePlate"
          autoComplete="off"
          value={shownPlate}
          onChange={(event) => setPlate(event.target.value)}
          required
        />
        <Button type="submit" disabled={savePlate.isPending}>
          ნომრის შენახვა
        </Button>
      </form>

      {message ? <p className="session-note">{message}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="profile-actions">
        <Button variant="secondary" onClick={() => void leave(false)}>
          გასვლა
        </Button>
        <Button variant="secondary" onClick={() => void leave(true)}>
          გასვლა ყველა მოწყობილობიდან
        </Button>
        {profile.data?.isAdmin ? null : (
          <Button variant="danger" onClick={() => void removeAccount()}>
            ანგარიშის წაშლის მოთხოვნა
          </Button>
        )}
      </div>
    </main>
  );
}
