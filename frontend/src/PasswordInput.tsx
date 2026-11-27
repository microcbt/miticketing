import { useId, useState, type InputHTMLAttributes } from 'react';
import './auth.css';

export const passwordInputType = (visible: boolean) => visible ? 'text' : 'password';

export function PasswordInput({ label = 'Password', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label?: string }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return <div className="password-field">
    <label className="label-text" htmlFor={props.id || id}>{label}</label>
    <div className="password-control">
      <input {...props} id={props.id || id} type={passwordInputType(visible)} />
      <button type="button" className="password-toggle" disabled={props.disabled} aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`} aria-pressed={visible} aria-controls={props.id || id} onClick={() => setVisible(value => !value)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>
  </div>;
}
