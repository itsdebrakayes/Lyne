import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import markUrl from './assets/dk-brace-pixel.svg';

export function DkMark({ className = 'h-7 w-auto' }: { className?: string }) {
  return <img src={markUrl} alt="" aria-hidden="true" className={className} draggable={false} />;
}

export function DkWordmark({ sub }: { sub?: string }) {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <DkMark className="h-7 w-auto shrink-0" />
      <div className="min-w-0 leading-tight">
        <div className="font-display font-semibold text-[15px] text-white tracking-tight whitespace-nowrap">DKS Technologies</div>
        {sub ? <div className="text-[11.5px] text-[color:var(--dk-text-3)] truncate">{sub}</div> : null}
      </div>
    </div>
  );
}

export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

type Tone = 'pass' | 'fail' | 'warn' | 'neutral' | 'violet' | 'dusk';
const TONES: Record<Tone, string> = {
  pass: 'text-[color:var(--dk-pass)] bg-[color:var(--dk-pass-bg)] border-[rgba(61,220,151,0.25)]',
  fail: 'text-[color:var(--dk-fail)] bg-[color:var(--dk-fail-bg)] border-[rgba(255,107,125,0.25)]',
  warn: 'text-[color:var(--dk-warn)] bg-[rgba(255,197,107,0.1)] border-[rgba(255,197,107,0.25)]',
  neutral: 'text-[color:var(--dk-text-2)] bg-white/[0.04] border-white/10',
  violet: 'text-[#d4bcff] bg-[rgba(138,79,208,0.14)] border-[rgba(138,79,208,0.35)]',
  dusk: 'text-[#b7c0ff] bg-[rgba(74,91,224,0.14)] border-[rgba(74,91,224,0.35)]',
};

export function Pill({ tone = 'neutral', children, className = '' }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

/** Accessible modal (focus trap, Escape, labelled) in the DKS style. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          className={`dkt fixed left-1/2 top-1/2 z-[81] w-[calc(100vw-2rem)] ${wide ? 'max-w-2xl' : 'max-w-lg'} max-h-[calc(100dvh-2rem)] overflow-y-auto dkt-scroll -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-white/10 bg-[#12131b] p-6 shadow-2xl data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95`}
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <DialogPrimitive.Title className="font-display text-lg font-semibold text-white">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1.5 text-sm text-[color:var(--dk-text-2)]">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close className="dkt-btn dkt-btn-ghost !min-h-0 !p-1.5 -mr-1.5 -mt-1" aria-label="Close">
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="mt-5">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
