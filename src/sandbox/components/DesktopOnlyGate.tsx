import { useState } from 'react';
import { ArrowLeft, Check, Copy, Monitor } from 'lucide-react';

export function isMobileSandboxDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isPhoneUa = /Android|webOS|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isTouchMac = navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua);
  const isCoarseNarrow =
    window.matchMedia?.('(pointer: coarse)').matches === true && window.innerWidth < 900;
  return isPhoneUa || isCoarseNarrow || (isTouchMac && window.innerWidth < 900) || window.innerWidth < 768;
}

interface DesktopOnlyGateProps {
  onContinue: () => void;
  starting?: boolean;
}

export function DesktopOnlyGate({ onContinue, starting = false }: DesktopOnlyGateProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyLink = async () => {
    const url = window.location.href;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      try {
        const input = document.createElement('textarea');
        input.value = url;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        ok = document.execCommand('copy');
        input.remove();
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <main
      className="flex min-h-screen w-full flex-col items-center justify-center px-5 py-10 text-[#1c1b18]"
      style={{
        background:
          'radial-gradient(900px 380px at 50% -10%, rgba(217, 95, 51, 0.08) 0%, transparent 70%), #faf9f6',
        fontFamily: 'var(--font-sans)',
      }}
    >
      <a
        href="/"
        className="mb-8 inline-flex items-center gap-2.5 font-serif text-[22px] font-medium tracking-[-0.02em] text-[#1c1b18] no-underline"
      >
        <img src="/icons/icon128.png" alt="" className="size-8 rounded-[8px]" />
        <span>Benchmate</span>
      </a>

      <section className="w-full max-w-[440px] rounded-2xl border border-[#e6e3dc] bg-white p-6 text-center shadow-[0_18px_48px_rgba(28,27,24,0.06)] sm:p-8">
        <div
          className="mx-auto mb-5 flex size-12 items-center justify-center rounded-2xl bg-[#fde8dc] text-[#b84821]"
          aria-hidden="true"
        >
          <Monitor className="size-6" strokeWidth={1.75} />
        </div>

        <h1 className="font-serif text-[28px] leading-[1.12] font-medium tracking-[-0.025em] text-[#1c1b18]">
          Open this simulation on a desktop
        </h1>

        <p className="mx-auto mt-3 max-w-[38ch] text-[14.5px] leading-[1.6] text-[#57534e]">
          The interactive Benchmate simulation mirrors a Chrome browser window with its side panel
          and study workspace. Please open this link on a desktop or laptop computer.
        </p>

        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
          <a
            href="/"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#1c1b18] px-5 text-[14px] font-medium text-[#faf9f6] no-underline transition-colors hover:bg-[#33312b]"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>Back to Benchmate</span>
          </a>

          <button
            type="button"
            onClick={() => {
              void handleCopyLink();
            }}
            className="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[#d6d2c9] bg-white px-5 text-[14px] font-medium text-[#1c1b18] transition-colors hover:bg-[#f3f1eb]"
          >
            {copied ? (
              <>
                <Check className="size-4 text-[#366844]" aria-hidden="true" />
                <span>Link copied</span>
              </>
            ) : (
              <>
                <Copy className="size-4" aria-hidden="true" />
                <span>Copy link</span>
              </>
            )}
          </button>
        </div>
      </section>

      <button
        type="button"
        disabled={starting}
        onClick={onContinue}
        className="mt-5 cursor-pointer border-0 bg-transparent px-3 py-1.5 text-[12.5px] font-medium text-[#78716c] underline-offset-4 transition-colors hover:text-[#1c1b18] hover:underline disabled:cursor-wait disabled:opacity-60"
      >
        {starting ? 'Starting simulation…' : 'Continue anyway'}
      </button>
    </main>
  );
}
