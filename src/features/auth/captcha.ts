type CaptchaProvider = 'turnstile' | 'hcaptcha';

declare global {
  interface Window {
    turnstile?: {
      render: (
        element: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          'error-callback'?: () => void;
        },
      ) => string;
      reset: (id?: string) => void;
    };
    hcaptcha?: {
      render: (
        element: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
        },
      ) => string;
      reset: (id?: string) => void;
    };
  }
}

export function captchaConfig(): { siteKey: string; provider: CaptchaProvider } | null {
  const siteKey = import.meta.env.VITE_CAPTCHA_SITE_KEY?.trim();
  if (!siteKey) return null;
  const provider = import.meta.env.VITE_CAPTCHA_PROVIDER === 'hcaptcha' ? 'hcaptcha' : 'turnstile';
  return { siteKey, provider };
}

function loadScript(src: string, id: string): Promise<void> {
  const existing = document.getElementById(id);
  if (existing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('captcha'));
    document.head.appendChild(script);
  });
}

export async function renderCaptcha(
  element: HTMLElement,
  onToken: (token: string) => void,
): Promise<void> {
  const config = captchaConfig();
  if (!config) return;

  if (config.provider === 'hcaptcha') {
    await loadScript('https://js.hcaptcha.com/1/api.js?render=explicit', 'hcaptcha-script');
    window.hcaptcha?.render(element, {
      sitekey: config.siteKey,
      callback: onToken,
    });
    return;
  }

  await loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', 'turnstile-script');
  window.turnstile?.render(element, {
    sitekey: config.siteKey,
    callback: onToken,
  });
}
