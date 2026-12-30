import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  HardDrive,
  KeyRound,
  LogOut,
  Plus,
  Send,
  Shield,
  SlidersHorizontal,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import type {
  AlbumItem,
  ApiClientItem,
  AuditLogItem,
  DefaultProviderSetting,
  ProviderAccount,
  ProviderStatus,
  ThemeMode,
  UserSettings,
} from '../lib/types';
import {
  connectStorageProvider,
  createApiToken,
  deleteApiApp,
  disconnectStorageAccount,
  fetchGitHubOAuthUrl,
  fetchGitHubRepos,
  getSettings,
  getStorageProviders,
  listApiApps,
  listAuditLogs,
  registerApiApp,
  revokeApiToken,
  sendMtprotoCode,
  sendTelegramNotification,
  testTelegramBot,
  updateSettings,
  updateStorageAccount,
  verifyMtprotoCode,
  verifyMtprotoPassword,
} from '../lib/api';
import { copyToClipboard, formatRelativeDate } from '../lib/format';
import { useTheme } from '../contexts/ThemeContext';
import { useAuth } from '../contexts/AuthContext';

type SettingsTab = 'appearance' | 'storage' | 'uploads' | 'security' | 'account';

export function SettingsView({
  albums,
  onSettingsChanged,
  onNotify,
}: {
  albums: AlbumItem[];
  onSettingsChanged: (s: UserSettings) => void;
  onNotify: (msg: string) => void;
}) {
  const { theme, reducedMotion, setTheme, setReducedMotion } = useTheme();
  const { user, signOut } = useAuth();
  const [tab, setTab] = useState<SettingsTab>('storage');

  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [envFlags, setEnvFlags] = useState({
    githubOAuthConfigured: false,
    telegramMtprotoCredsConfigured: false,
  });

  // GitHub PAT form
  const [ghPat, setGhPat] = useState('');
  const [ghRepos, setGhRepos] = useState<Array<{ fullName: string; defaultBranch: string; private: boolean }>>([]);
  const [ghBusy, setGhBusy] = useState(false);

  // GitHub OAuth popup state
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  // Telegram Bot form
  const [botToken, setBotToken] = useState('');
  const [botChatId, setBotChatId] = useState('');
  const [botBusy, setBotBusy] = useState(false);

  // Telegram MTProto 3-step setup wizard
  const [mtApiId, setMtApiId] = useState('');
  const [mtApiHash, setMtApiHash] = useState('');
  const [mtPhone, setMtPhone] = useState('');
  const [mtCode, setMtCode] = useState('');
  const [mtPassword, setMtPassword] = useState('');
  const [mtStep, setMtStep] = useState<'phone' | 'code' | '2fa'>('phone');
  const [mtBusy, setMtBusy] = useState(false);
  const [mtError, setMtError] = useState<string | null>(null);
  const [mtInfo, setMtInfo] = useState<string | null>(null);

  // Advanced routing disclosure (collapsed by default)
  const [showAdvancedRouting, setShowAdvancedRouting] = useState(false);

  // External API Apps & Tokens
  const [apps, setApps] = useState<ApiClientItem[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [appName, setAppName] = useState('');
  const [appPlatform, setAppPlatform] = useState<ApiClientItem['platform']>('android');
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [sRes, pRes, aRes, lRes] = await Promise.all([
        getSettings(),
        getStorageProviders(),
        listApiApps(),
        listAuditLogs(),
      ]);
      setSettings(sRes.settings);
      setProviders(pRes.providers);
      setAccounts(pRes.accounts);
      setEnvFlags(pRes.env);
      setApps(aRes.apps);
      setLogs(lRes.logs);
      const botAcc = pRes.accounts.find((a) => a.providerId === 'telegram_bot');
      if (botAcc?.config['defaultChatId']) {
        setBotChatId(String(botAcc.config['defaultChatId']));
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load settings');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  // GitHub OAuth postMessage listener (strict exact same origin!)
  useEffect(() => {
    const stopPoll = () => {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPoll();
        popupRef.current = null;
        setOauthConnecting(false);
        onNotify('GitHub OAuth connected');
        void loadAll();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPoll();
        popupRef.current = null;
        setOauthConnecting(false);
        onNotify(event.data.error || 'GitHub OAuth failed');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPoll();
    };
  }, []);

  const handleGitHubOAuth = async () => {
    setOauthConnecting(true);
    try {
      const { url } = await fetchGitHubOAuthUrl();
      const popup = window.open(url, 'github_oauth_popup', 'width=600,height=700');
      if (!popup) {
        setOauthConnecting(false);
        onNotify('Please allow popups for this site to connect GitHub.');
        return;
      }
      popupRef.current = popup;
      pollRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        if (pollRef.current !== null) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
        popupRef.current = null;
        setOauthConnecting(false);
        void loadAll();
      }, 600);
    } catch (err) {
      setOauthConnecting(false);
      onNotify(err instanceof Error ? err.message : 'GitHub OAuth unavailable');
    }
  };

  const handleSaveSettings = async (patch: Partial<UserSettings>) => {
    try {
      const { settings: updated } = await updateSettings(patch);
      setSettings(updated);
      onSettingsChanged(updated);
      onNotify('Preferences saved');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save preferences');
    }
  };

  const handleConnectPat = async () => {
    if (!ghPat.trim()) return;
    setGhBusy(true);
    try {
      await connectStorageProvider({ providerId: 'github_pat', secret: ghPat.trim() });
      setGhPat('');
      await loadAll();
      const { repos } = await fetchGitHubRepos('pat');
      setGhRepos(repos);
      onNotify('GitHub Personal Access Token verified and encrypted');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PAT verification failed');
    } finally {
      setGhBusy(false);
    }
  };

  const handleLoadRepos = async (mode: 'oauth' | 'pat') => {
    setGhBusy(true);
    try {
      const { repos } = await fetchGitHubRepos(mode);
      setGhRepos(repos);
      onNotify(`Loaded ${repos.length} repositories`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to fetch repositories');
    } finally {
      setGhBusy(false);
    }
  };

  const handleSelectRepo = async (accountId: string, fullName: string, defaultBranch: string) => {
    try {
      await updateStorageAccount(accountId, {
        config: { repo: fullName, branch: defaultBranch },
      });
      await loadAll();
      onNotify(`Default repo set to ${fullName}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save repo');
    }
  };

  const handleConnectBot = async () => {
    if (!botToken.trim()) return;
    setBotBusy(true);
    try {
      await connectStorageProvider({
        providerId: 'telegram_bot',
        secret: botToken.trim(),
        config: { defaultChatId: botChatId.trim() },
      });
      setBotToken('');
      await loadAll();
      onNotify('Telegram Bot verified and saved securely');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bot verification failed');
    } finally {
      setBotBusy(false);
    }
  };

  const handleRegisterApp = async () => {
    if (!appName.trim()) return;
    try {
      await registerApiApp({ name: appName.trim(), platform: appPlatform });
      setAppName('');
      await loadAll();
      onNotify('Client application registered');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Registration failed');
    }
  };

  const handleMintToken = async (appId: string, label: string) => {
    try {
      const res = await createApiToken(appId, {
        label,
        scopes: ['files:read', 'files:write', 'links:write'],
      });
      setMintedToken(res.plainToken);
      await loadAll();
      onNotify('API token generated — copy it now');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Token generation failed');
    }
  };

  const resetMtWizard = () => {
    setMtApiId('');
    setMtApiHash('');
    setMtCode('');
    setMtPassword('');
    setMtStep('phone');
    setMtError(null);
    setMtInfo(null);
  };

  const handleMtSendCode = async () => {
    const phone = mtPhone.trim();
    if (!phone) {
      setMtError('Enter your phone number with country code (e.g. +8801XXXXXXXXX).');
      return;
    }
    if (!envFlags.telegramMtprotoCredsConfigured && (!mtApiId.trim() || !mtApiHash.trim())) {
      setMtError('Enter your Telegram API ID and API Hash from my.telegram.org.');
      return;
    }
    setMtBusy(true);
    setMtError(null);
    setMtInfo(null);
    try {
      const res = await sendMtprotoCode({
        phoneNumber: phone,
        apiId: mtApiId.trim() || undefined,
        apiHash: mtApiHash.trim() || undefined,
      });
      setMtStep('code');
      setMtInfo(
        res.isCodeViaApp
          ? `Verification code sent to your Telegram app for ${res.phoneNumber}.`
          : `Verification code sent via SMS to ${res.phoneNumber}.`,
      );
      onNotify('Telegram verification code sent');
    } catch (err) {
      setMtError(err instanceof Error ? err.message : 'Failed to send verification code');
    } finally {
      setMtBusy(false);
    }
  };

  const handleMtVerifyCode = async () => {
    if (!mtCode.trim()) {
      setMtError('Enter the verification code you received.');
      return;
    }
    setMtBusy(true);
    setMtError(null);
    setMtInfo(null);
    try {
      const res = await verifyMtprotoCode(mtCode.trim());
      if (res.status === 'needs_password') {
        setMtStep('2fa');
        setMtCode('');
        setMtInfo('Two-step verification is enabled. Enter your Telegram cloud password.');
      } else {
        resetMtWizard();
        await loadAll();
        onNotify(
          res.user?.username
            ? `Telegram connected as @${res.user.username}`
            : 'Telegram User Session connected',
        );
      }
    } catch (err) {
      setMtError(err instanceof Error ? err.message : 'Invalid verification code');
    } finally {
      setMtBusy(false);
    }
  };

  const handleMtVerifyPassword = async () => {
    if (!mtPassword) {
      setMtError('Enter your two-step verification password.');
      return;
    }
    setMtBusy(true);
    setMtError(null);
    setMtInfo(null);
    try {
      const res = await verifyMtprotoPassword(mtPassword);
      resetMtWizard();
      await loadAll();
      onNotify(
        res.user?.username
          ? `Telegram connected as @${res.user.username}`
          : 'Telegram User Session connected',
      );
    } catch (err) {
      setMtError(err instanceof Error ? err.message : 'Incorrect two-step verification password');
    } finally {
      setMtBusy(false);
    }
  };

  const ghOAuthAcc = accounts.find((a) => a.providerId === 'github_oauth');
  const ghPatAcc = accounts.find((a) => a.providerId === 'github_pat');
  const tgBotAcc = accounts.find((a) => a.providerId === 'telegram_bot');
  const tgMtprotoAcc = accounts.find((a) => a.providerId === 'telegram_mtproto');
  const callbackUrl = `${window.location.origin}/auth/callback`;

  const TABS: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'storage', label: 'Storage', icon: HardDrive },
    { id: 'appearance', label: 'Appearance', icon: SlidersHorizontal },
    { id: 'uploads', label: 'Uploads', icon: Send },
    { id: 'security', label: 'Security & API', icon: Shield },
    { id: 'account', label: 'Account', icon: UserIcon },
  ];

  return (
    <div className="w-full max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 md:pt-8">
      <div className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="text-[13px] text-[var(--ff-muted)] mt-1">
          Storage providers, themes, routing rules, and external client access
        </p>
      </div>

      {/* Horizontal Settings Nav */}
      <div className="flex items-center gap-1 border-b border-[var(--ff-border)] pb-2 mb-8 overflow-x-auto no-scrollbar">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-2 rounded-lg text-[13px] font-medium inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors ${
                active
                  ? 'bg-[var(--ff-surface-2)] text-[var(--ff-text)]'
                  : 'text-[var(--ff-muted)] hover:text-[var(--ff-text)]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* APPEARANCE */}
      {tab === 'appearance' && (
        <div className="space-y-6 max-w-xl">
          <div className="space-y-3">
            <h2 className="text-[16px] font-semibold">Theme</h2>
            <div className="grid grid-cols-3 gap-2.5">
              {(['dark', 'light', 'system'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setTheme(mode);
                    void handleSaveSettings({ theme: mode });
                  }}
                  className={`min-h-[46px] rounded-xl border text-[13.5px] font-medium capitalize cursor-pointer transition-colors ${
                    theme === mode
                      ? 'bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] border-transparent'
                      : 'bg-[var(--ff-surface)] border-[var(--ff-border)] hover:border-[var(--ff-muted)]'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-5 border-t border-[var(--ff-border)] flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium">Reduce animations</div>
              <div className="text-[12.5px] text-[var(--ff-muted)] mt-0.5">
                Minimize spring transitions across Gallery and modals
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={reducedMotion}
              onClick={() => {
                const next = !reducedMotion;
                setReducedMotion(next);
                void handleSaveSettings({ reducedMotion: next });
              }}
              className={`w-12 h-7 rounded-full p-1 transition-colors cursor-pointer ${
                reducedMotion ? 'bg-[var(--ff-accent)]' : 'bg-[var(--ff-surface-2)] border border-[var(--ff-border)]'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  reducedMotion ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* STORAGE CONNECTIONS */}
      {tab === 'storage' && (
        <div className="space-y-6">
          {/* Status Overview */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {providers.map((p) => (
              <div
                key={p.providerId}
                className="p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[14px] font-semibold truncate">{p.label}</div>
                  <span
                    className={`text-[11.5px] font-medium whitespace-nowrap ${
                      p.connected
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[var(--ff-muted)]'
                    }`}
                  >
                    {p.connected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
                <p className="text-[12px] text-[var(--ff-muted)] mt-1.5 leading-relaxed">
                  {p.details}
                </p>
                {p.rateLimit?.remaining !== undefined && (
                  <p className="text-[11.5px] font-mono text-[var(--ff-muted)] mt-2 tabular-nums">
                    Rate limit: {p.rateLimit.remaining}/{p.rateLimit.limit}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* GitHub Dual Auth */}
          <section className="p-5 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-5">
            <div>
              <h2 className="text-[16px] font-semibold">GitHub Storage (OAuth & PAT)</h2>
              <p className="text-[12.5px] text-[var(--ff-muted)] mt-1">
                Both methods can stay active simultaneously. Tokens are encrypted server-side with
                AES-256-GCM and never exposed to the browser.
              </p>
            </div>

            {/* OAuth Row */}
            <div className="pt-4 border-t border-[var(--ff-border)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[14px] font-medium">A. GitHub OAuth</div>
                  <div className="text-[12px] text-[var(--ff-muted)]">
                    {ghOAuthAcc
                      ? `Connected as ${ghOAuthAcc.label}`
                      : envFlags.githubOAuthConfigured
                        ? 'Ready to authorize via popup'
                        : 'Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings → Secrets'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={oauthConnecting}
                    onClick={() => void handleGitHubOAuth()}
                    className="min-h-[38px] px-4 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium cursor-pointer"
                  >
                    {oauthConnecting ? 'Connecting...' : ghOAuthAcc ? 'Reconnect' : 'Connect GitHub'}
                  </button>
                  {ghOAuthAcc && (
                    <button
                      type="button"
                      onClick={async () => {
                        await disconnectStorageAccount(ghOAuthAcc.id);
                        await loadAll();
                        onNotify('GitHub OAuth disconnected');
                      }}
                      className="min-h-[38px] px-3 rounded-lg border border-[var(--ff-border)] text-[13px] text-rose-500 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              </div>
              <div className="text-[11.5px] text-[var(--ff-muted)] flex flex-wrap items-center gap-2">
                <span>Callback URL:</span>
                <code className="px-2 py-0.5 rounded bg-[var(--ff-surface-2)] text-[var(--ff-text)] select-all">
                  {callbackUrl}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    await copyToClipboard(callbackUrl);
                    setCopiedKey('cb');
                    setTimeout(() => setCopiedKey(null), 1800);
                  }}
                  className="text-[var(--ff-text)] inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'cb' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* PAT Row */}
            <div className="pt-4 border-t border-[var(--ff-border)] space-y-3">
              <div className="text-[14px] font-medium">B. Personal Access Token</div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={ghPat}
                  onChange={(e) => setGhPat(e.target.value)}
                  placeholder={ghPatAcc ? 'Enter new token to rotate' : 'ghp_... (repo scope)'}
                  className="flex-1 h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                />
                <button
                  type="button"
                  disabled={ghBusy || !ghPat.trim()}
                  onClick={() => void handleConnectPat()}
                  className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  Verify & Save
                </button>
                {ghPatAcc && (
                  <button
                    type="button"
                    onClick={() => void handleLoadRepos('pat')}
                    className="min-h-[40px] px-3 rounded-xl border border-[var(--ff-border)] text-[13px] cursor-pointer whitespace-nowrap"
                  >
                    Browse repos
                  </button>
                )}
                {ghPatAcc && (
                  <button
                    type="button"
                    onClick={async () => {
                      await disconnectStorageAccount(ghPatAcc.id);
                      setGhRepos([]);
                      await loadAll();
                      onNotify('GitHub PAT disconnected');
                    }}
                    className="min-h-[40px] px-3 rounded-xl border border-[var(--ff-border)] text-[13px] text-rose-500 cursor-pointer"
                  >
                    Disconnect
                  </button>
                )}
              </div>

              {(ghRepos.length > 0 || ghOAuthAcc) && (
                <div className="space-y-2 pt-2">
                  {ghRepos.length === 0 && ghOAuthAcc && (
                    <button
                      type="button"
                      onClick={() => void handleLoadRepos('oauth')}
                      className="text-[12.5px] font-medium underline cursor-pointer"
                    >
                      Load repositories from {ghOAuthAcc.label}
                    </button>
                  )}
                  {ghRepos.length > 0 && (
                    <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--ff-border)] divide-y divide-[var(--ff-border)] bg-[var(--ff-bg)]">
                      {ghRepos.map((repo) => {
                        const targetAcc = ghPatAcc || ghOAuthAcc;
                        const isSelected = targetAcc?.config['repo'] === repo.fullName;
                        return (
                          <button
                            key={repo.fullName}
                            type="button"
                            onClick={() =>
                              targetAcc &&
                              void handleSelectRepo(targetAcc.id, repo.fullName, repo.defaultBranch)
                            }
                            className="w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-[var(--ff-surface)] cursor-pointer text-[13px]"
                          >
                            <span className="font-mono truncate">
                              {repo.fullName}
                              <span className="text-[var(--ff-muted)] ml-2 text-[11px]">
                                {repo.private ? 'private' : 'public'} · {repo.defaultBranch}
                              </span>
                            </span>
                            {isSelected && <Check className="w-4 h-4 text-emerald-500 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Telegram Dual Engine */}
          <section className="p-5 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-5">
            <div>
              <h2 className="text-[16px] font-semibold">Telegram Dual Engine</h2>
              <p className="text-[12.5px] text-[var(--ff-muted)] mt-1">
                Run Bot API and User Session (MTProto) side by side with independent routing rules.
              </p>
            </div>

            {/* Bot API */}
            <div className="pt-4 border-t border-[var(--ff-border)] space-y-3">
              <div className="text-[14px] font-medium">A. Telegram Bot API</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="password"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder={tgBotAcc ? 'Rotate bot token' : '123456:ABC-DEF...'}
                  className="h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                />
                <input
                  value={botChatId}
                  onChange={(e) => setBotChatId(e.target.value)}
                  placeholder="Default Chat ID (e.g. -1001234567890)"
                  className="h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={botBusy || !botToken.trim()}
                  onClick={() => void handleConnectBot()}
                  className="min-h-[38px] px-4 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
                >
                  Verify & Connect Bot
                </button>
                {tgBotAcc && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        await updateStorageAccount(tgBotAcc.id, {
                          config: { defaultChatId: botChatId.trim() },
                        });
                        const res = await testTelegramBot();
                        onNotify(`Verified bot @${res.bot.username || res.bot.first_name}`);
                      }}
                      className="min-h-[38px] px-3 rounded-lg border border-[var(--ff-border)] text-[13px] cursor-pointer"
                    >
                      Test & Save Chat ID
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await sendTelegramNotification(botChatId.trim());
                          onNotify('Test notification sent to Telegram');
                        } catch (err) {
                          onNotify(err instanceof Error ? err.message : 'Notification failed');
                        }
                      }}
                      className="min-h-[38px] px-3 rounded-lg border border-[var(--ff-border)] text-[13px] cursor-pointer"
                    >
                      Send test alert
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await disconnectStorageAccount(tgBotAcc.id);
                        await loadAll();
                        onNotify('Telegram Bot disconnected');
                      }}
                      className="min-h-[38px] px-3 rounded-lg border border-[var(--ff-border)] text-[13px] text-rose-500 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* MTProto User Session */}
            <div className="pt-4 border-t border-[var(--ff-border)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[14px] font-medium">B. Telegram User Session (MTProto)</div>
                <span
                  className={`text-[11.5px] font-medium ${
                    tgMtprotoAcc?.status === 'connected'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-[var(--ff-muted)]'
                  }`}
                >
                  {tgMtprotoAcc?.status === 'connected'
                    ? 'Connected'
                    : envFlags.telegramMtprotoCredsConfigured
                      ? 'API credentials ready'
                      : 'Needs API ID & Hash'}
                </span>
              </div>

              {tgMtprotoAcc?.status === 'connected' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)]">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium truncate">
                      {tgMtprotoAcc.label}
                    </div>
                    <div className="text-[12px] text-[var(--ff-muted)] mt-0.5">
                      Saved Messages · Ready for live-streaming photos, videos, audio, and PDFs
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await disconnectStorageAccount(tgMtprotoAcc.id);
                      resetMtWizard();
                      await loadAll();
                      onNotify('Telegram User Session disconnected');
                    }}
                    className="min-h-[36px] px-3 rounded-lg border border-[var(--ff-border)] text-[12.5px] text-rose-500 cursor-pointer shrink-0"
                  >
                    Disconnect
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-[12.5px] text-[var(--ff-muted)] leading-relaxed">
                    Sign in directly with your Telegram account for large files and live video
                    streaming. Auth codes and 2FA passwords are never logged or stored.
                  </p>

                  {mtError && (
                    <div
                      role="alert"
                      className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[12.5px] text-rose-600 dark:text-rose-400"
                    >
                      {mtError}
                    </div>
                  )}
                  {mtInfo && (
                    <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[12.5px] text-emerald-700 dark:text-emerald-300">
                      {mtInfo}
                    </div>
                  )}

                  {mtStep === 'phone' && (
                    <div className="space-y-2.5">
                      {!envFlags.telegramMtprotoCredsConfigured && (
                        <div className="space-y-2">
                          <div className="text-[12px] text-[var(--ff-muted)]">
                            Get your API ID and API Hash from{' '}
                            <a
                              href="https://my.telegram.org"
                              target="_blank"
                              rel="noreferrer"
                              className="underline text-[var(--ff-text)]"
                            >
                              my.telegram.org
                            </a>{' '}
                            (encrypted server-side after login).
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <input
                              value={mtApiId}
                              onChange={(e) => setMtApiId(e.target.value)}
                              placeholder="API ID (e.g. 12345678)"
                              inputMode="numeric"
                              className="h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                            />
                            <input
                              type="password"
                              value={mtApiHash}
                              onChange={(e) => setMtApiHash(e.target.value)}
                              placeholder="API Hash"
                              className="h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                            />
                          </div>
                        </div>
                      )}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="tel"
                          autoComplete="tel"
                          value={mtPhone}
                          onChange={(e) => setMtPhone(e.target.value)}
                          placeholder="+8801712345678"
                          className="flex-1 h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                        />
                        <button
                          type="button"
                          disabled={mtBusy}
                          onClick={() => void handleMtSendCode()}
                          className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                        >
                          {mtBusy ? 'Sending...' : 'Send login code'}
                        </button>
                      </div>
                      <p className="text-[11.5px] text-[var(--ff-muted)]">
                        Include your country code with no extra 0 (e.g.{' '}
                        <span className="font-mono">+8801712345678</span>). Spaces, dashes, and
                        local <span className="font-mono">01XXXXXXXXX</span> numbers are formatted
                        automatically.
                      </p>
                    </div>
                  )}

                  {mtStep === 'code' && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        value={mtCode}
                        onChange={(e) => setMtCode(e.target.value)}
                        placeholder="Verification code (e.g. 12345)"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        className="flex-1 h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px] font-mono"
                      />
                      <button
                        type="button"
                        disabled={mtBusy}
                        onClick={() => void handleMtVerifyCode()}
                        className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                      >
                        {mtBusy ? 'Verifying...' : 'Verify & Sign In'}
                      </button>
                      <button
                        type="button"
                        disabled={mtBusy}
                        onClick={() => {
                          setMtStep('phone');
                          setMtCode('');
                          setMtError(null);
                          setMtInfo(null);
                        }}
                        className="min-h-[40px] px-3 rounded-xl border border-[var(--ff-border)] text-[13px] cursor-pointer whitespace-nowrap"
                      >
                        Back
                      </button>
                    </div>
                  )}

                  {mtStep === '2fa' && (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="password"
                        value={mtPassword}
                        onChange={(e) => setMtPassword(e.target.value)}
                        placeholder="Two-step verification password"
                        className="flex-1 h-10 px-3 rounded-xl bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[13px]"
                      />
                      <button
                        type="button"
                        disabled={mtBusy}
                        onClick={() => void handleMtVerifyPassword()}
                        className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium disabled:opacity-40 cursor-pointer whitespace-nowrap"
                      >
                        {mtBusy ? 'Signing in...' : 'Complete Sign In'}
                      </button>
                      <button
                        type="button"
                        disabled={mtBusy}
                        onClick={resetMtWizard}
                        className="min-h-[40px] px-3 rounded-xl border border-[var(--ff-border)] text-[13px] cursor-pointer whitespace-nowrap"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Advanced Routing Rules (collapsed by default) */}
            {settings && (
              <div className="pt-4 border-t border-[var(--ff-border)]">
                <button
                  type="button"
                  aria-expanded={showAdvancedRouting}
                  onClick={() => setShowAdvancedRouting((v) => !v)}
                  className="w-full flex items-center justify-between gap-3 py-1 text-left cursor-pointer"
                >
                  <div>
                    <div className="text-[14px] font-medium">Advanced routing rules</div>
                    <div className="text-[12px] text-[var(--ff-muted)] mt-0.5">
                      Auto: Media &amp; PDFs → {settings.smartRouting.previewableTarget === 'github' ? 'GitHub' : settings.smartRouting.previewableTarget === 'local' ? 'Local Vault' : 'Telegram'} · APKs &amp; Binaries → {settings.smartRouting.binaryTarget === 'telegram' ? 'Telegram' : settings.smartRouting.binaryTarget === 'local' ? 'Local Vault' : 'GitHub'}
                    </div>
                  </div>
                  {showAdvancedRouting ? (
                    <ChevronUp className="w-4 h-4 text-[var(--ff-muted)] shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[var(--ff-muted)] shrink-0" />
                  )}
                </button>

                {showAdvancedRouting && (
                  <div className="mt-4 pt-4 border-t border-[var(--ff-border)] space-y-4">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-[13px] font-medium">
                          Ask where to save on every upload
                        </div>
                        <div className="text-[12px] text-[var(--ff-muted)] mt-0.5">
                          Let me confirm or override the auto-detected destination before uploading
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.smartRouting.askOnUpload}
                        onClick={() =>
                          void handleSaveSettings({
                            smartRouting: {
                              ...settings.smartRouting,
                              askOnUpload: !settings.smartRouting.askOnUpload,
                            },
                          })
                        }
                        className={`w-12 h-7 rounded-full p-1 transition-colors cursor-pointer shrink-0 ${
                          settings.smartRouting.askOnUpload
                            ? 'bg-[var(--ff-accent)]'
                            : 'bg-[var(--ff-surface-2)] border border-[var(--ff-border)]'
                        }`}
                      >
                        <span
                          className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                            settings.smartRouting.askOnUpload ? 'translate-x-5' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11.5px] text-[var(--ff-muted)] mb-1">
                          Previewable files (Photos, Videos, Audio, PDF)
                        </label>
                        <select
                          value={settings.smartRouting.previewableTarget}
                          onChange={(e) =>
                            void handleSaveSettings({
                              smartRouting: {
                                ...settings.smartRouting,
                                previewableTarget: e.target.value as 'telegram' | 'github' | 'local',
                              },
                            })
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[12.5px]"
                        >
                          <option value="telegram">Telegram</option>
                          <option value="github">GitHub</option>
                          <option value="local">Local Vault</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11.5px] text-[var(--ff-muted)] mb-1">
                          Non-previewable files (APK, EXE, ZIP, Binary)
                        </label>
                        <select
                          value={settings.smartRouting.binaryTarget}
                          onChange={(e) =>
                            void handleSaveSettings({
                              smartRouting: {
                                ...settings.smartRouting,
                                binaryTarget: e.target.value as 'github' | 'telegram' | 'local',
                              },
                            })
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[12.5px]"
                        >
                          <option value="github">GitHub</option>
                          <option value="telegram">Telegram</option>
                          <option value="local">Local Vault</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11.5px] text-[var(--ff-muted)] mb-1">
                          Upload notifications
                        </label>
                        <select
                          value={settings.smartRouting.notifications}
                          onChange={(e) =>
                            void handleSaveSettings({
                              smartRouting: {
                                ...settings.smartRouting,
                                notifications: e.target.value as 'telegram_bot' | 'none',
                              },
                            })
                          }
                          className="w-full h-9 px-2.5 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[12.5px]"
                        >
                          <option value="none">Disabled</option>
                          <option value="telegram_bot">Send via Telegram Bot</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* UPLOAD PREFERENCES */}
      {tab === 'uploads' && settings && (
        <div className="space-y-5 max-w-xl">
          <div>
            <label className="block text-[13px] font-medium mb-1.5">Default storage provider</label>
            <select
              value={settings.defaultProvider}
              onChange={(e) =>
                void handleSaveSettings({
                  defaultProvider: e.target.value as DefaultProviderSetting,
                })
              }
              className="w-full h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13.5px]"
            >
              <option value="auto">Automatic (Media &amp; PDFs → Telegram, APKs &amp; Binaries → GitHub)</option>
              <option value="telegram">Telegram (auto-pick User Session or Bot)</option>
              <option value="github">GitHub (auto-pick OAuth or PAT)</option>
              <option value="local">Local Vault</option>
              <option value="github_oauth">GitHub OAuth</option>
              <option value="github_pat">GitHub PAT</option>
              <option value="telegram_bot">Telegram Bot API</option>
              <option value="telegram_mtproto">Telegram User Session</option>
            </select>
          </div>
          <div>
            <label className="block text-[13px] font-medium mb-1.5">Default destination album</label>
            <select
              value={settings.defaultAlbumId || ''}
              onChange={(e) =>
                void handleSaveSettings({ defaultAlbumId: e.target.value || null })
              }
              className="w-full h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13.5px]"
            >
              <option value="">None (Gallery root)</option>
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-[13px] font-medium mb-1.5">Upload concurrency</label>
              <input
                type="number"
                min={1}
                max={8}
                value={settings.uploadConcurrency}
                onChange={(e) =>
                  void handleSaveSettings({ uploadConcurrency: Number(e.target.value) })
                }
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13.5px] font-mono"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium mb-1.5">Max retries</label>
              <input
                type="number"
                min={0}
                max={5}
                value={settings.maxRetries}
                onChange={(e) => void handleSaveSettings({ maxRetries: Number(e.target.value) })}
                className="w-full h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13.5px] font-mono"
              />
            </div>
          </div>
        </div>
      )}

      {/* SECURITY & EXTERNAL API */}
      {tab === 'security' && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)]">
            <div>
              <div className="text-[14px] font-semibold">OpenAPI 3.1 Specification</div>
              <div className="text-[12.5px] text-[var(--ff-muted)] mt-0.5">
                Use this endpoint to generate Android, Windows, macOS, and iOS clients
              </div>
            </div>
            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="min-h-[38px] px-4 rounded-lg border border-[var(--ff-border)] text-[13px] font-medium inline-flex items-center gap-1.5 hover:bg-[var(--ff-surface-2)]"
            >
              <span>/api/v1/openapi.json</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {/* One-time minted token banner */}
          {mintedToken && (
            <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
              <div className="text-[13px] font-semibold text-emerald-700 dark:text-emerald-300">
                Save this API token now — it will not be shown again
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded-lg bg-[var(--ff-bg)] border border-[var(--ff-border)] text-[12.5px] truncate">
                  {mintedToken}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    await copyToClipboard(mintedToken);
                    onNotify('API token copied');
                  }}
                  className="min-h-[38px] px-3 rounded-lg bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[12.5px] font-medium cursor-pointer"
                >
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => setMintedToken(null)}
                  className="min-h-[38px] px-3 rounded-lg border border-[var(--ff-border)] text-[12.5px] cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {/* Register client app */}
          <section className="space-y-4">
            <h2 className="text-[16px] font-semibold">Connected Client Applications</h2>
            <div className="flex flex-col sm:flex-row gap-2 max-w-xl">
              <input
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                placeholder="App name (e.g. Pixel 9 Gallery)"
                className="flex-1 h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13.5px]"
              />
              <select
                value={appPlatform}
                onChange={(e) => setAppPlatform(e.target.value as ApiClientItem['platform'])}
                className="h-10 px-3 rounded-xl bg-[var(--ff-surface)] border border-[var(--ff-border)] text-[13px]"
              >
                <option value="android">Android</option>
                <option value="windows">Windows</option>
                <option value="macos">macOS</option>
                <option value="ios">iOS</option>
                <option value="cli">CLI</option>
                <option value="other">Other</option>
              </select>
              <button
                type="button"
                onClick={() => void handleRegisterApp()}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--ff-cta-bg)] text-[var(--ff-cta-fg)] text-[13px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Register</span>
              </button>
            </div>

            {apps.length === 0 ? (
              <p className="text-[13px] text-[var(--ff-muted)]">
                No external apps registered yet.
              </p>
            ) : (
              <div className="space-y-3">
                {apps.map((app) => (
                  <div
                    key={app.id}
                    className="p-4 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[14px] font-semibold">
                          {app.name}{' '}
                          <span className="text-[12px] font-normal text-[var(--ff-muted)] ml-1.5 capitalize">
                            {app.platform}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleMintToken(app.id, `${app.name} key`)}
                          className="min-h-[34px] px-3 rounded-lg border border-[var(--ff-border)] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          <span>New token</span>
                        </button>
                        <button
                          type="button"
                          aria-label="Delete app"
                          onClick={async () => {
                            await deleteApiApp(app.id);
                            await loadAll();
                            onNotify('Client application removed');
                          }}
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--ff-muted)] hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {app.tokens.length > 0 && (
                      <div className="border-t border-[var(--ff-border)] pt-2.5 space-y-1.5">
                        {app.tokens.map((tok) => (
                          <div
                            key={tok.id}
                            className="flex items-center justify-between gap-2 text-[12px]"
                          >
                            <div className="min-w-0">
                              <span className="font-mono">{tok.prefix}••••</span>
                              <span className="text-[var(--ff-muted)] ml-2">
                                {tok.label} · {tok.revoked ? 'revoked' : tok.lastUsedAt ? `used ${formatRelativeDate(tok.lastUsedAt)}` : 'never used'}
                              </span>
                            </div>
                            {!tok.revoked && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await revokeApiToken(tok.id);
                                  await loadAll();
                                  onNotify('Token revoked');
                                }}
                                className="text-rose-500 hover:underline cursor-pointer"
                              >
                                Revoke
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Audit Logs */}
          <section className="space-y-3 pt-4 border-t border-[var(--ff-border)]">
            <h2 className="text-[16px] font-semibold">Recent Activity</h2>
            {logs.length === 0 ? (
              <p className="text-[13px] text-[var(--ff-muted)]">No activity recorded yet.</p>
            ) : (
              <div className="border-t border-[var(--ff-border)]">
                {logs.slice(0, 20).map((log) => (
                  <div
                    key={log.id}
                    className="py-2.5 border-b border-[var(--ff-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[12.5px]"
                  >
                    <span className="truncate">{log.summary}</span>
                    <span className="text-[var(--ff-muted)] font-mono shrink-0">
                      {formatRelativeDate(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ACCOUNT */}
      {tab === 'account' && (
        <div className="max-w-md space-y-6">
          <div className="p-5 rounded-2xl bg-[var(--ff-surface)] border border-[var(--ff-border)] flex items-center gap-4">
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt={user.displayName || 'Owner'}
                referrerPolicy="no-referrer"
                className="w-14 h-14 rounded-full object-cover border border-[var(--ff-border)]"
              />
            ) : (
              <div className="w-14 h-14 rounded-full bg-[var(--ff-surface-2)] flex items-center justify-center text-lg font-semibold">
                {(user?.displayName || 'O').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-[16px] font-semibold truncate">
                {user?.displayName || 'Owner'}
              </div>
              <div className="text-[13px] text-[var(--ff-muted)] truncate">{user?.email}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void signOut()}
            className="min-h-[42px] px-5 rounded-xl border border-[var(--ff-border)] text-[14px] font-medium inline-flex items-center gap-2 hover:bg-[var(--ff-surface)] cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign out</span>
          </button>
        </div>
      )}
    </div>
  );
}
