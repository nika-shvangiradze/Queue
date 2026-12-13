import { captchaConfig } from '../captcha';
import { setRememberMe, supabase } from '../../../shared/lib/supabase';

export async function registerDriver(input: {
  firstName: string;
  lastName: string;
  vehiclePlate: string;
  email: string;
  phone: string;
  password: string;
  captchaToken?: string;
}): Promise<void> {
  const { error: validationError } = await supabase.rpc('validate_registration_input', {
    p_first_name: input.firstName,
    p_last_name: input.lastName,
    p_vehicle_plate: input.vehiclePlate,
    p_email: input.email,
    p_phone: input.phone,
  });
  if (validationError) throw validationError;

  setRememberMe(true);
  const email = input.email.trim().toLowerCase();
  const { data, error } = await supabase.auth.signUp({
    email,
    password: input.password,
    options: {
      captchaToken: input.captchaToken,
      data: {
        first_name: input.firstName,
        last_name: input.lastName,
        vehicle_plate: input.vehiclePlate,
        phone: input.phone,
      },
    },
  });
  if (error) throw error;
  if (data.user && (data.user.identities?.length ?? 0) === 0 && !data.session) {
    throw new Error('EMAIL_TAKEN');
  }
  if (data.session) return;

  const signedIn = await supabase.auth.signInWithPassword({
    email,
    password: input.password,
    options: captchaConfig() ? { captchaToken: input.captchaToken } : undefined,
  });
  if (signedIn.error) throw signedIn.error;
  if (!signedIn.data.session) throw new Error('NOT_AUTHENTICATED');
}

export async function signInDriver(input: {
  email: string;
  password: string;
  remember: boolean;
  captchaToken?: string;
}): Promise<void> {
  setRememberMe(input.remember);
  const { error } = await supabase.auth.signInWithPassword({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: captchaConfig() ? { captchaToken: input.captchaToken } : undefined,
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
  const { error } = await supabase.rpc('update_my_email', {
    p_email: email.trim().toLowerCase(),
  });
  if (error) throw error;
}

export async function signOutDriver(allDevices = false): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: allDevices ? 'global' : 'local' });
  if (error) throw error;
}
