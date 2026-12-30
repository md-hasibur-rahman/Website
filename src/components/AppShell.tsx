import React from 'react';
import { FolderOpen, Images, Link2, LogOut, Moon, Settings, Sun, Upload } from 'lucide-react';
import { motion } from 'framer-motion';
import type { FileStats, NavSection } from '../lib/types';
import { formatBytes } from '../lib/format';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { FileForgeMark } from './SignInScreen';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }> }> = [
  { id: 'gallery', label: 'Gallery', icon: Images },
  { id: 'albums', label: 'Albums', icon: FolderOpen },
  { id: 'links', label: 'Links', icon: Link2 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function AppShell({
  activeNav,
  onNavigate,
  onOpenUpload,
  stats,
  children,
}: {
  activeNav: NavSection;
  onNavigate: (section: NavSection) => void;
  onOpenUpload: () => void;
  stats: FileStats | null;
  children: React.ReactNode;
}) {
  const { user, signOut } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <div className="min-h-screen w-full bg-[var(--ff-bg)] text-[var(--ff-text)] flex flex-col md:flex-row transition-colors duration-200">
      {/* Desktop Left Rail */}
      <aside className="hidden md:flex md:flex-col md:w-60 lg:w-64 shrink-0 border-r border-[var(--ff-border)] bg-[var(--ff-bg)] sticky top-0 h-screen px-4 py-6 justify-between">
        <div>
          <button
            type="button"
            onClick={() => onNavigate('gallery')}
            className="flex items-center gap-2.5 px-2.5 mb-8 text-left cursor-pointer"
          >
            <FileForgeMark className="w-7 h-7" />
            <span className="font-semibold text-[16px] tracking-tight whitespace-nowrap">
              FileForge
            </span>
          </button>

          <nav className="flex flex-col gap-1" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-[14px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'text-[var(--ff-text)]'
                      : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="desktop-nav-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      className="absolute inset-0 rounded-xl bg-[var(--ff-surface-2)] -z-10"
                    />
                  )}
                  <Icon className="w-[18px] h-[18px] shrink-0" strokeWidth={active ? 2 : 1.65} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={onOpenUpload}
            className="mt-6 w-full min-h-[42px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[14px] font-medium flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-4 h-4" strokeWidth={2} />
            <span>Upload files</span>
          </button>
        </div>

        <div className="pt-5 border-t border-[var(--ff-border)] space-y-4">
          {stats && (
            <div className="px-2 text-[12px] text-[var(--ff-muted)] flex items-center gap-1.5 tabular-nums">
              <span>{stats.totalFiles} files</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(stats.totalBytes)}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2.5 min-w-0">
              {user?.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Owner'}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover shrink-0 border border-[var(--ff-border)]"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[var(--ff-surface-2)] flex items-center justify-center text-[12px] font-semibold shrink-0">
                  {(user?.displayName || user?.email || 'O').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="text-[13px] font-medium truncate">
                  {user?.displayName || 'Owner'}
                </div>
                <div className="text-[11px] text-[var(--ff-muted)] truncate">
                  {user?.email}
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
              aria-label="Toggle color theme"
              className="flex-1 min-h-[36px] px-3 rounded-lg border border-[var(--ff-border)] text-[12px] text-[var(--ff-muted)] hover:text-[var(--ff-text)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              {resolvedTheme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{resolvedTheme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              className="min-h-[36px] min-w-[36px] rounded-lg border border-[var(--ff-border)] text-[var(--ff-muted)] hover:text-[var(--ff-text)] flex items-center justify-center transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Top Header (≤ 52px to stay well under 15% sticky cap with bottom nav) */}
      <header className="md:hidden sticky top-0 z-30 h-[52px] px-4 flex items-center justify-between bg-[var(--ff-bg)]/90 backdrop-blur-md border-b border-[var(--ff-border)]">
        <button
          type="button"
          onClick={() => onNavigate('gallery')}
          className="flex items-center gap-2 cursor-pointer"
        >
          <FileForgeMark className="w-6 h-6" />
          <span className="font-semibold text-[15px] tracking-tight whitespace-nowrap">
            FileForge
          </span>
        </button>
        <button
          type="button"
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle color theme"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[var(--ff-muted)] hover:text-[var(--ff-text)] cursor-pointer"
        >
          {resolvedTheme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0 pb-24 md:pb-10">
        {children}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (56px height) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[var(--ff-bg)]/92 backdrop-blur-md border-t border-[var(--ff-border)] pb-safe"
      >
        <div className="grid grid-cols-4 h-[56px] items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  active ? 'text-[var(--ff-text)]' : 'text-[var(--ff-muted)]'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={active ? 2.1 : 1.65} />
                <span className="text-[10px] font-medium tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
