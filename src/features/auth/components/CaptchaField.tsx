import { useEffect, useRef, useState } from 'react';
import { captchaConfig, renderCaptcha } from '../captcha';

export function CaptchaField({ onToken }: { onToken: (token: string | undefined) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const enabled = captchaConfig() !== null;

  useEffect(() => {
    if (!enabled || !ref.current) return;
    void renderCaptcha(ref.current, onToken).catch(() => {
      setError('უსაფრთხოების შემოწმება ვერ ჩაიტვირთა.');
    });
  }, [enabled, onToken]);

  if (!enabled) return null;

  return (
    <>
      <div ref={ref} className="captcha-box" />
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}