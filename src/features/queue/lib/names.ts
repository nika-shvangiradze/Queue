export function normalizeNameInput(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function validateName(value: string): string | null {
  const normalized = normalizeNameInput(value);
  if (normalized.length < 1 || normalized.length > 40) {
    return 'სახელი და გვარი უნდა იყოს 1-დან 40 სიმბოლომდე.';
  }
  if (/\d/.test(normalized) || /[!@#$%^&*()_+=[\]{};:"\\|,.<>/?`~]/.test(normalized)) {
    return 'სახელში და გვარში გამოიყენეთ მხოლოდ ასოები.';
  }
  if (!/\p{L}/u.test(normalized)) {
    return 'სახელში და გვარში გამოიყენეთ მხოლოდ ასოები.';
  }
  return null;
}
