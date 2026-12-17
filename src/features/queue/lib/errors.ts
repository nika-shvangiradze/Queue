const messages: Record<string, string> = {
  INVALID_NAME: 'შეიყვანეთ სწორი სახელი და გვარი.',
  INVALID_PLATE: 'შეიყვანეთ სწორი ავტომობილის ნომერი.',
  INVALID_EMAIL: 'შეიყვანეთ სწორი ელფოსტის მისამართი.',
  INVALID_PHONE: 'შეიყვანეთ სწორი ქართული მობილურის ნომერი.',
  INVALID_MONTH: 'აირჩიეთ სწორი თვე.',
  PLATE_TAKEN: 'ეს ავტომობილის ნომერი უკვე რეგისტრირებულია.',
  PLATE_CHANGE_BLOCKED: 'ნომრის შეცვლა შეუძლებელია, სანამ რიგში დგახართ ან იტენებით.',
  ADMIN_ACCOUNT_DELETE_BLOCKED: 'ანგარიშის წაშლამდე ამოიღეთ მომხმარებელი რიგიდან ან გაათავისუფლეთ დამტენი.',
  ACCOUNT_DELETE_BLOCKED: 'ანგარიშის წაშლამდე დატოვეთ რიგი ან დაასრულეთ დატენვა.',
  ACCOUNT_DELETION_PENDING: 'ანგარიშის წაშლა უკვე მოთხოვნილია.',
  REGISTERED_ACCOUNT_REQUIRED: 'ამ მოქმედებისთვის შედით ანგარიშით.',
  EMAIL_TAKEN: 'ეს ელფოსტა უკვე რეგისტრირებულია.',
  PROFILE_REQUIRED: 'ანგარიშის პროფილი ვერ მოიძებნა.',
  NOT_AUTHENTICATED: 'სესია ვერ დადასტურდა. შედით თავიდან.',
  NOT_YOUR_TURN: 'დატენვის დაწყება მხოლოდ რიგის პირველ მძღოლს შეუძლია.',
  CHARGER_BUSY: 'დამტენი უკვე დაკავებულია.',
  INVALID_DURATION: 'აირჩიეთ დატენვის სავარაუდო ხანგრძლივობა 15 წუთიდან 18 საათამდე.',
  INVALID_DEPARTURE: 'გაყვანის დრო უნდა იყოს მინიმუმ ერთი წუთით გვიან.',
  DEPARTURE_TOO_FAR: 'გაყვანის დრო 18 საათზე მეტით არ უნდა იყოს დაშორებული.',
  NOT_CHARGING: 'აქტიური დატენვა ვერ მოიძებნა.',
  NOT_IN_QUEUE: 'თქვენ რიგში არ ხართ.',
  RATE_LIMITED: 'ძალიან ბევრი მოთხოვნა გაიგზავნა. ცოტა ხანში სცადეთ თავიდან.',
  FORBIDDEN: 'ამ მოქმედების უფლება არ გაქვთ.',
  ENTRY_NOT_FOUND: 'ჩანაწერი ვერ მოიძებნა.',
  ACCOUNT_PENDING: 'თქვენი ანგარიში წარმატებით შეიქმნა. რიგში ჩასადგომად საჭიროა ადმინისტრატორის დასტური.',
  ACCOUNT_REJECTED: 'თქვენი რეგისტრაცია უარყოფილია. რიგში ჩადგომა და დატენვა შეუძლებელია.',
  ACCOUNT_SUSPENDED: 'თქვენი ანგარიში შეჩერებულია. ახალი დატენვა შეუძლებელია, სანამ ადმინისტრატორი ანგარიშს არ აღადგენს.',
  PROFILE_INCOMPLETE: 'რიგში ჩასადგომად შეავსეთ სახელი, გვარი და ავტომობილის ნომერი პროფილში.',
  REASON_REQUIRED: 'მიუთითეთ მოქმედების მიზეზი, მინიმუმ 3 სიმბოლო.',
  ADMIN_SELF_ACTION: 'საკუთარი ადმინისტრატორის ანგარიშის სტატუსის შეცვლა შეუძლებელია.',
  ADMIN_ACCOUNT_PROTECTED: 'ადმინისტრატორის ანგარიში დაცულია.',
  INVALID_STATUS: 'ანგარიშის სტატუსი ვერ შეიცვალა.',
  INVALID_QUEUE_POSITION: 'მიუთითეთ სწორი რიგის პოზიცია.',
  QUEUE_STALE: 'რიგი შეიცვალა. განაახლეთ მონაცემები და სცადეთ თავიდან.',
  CONFIG: 'აპლიკაციის კონფიგურაცია არასრულია.',
  RESERVATION_OVERLAP: 'არჩეული დრო ემთხვევა არსებულ ჯავშანს.',
  RESERVATION_TOO_LONG: 'დატენვის ხანგრძლივობა მაქსიმუმ 9 საათია.',
  RESERVATION_TOO_FAR: 'ჯავშანი შეიძლება გაკეთდეს მხოლოდ მიმდინარე პერიოდში.',
  RESERVATION_TOO_SOON: 'ჯავშნის გაკეთება შესაძლებელია მინიმუმ 48 საათით ადრე.',
  RESERVATION_OUTSIDE_CYCLE: 'ჯავშანი შეიძლება გაკეთდეს მხოლოდ მიმდინარე პერიოდში.',
  RESERVATION_BEYOND_CYCLE: 'ჯავშანი მიმდინარე პერიოდის დასრულების შემდეგ ვერ გაგრძელდება.',
  RESERVATION_CYCLE_CLOSED: 'მიმდინარე პერიოდში ახალი ჯავშნის გაკეთება აღარ არის შესაძლებელი.',
  RESERVATION_IN_PAST: 'წარსული დროის დაჯავშნა შეუძლებელია.',
  RESERVATION_INVALID_RANGE: 'დასრულების დრო უნდა იყოს დაწყების შემდეგ.',
  RESERVATION_COOLDOWN: 'ახალი ჯავშანი შესაძლებელია წინა ჯავშნის დაწყებიდან 14 დღის შემდეგ.',
  RESERVATION_ACTIVE_EXISTS: 'თქვენ უკვე გაქვთ აქტიური ჯავშანი.',
  RESERVATION_CONFLICTS_CHARGING: 'არჩეული დრო ემთხვევა მიმდინარე დატენვის დაგეგმილ დასრულებას.',
  RESERVATION_NOT_FOUND: 'ჯავშანი ვერ მოიძებნა.',
  RESERVATION_NOT_CLAIMABLE: 'ამ ჯავშნის დაწყება ახლა შეუძლებელია.',
  RESERVATION_WINDOW_ACTIVE: 'დამტენი ამ დროს დაჯავშნილია.',
  RESERVATION_LIMITS_DEPARTURE: 'დატენვის დრო შეზღუდულია მომდევნო ჯავშნის გამო.',
  LOCAL_BACKEND_REQUIRED: 'ლოკალური განვითარება მუშაობს მხოლოდ ადგილობრივ ბაზასთან.',
};

export function messageFromError(error: unknown): string {
  const raw =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error ?? '');
  const lower = raw.toLowerCase();

  for (const [code, message] of Object.entries(messages)) {
    if (raw.includes(code)) {
      return message;
    }
  }

  if (lower.includes('captcha')) {
    return 'უსაფრთხოების შემოწმება ვერ დასრულდა. სცადეთ თავიდან.';
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return 'ელფოსტა ან პაროლი არასწორია.';
  }
  if (lower.includes('already registered') || lower.includes('user already exists')) {
    return 'ეს ელფოსტა უკვე რეგისტრირებულია.';
  }
  if (lower.includes('password') && (lower.includes('least') || lower.includes('short') || lower.includes('weak'))) {
    return 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('over_email_send_rate_limit')) {
    return 'ძალიან ბევრი მოთხოვნა გაიგზავნა. ცოტა ხანში სცადეთ თავიდან.';
  }
  if (lower.includes('database error saving new user') || lower.includes('plate_taken')) {
    return 'რეგისტრაცია ვერ დასრულდა. შეამოწმეთ მონაცემები ან გამოიყენეთ სხვა ნომერი.';
  }
  if (lower.includes('anonymous')) {
    return 'ამ მოქმედებისთვის შედით ანგარიშით.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'კავშირი ვერ დამყარდა. შეამოწმეთ ინტერნეტი და სცადეთ თავიდან.';
  }
  return 'მოქმედება ვერ შესრულდა. სცადეთ თავიდან.';
}

export function validateEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (email.length < 5 || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return 'შეიყვანეთ სწორი ელფოსტის მისამართი.';
  }
  return null;
}

export function validatePassword(value: string): string | null {
  if (value.length < 8) {
    return 'პაროლი უნდა იყოს მინიმუმ 8 სიმბოლო.';
  }
  if (value.length > 72) {
    return 'პაროლი ძალიან გრძელია.';
  }
  return null;
}

export function normalizePlateInput(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function validatePlate(value: string): string | null {
  const plate = normalizePlateInput(value);
  if (!/^[A-Z0-9]{4,12}$/.test(plate) || !/[A-Z]/.test(plate) || !/[0-9]/.test(plate)) {
    return 'შეიყვანეთ სწორი ავტომობილის ნომერი.';
  }
  return null;
}
