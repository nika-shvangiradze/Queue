import { captchaConfig } from '../captcha';
import { setRememberMe, supabase } from '../../../shared/lib/supabase';

function redirectTo(path: string): string {
  return `${window.location.origin}${path}`;
}

export async function registerDriver(input: {
  firstName: string;
  lastName: string;
  vehiclePlate: string;
  email: string;
  password: string;
  captchaToken?: string;
}): Promise<{ needsVerification: boolean }> {
  const { error: validationError } = await supabase.rpc('validate_registration_input', {
    p_first_name: input.firstName,
    p_last_name: input.lastName,
    p_vehicle_plate: input.vehiclePlate,
    p_email: input.email,
  });
  if (validationError) throw validationError;

  setRememberMe(true);
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      emailRedirectTo: redirectTo('/auth/callback'),
      captchaToken: input.captchaToken,
      data: {
        first_name: input.firstName,
        last_name: input.lastName,
        vehicle_plate: input.vehiclePlate,
      },
    },
  });
  if (error) throw error;
  const needsVerification = !data.session || !data.user?.email_confirmed_at;
  if (data.session && needsVerification) {
    await supabase.auth.signOut({ scope: 'local' });
  }
  return { needsVerification };
}

export async function signInDriver(input: {
  email: string;
  password: string;
  remember: boolean;
  captchaToken?: string;
}): Promise<void> {
  setRememberMe(input.remember);
  const { data, error } = await supabase.auth.signInWithPassword({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: captchaConfig() ? { captchaToken: input.captchaToken } : undefined,
  });
  if (error) throw error;
  if (data.user && !data.user.email_confirmed_at) {
    await supabase.auth.signOut({ scope: 'local' });
    throw new Error('EMAIL_NOT_CONFIRMED');
  }
}

export async function requestPasswordReset(email: string, captchaToken?: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: redirectTo('/reset-password'),
    captchaToken,
  });
  if (error) throw error;
}

export async function updatePassword(password: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

export async function changePassword(currentPassword: string, nextPassword: string): Promise<void> {
  const { data } = await supabase.auth.getUser();
  const email = data.user?.email;
  if (!email) throw new Error('NOT_AUTHENTICATED');
  const { error: signError } = await supabase.auth.signInWithPassword({
    email,
    password: currentPassword,
  });
  if (signError) throw signError;
  await updatePassword(nextPassword);
}

export async function changeEmail(email: string): Promise<void> {
  const { error } = await supabase.auth.updateUser(
    { email: email.trim().toLowerCase() },
    { emailRedirectTo: redirectTo('/auth/callback') },
  );
  if (error) throw error;
}

export async function signOutDriver(allDevices = false): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: allDevices ? 'global' : 'local' });
  if (error) throw error;
}

export async function resendVerification(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: { emailRedirectTo: redirectTo('/auth/callback') },
  });
  if (error) throw error;
}
