import { useState, type InputHTMLAttributes } from 'react';

type PasswordFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label: string;
  id: string;
};

export function PasswordField({ label, id, ...props }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="password-wrap">
        <input id={id} type={visible ? 'text' : 'password'} {...props} />
        <button
          type="button"
          className="password-toggle"
          onClick={() => setVisible((value) => !value)}
          aria-pressed={visible}
          aria-controls={id}
          aria-label={visible ? 'პაროლის დამალვა' : 'პაროლის ჩვენება'}
        >
          {visible ? 'დამალვა' : 'ჩვენება'}
        </button>
      </span>
    </div>
  );
}
