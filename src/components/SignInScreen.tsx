import { motion } from 'framer-motion';
import { ArrowRight, Moon, Sun } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

export function FileForgeMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="32"
        height="32"
        rx="9"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M11 11.5H25M11 18H21M11 24.5V11.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="24" r="2" fill="currentColor" />
    </svg>
  );
}

export function SignInScreen() {
  const { signIn, authError } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <div className="min-h-screen w-full bg-[var(--ff-bg)] text-[var(--ff-text)] flex flex-col justify-between px-6 py-8 transition-colors duration-200">
      <div className="w-full max-w-6xl mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <FileForgeMark className="w-7 h-7" />
          <span className="font-semibold text-[16px] tracking-tight whitespace-nowrap shrink-0">
            FileForge
          </span>
        </div>
        <button
          type="button"
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle theme"
          className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center border border-[var(--ff-border)] text-[var(--ff-muted)] hover:text-[var(--ff-text)] transition-colors cursor-pointer"
        >
          {resolvedTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      <motion.main
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-lg mx-auto flex flex-col items-start py-12"
      >
        <p className="text-[13px] text-[var(--ff-muted)] mb-4">Private personal vault</p>
        <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight leading-[1.08] mb-5">
          One quiet gallery for every file you own.
        </h1>
        <p className="text-[15px] leading-relaxed text-[var(--ff-muted)] mb-9 max-w-md">
          Store across Local Vault, GitHub, and Telegram. Inspect APKs, archives, and media
          independently. Share with custom password-protected links and a shared REST API.
        </p>

        {authError && (
          <div
            role="alert"
            className="w-full mb-5 px-4 py-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-500 dark:text-rose-400 text-[13px]"
          >
            {authError}
          </div>
        )}

        <button
          type="button"
          onClick={() => void signIn()}
          className="group inline-flex items-center justify-center gap-3 min-h-[48px] px-6 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[14px] font-medium hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
        >
          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M21.35 11.1H12v2.9h5.35c-.25 1.5-1.75 4.4-5.35 4.4-3.2 0-5.85-2.65-5.85-5.9S8.8 6.6 12 6.6c1.85 0 3.05.8 3.75 1.45l2.55-2.45C16.65 4.05 14.55 3.1 12 3.1 7.05 3.1 3.1 7.05 3.1 12s3.95 8.9 8.9 8.9c5.15 0 8.55-3.6 8.55-8.7 0-.6-.05-1-.2-1.1Z"
            />
          </svg>
          <span>Continue with Google</span>
          <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
        </button>

        <div className="mt-10 pt-6 border-t border-[var(--ff-border)] w-full flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--ff-muted)]">
          <span>Owner-only access</span>
          <span aria-hidden="true">·</span>
          <span>Encrypted provider vault</span>
          <span aria-hidden="true">·</span>
          <span>REST API /api/v1</span>
        </div>
      </motion.main>

      <div className="w-full max-w-6xl mx-auto text-[12px] text-[var(--ff-muted)]">
        FileForge · Personal Ecosystem
      </div>
    </div>
  );
}
