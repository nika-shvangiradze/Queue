# დატენვის რიგი

მერიის ერთი უფასო ელექტრომობილის დამტენის რიგის აპლიკაცია. აგებულია React, TypeScript, Vite და Supabase Cloud-ზე. მუდმივი მონაცემები ინახება დაშორებულ PostgreSQL ბაზაში.

## გარემოს ცვლადები

შექმენით `.env.local` ფაილი `.env.example`-ის მიხედვით.

| ცვლადი | სად გამოიყენება | აღწერა |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | ბრაუზერი და Netlify build | პროექტის API მისამართი |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | ბრაუზერი და Netlify build | მხოლოდ publishable გასაღები |
| `VITE_CAPTCHA_SITE_KEY` | ბრაუზერი, არასავალდებულო | Turnstile ან hCaptcha-ის საჯარო გასაღები |
| `VITE_CAPTCHA_PROVIDER` | ბრაუზერი, არასავალდებულო | `turnstile` ან `hcaptcha` |

Service role გასაღები, მონაცემთა ბაზის პაროლი და ადმინისტრატორის პაროლი არ უნდა მოხვდეს frontend კოდში ან Netlify-ის `VITE_` ცვლადებში.

`.env.local` არ უნდა დაემატოს Git-ს.

## ლოკალური გაშვება

```bash
npm install
npm run dev
```

აპლიკაცია იხსნება მისამართზე `http://127.0.0.1:5173`. ის იყენებს `.env.local`-ში მითითებულ Supabase Cloud პროექტს. ადმინისტრირება ხელმისაწვდომია `/admin` გვერდზე.

## მონაცემთა ბაზა

მიგრაციები ინახება `supabase/migrations` საქაღალდეში.

- `private.driver_profiles` და `private.queue_entries` ინახავს პირად ჩანაწერებს და Auth მომხმარებლის იდენტიფიკატორებს.
- `public.queue_public` არის გასუფთავებული საჯარო პროექცია სახელებით, სტატუსით და დროებით.
- რიგში ჩადგომა, დაწყება, დასრულება და გასვლა სრულდება RPC ფუნქციებით.
- დასრულებული, დატოვებული და ადმინისტრატორის მიერ ამოღებული ჩანაწერები ინახება 90 დღე. გაწმენდა ხდება `admin_purge_history` ფუნქციით.
- თვის ჯამური სტატისტიკა ინახება `private.charging_monthly_stats` ცხრილში დეტალური ჩანაწერების წაშლის შემდეგაც.
- წარმოების ელფოსტის კონფიგურაცია აღწერილია `docs/production-auth.md` ფაილში.

განვითარების seed მონაცემები, სატესტო მომხმარებლები და ნაგულისხმევი ადმინისტრატორის პაროლი production ბაზაში არ გადადის.

## ადმინისტრატორის წვდომა

Production ადმინისტრატორი იქმნება ხელით, ნაგულისხმევი პაროლის გარეშე.

1. Supabase Dashboard-ში შექმენით ელფოსტის მომხმარებელი ძლიერი პაროლით.
2. ამ მომხმარებლის `user_id` ჩაწერეთ `private.admin_users` ცხრილში SQL-ით, ან ერთხელ გაუშვით `npm run seed:admin` მხოლოდ მაშინ, თუ გარემოში მითითებულია `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAIL` და `ADMIN_PASSWORD`.
3. Service role გასაღები გამოიყენეთ მხოლოდ ამ ოპერატორის ნაბიჯისთვის და არ შეინახოთ frontend გარემოში.

ანონიმურ მომხმარებელს ადმინისტრატორის უფლებები არ აქვს. ადმინისტრატორის მოქმედებები იწერება აუდიტის ჟურნალში.

## Netlify

1. დააკავშირეთ რეპოზიტორია Netlify-თან.
2. Build command: `npm run build`
3. Publish directory: `dist`
4. დაამატეთ production environment variables:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_PUBLISHABLE_KEY`
   - სურვილის შემთხვევაში `VITE_CAPTCHA_SITE_KEY` და `VITE_CAPTCHA_PROVIDER`
5. `netlify.toml` და `public/_redirects` უზრუნველყოფს SPA მარშრუტიზაციას, მათ შორის `/admin` გვერდის პირდაპირ გახსნას.

Vite ცვლადები ჩაიწერება build-ის დროს, ამიტომ მათი შეცვლის შემდეგ საჭიროა ხელახალი deploy.

## CAPTCHA და ავთენტიფიკაციის უსაფრთხოება

ხელით შესასრულებელი ნაბიჯები Supabase Dashboard-ში:

1. Authentication → Providers: მძღოლებისთვის ჩართეთ Email და Confirm email. Anonymous Sign-Ins გამორთეთ მას შემდეგ, რაც ძველი ანონიმური აქტიური ჩანაწერები დასრულდება.
2. Authentication → URL Configuration: დაამატეთ Netlify საიტის მისამართი Site URL-ში და Redirect URLs-ში.
3. ჩართეთ CAPTCHA production-ზე: Authentication → Attack Protection, აირჩიეთ Turnstile ან hCaptcha და შეიყვანეთ საიდუმლო გასაღები. იგივე პროვაიდერის საჯარო site key ჩაწერეთ `VITE_CAPTCHA_SITE_KEY`-ში.
4. შეამოწმეთ anonymous sign-in rate limit და საჭიროების შემთხვევაში შეამცირეთ ბოროტად გამოყენების შესამცირებლად.
5. საჯარო email signup დატოვეთ ჩართული მძღოლების რეგისტრაციისთვის. ადმინისტრატორები კვლავ იქმნება ხელით.
6. ადმინისტრატორის ანგარიშისთვის გამოიყენეთ გრძელი უნიკალური პაროლი და არ გააზიაროთ იგი.

## შემოწმებები

```bash
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
```

ენდ-თუ-ენდ ტესტები იყენებს დაინსტალირებულ Google Chrome-ს. თუ Chrome არ არის, დააინსტალირეთ Playwright Chromium ბრძანებით `npx playwright install chromium` და `playwright.config.ts`-ში მოხსენით `channel: 'chrome'`.

ტესტები არ შლის არსებულ რიგის მონაცემებს. თუ დაშორებული რიგი ცარიელი არ არის, მუტაციის ტესტები ჩერდება.
