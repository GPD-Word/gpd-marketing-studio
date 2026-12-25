import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowRight, CalendarDays, Check, CircleHelp, Clock3, Facebook, FileImage,
  HeartHandshake, ImagePlus, Instagram, LoaderCircle, LockKeyhole, LogOut,
  MessageCircle, Play, Plus, QrCode, Send, Settings2, Smartphone, Sparkles, Target, Trash2, Video, X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import {
  api,
  API_URL,
  type AccountSettings,
  type ActivityEvent,
  type AIProviderConfig,
  type Campaign,
  type CampaignGenerationJob,
  type CampaignGeography,
  type CloudinaryUploadIntent,
  type CloudinaryUploadResult,
  type ConnectionPairing,
  type FacebookGalleryPage,
  type ImageAudioBatchResult,
  type ImageAudioPreview,
  type LLMProvider,
  type MarketingAsset,
  type MediaGenerationJob,
  type PageProfile,
  type Platform,
  type PublishingSummary,
  type ScheduledPost,
  type SocialAccount,
  type VideoStudioJobs,
} from "./api";
import { GeographyPicker } from "./GeographyPicker";
import { CookieNotice, LegalLinks, LegalPage, type LegalPageKey } from "./LegalPages";
import { listenForForegroundPush, requestPushToken } from "./firebase";
import { readLocalCache, readLocalCacheEnvelope, writeLocalCache } from "./cache";

const strategyOptions = [
  ["awareness", "Awareness"],
  ["consideration", "Consideration"],
  ["conversion", "Conversion"],
  ["retention", "Retention"],
  ["advocacy", "Advocacy"],
  ["education", "Education"],
  ["product-launch", "Product launch"],
  ["community", "Community"],
] as const;

const platforms: { id: Platform; label: string; icon: typeof Facebook }[] = [
  { id: "facebook", label: "Facebook", icon: Facebook },
  { id: "instagram", label: "Instagram", icon: Instagram },
  { id: "x", label: "X", icon: X },
  { id: "tiktok", label: "TikTok", icon: Video },
];

type AuthResponse = { access_token: string; expires_in: number };
type View = "overview" | "channels" | "campaigns" | "videos" | "assets" | "settings" | "history";
type AssetCategory = "all" | "image" | "audio" | "video";
type AppRoute = { view: View; assetAccountId: string | null; assetCategory: AssetCategory; unassignedAssets: boolean; campaignId: string | null };
type ProviderFormRow = { provider: LLMProvider; model: string; api_key: string; priority: number };

function readAppRoute(): AppRoute {
  const [section, assetAccountId, categorySegment] = window.location.pathname.split("/").filter(Boolean);
  const query = new URLSearchParams(window.location.search);
  if (query.get("pairing_account") && query.get("pairing_code")) {
    return { view: "settings", assetAccountId: null, assetCategory: "all", unassignedAssets: false, campaignId: null };
  }
  const views: View[] = ["overview", "channels", "campaigns", "videos", "assets", "settings", "history"];
  if (section === "assets") {
    return {
      view: "assets",
      assetAccountId: assetAccountId && assetAccountId !== "unassigned" ? assetAccountId : null,
      assetCategory: categorySegment === "images" ? "image" : categorySegment === "audios" ? "audio" : categorySegment === "videos" ? "video" : "all",
      unassignedAssets: assetAccountId === "unassigned",
      campaignId: null,
    };
  }
  if (section === "campaigns") {
    return { view: "campaigns", assetAccountId: null, assetCategory: "all", unassignedAssets: false, campaignId: assetAccountId || null };
  }
  if (views.includes(section as View)) return { view: section as View, assetAccountId: null, assetCategory: "all", unassignedAssets: false, campaignId: null };
  return { view: "overview", assetAccountId: null, assetCategory: "all", unassignedAssets: false, campaignId: null };
}

async function uploadToCloudinary(source: File | string, intent: CloudinaryUploadIntent): Promise<CloudinaryUploadResult> {
  const form = new FormData();
  form.set("file", source);
  form.set("api_key", intent.api_key);
  form.set("allowed_formats", intent.allowed_formats);
  form.set("timestamp", String(intent.timestamp));
  form.set("public_id", intent.public_id);
  form.set("type", intent.type);
  form.set("overwrite", intent.overwrite);
  form.set("signature", intent.signature);
  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(intent.cloud_name)}/${intent.resource_type}/upload`,
    { method: "POST", body: form },
  );
  const result = await response.json().catch(() => undefined) as
    | (CloudinaryUploadResult & { error?: { message?: string } })
    | undefined;
  if (!response.ok || !result?.public_id || !result.version || !result.signature || !result.resource_type) {
    throw new Error(result?.error?.message || `Cloudinary upload failed (${response.status}).`);
  }
  return result;
}

const providerOptions: { id: LLMProvider; label: string; model: string }[] = [
  { id: "gemini", label: "Google Gemini", model: "gemini-3.5-flash-lite" },
  { id: "openai", label: "OpenAI", model: "gpt-4.1-mini" },
  { id: "anthropic", label: "Anthropic", model: "claude-3-7-sonnet-latest" },
  { id: "openrouter", label: "OpenRouter", model: "openrouter/auto" },
  { id: "groq", label: "Groq", model: "llama-3.3-70b-versatile" },
];

export default function App() {
  const [token, setToken] = useState("");
  const [tokenExpiresAt, setTokenExpiresAt] = useState(0);
  const [email, setEmail] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminColabInstances, setAdminColabInstances] = useState<Array<{ id: string; label: string; notebook_url: string; enabled: boolean }>>([]);
  const [adminColabBrowserStates, setAdminColabBrowserStates] = useState<Record<string, string>>({});
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const [authRestoring, setAuthRestoring] = useState(true);
  const [legalPage, setLegalPage] = useState<LegalPageKey | null>(() => {
    const requested = new URLSearchParams(window.location.search).get("legal");
    return requested === "privacy" || requested === "cookies" || requested === "terms"
      ? requested
      : null;
  });
  const [apiHealth, setApiHealth] = useState<"checking" | "healthy" | "unavailable">("checking");
  const [accounts, setAccounts] = useState<SocialAccount[]>(() => readLocalCache("accounts", []));
  const [campaigns, setCampaigns] = useState<Campaign[]>(() => readLocalCache("campaigns", []));
  const [assets, setAssets] = useState<MarketingAsset[]>(() => readLocalCache("assets", []));
  const [assetCount, setAssetCount] = useState<number | null>(null);
  const [assetFolderCounts, setAssetFolderCounts] = useState<{ all: number; image: number; audio: number; video: number }>(
    () => readLocalCache("asset-folder-counts", { all: 0, image: 0, audio: 0, video: 0 }),
  );
  const [generationJobs, setGenerationJobs] = useState<CampaignGenerationJob[]>([]);
  const [publishingSummary, setPublishingSummary] = useState<PublishingSummary>({
    scheduled: 0,
    processing: 0,
    published: 0,
    failed: 0,
    needs_attention: 0,
  });
  const [route, setRoute] = useState<AppRoute>(readAppRoute);
  const { view, assetAccountId, assetCategory: routeAssetCategory, unassignedAssets: unassignedRoute, campaignId } = route;
  const [assetsLoaded, setAssetsLoaded] = useState(false);
  const [assetPreviews, setAssetPreviews] = useState<Record<string, MarketingAsset | null>>({});
  const [unassignedPreview, setUnassignedPreview] = useState<MarketingAsset | null>(null);
  const [unassignedAssets, setUnassignedAssets] = useState<MarketingAsset[]>([]);
  const [assetCategory, setAssetCategory] = useState<AssetCategory>(route.assetCategory);
  const [assetOffset, setAssetOffset] = useState(0);
  const [assetHasMore, setAssetHasMore] = useState(false);
  const [assetIndexLoading, setAssetIndexLoading] = useState(false);
  const [assetDetailLoading, setAssetDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [planningCampaignId, setPlanningCampaignId] = useState("");
  const [postsPerDay, setPostsPerDay] = useState(1);
  const [autoApprovePosts, setAutoApprovePosts] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [showAccountForm, setShowAccountForm] = useState(false);
  const [showCampaignForm, setShowCampaignForm] = useState(false);
  const [campaignLocationMessage, setCampaignLocationMessage] = useState("");
  const [mediaCampaign, setMediaCampaign] = useState<Campaign | null>(null);
  const [profileAccount, setProfileAccount] = useState<SocialAccount | null>(null);
  const [profileDraft, setProfileDraft] = useState<PageProfile | null>(null);
  const [newsSourceText, setNewsSourceText] = useState("");
  const [tiktokSetupAccount, setTikTokSetupAccount] = useState<SocialAccount | null>(null);
  const [tiktokSession, setTikTokSession] = useState<{ connected: boolean; expires_at: string | null } | null>(null);
  const [tiktokCheck, setTikTokCheck] = useState<{ ready: boolean; message: string } | null>(null);
  const [accountSettings, setAccountSettings] = useState<AccountSettings>({
    mobile_phone: "",
    notifications_enabled: false,
    push_notifications_enabled: false,
    push_token: "",
    notify_on_publish: true,
    notify_on_failure: true,
    notify_on_needs_attention: true,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  const [activityHistory, setActivityHistory] = useState<ActivityEvent[]>([]);
  const [connectionPairing, setConnectionPairing] = useState<ConnectionPairing | null>(null);
  const [connectionPairingStatus, setConnectionPairingStatus] = useState<{ paired: boolean; paired_at: string | null } | null>(null);
  const [pairingPrompt, setPairingPrompt] = useState<{ account_id: string; pairing_code: string } | null>(() => {
    const query = new URLSearchParams(window.location.search);
    const accountId = query.get("pairing_account");
    const code = query.get("pairing_code");
    return accountId && code ? { account_id: accountId, pairing_code: code } : null;
  });
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [scheduleCampaign, setScheduleCampaign] = useState<Campaign | null>(null);
  const [postsCampaign, setPostsCampaign] = useState<Campaign | null>(null);
  const [campaignPosts, setCampaignPosts] = useState<ScheduledPost[]>([]);
  const [scheduleForm, setScheduleForm] = useState({
    account_id: "",
    asset_id: "",
    text: "",
    scheduled_at: "",
  });
  const [aiAccountId, setAiAccountId] = useState<string | null>(null);
  const [aiProviderRows, setAIProviderRows] = useState<ProviderFormRow[]>([]);
  const [savedAIProviders, setSavedAIProviders] = useState<AIProviderConfig[]>([]);
  const [assetFiles, setAssetFiles] = useState<File[]>([]);
  const [assetProgress, setAssetProgress] = useState("");
  const [assetAction, setAssetAction] = useState<
    "upload" | "image-audio" | "social-video" | "url" | "facebook-gallery" | null
  >(null);
  const assetInputRef = useRef<HTMLInputElement | null>(null);
  const campaignLocationRequestRef = useRef(0);
  const [assetUrl, setAssetUrl] = useState("");
  const [socialVideoUrl, setSocialVideoUrl] = useState("");
  const [imageAudioImageId, setImageAudioImageId] = useState("");
  const [imageAudioAudioId, setImageAudioAudioId] = useState("");
  const [imageAudioAudioUrl, setImageAudioAudioUrl] = useState("");
  const [imageAudioDuration, setImageAudioDuration] = useState(30);
  const [imageAudioOverlay, setImageAudioOverlay] = useState("");
  const [assetAssignmentAccounts, setAssetAssignmentAccounts] = useState<Record<string, string>>({});
  const [account, setAccount] = useState({
    platform: "facebook" as Platform,
    display_name: "",
    external_id: "",
    credentials: "",
    expires_at: "",
  });
  const [campaign, setCampaign] = useState({
    name: "",
    objective: "",
    strategies: ["awareness"] as string[],
    tone: "Warm and helpful",
    geography: { countries: [], regions: [], cities: [], districts: [] } as CampaignGeography,
    starts_at: "",
    ends_at: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    account_ids: [] as string[],
    schedule_mode: "auto" as "auto" | "specific_times",
    specific_times: "10:00, 16:00",
    latitude: "",
    longitude: "",
    image_source: "ai_generated" as "ai_generated" | "gallery",
    media_source: "mixed" as "ai_only" | "uploaded_only" | "mixed",
    campaign_format: "standard" as "standard" | "video_only",
    faith_guidance: true,
  });

  const channelCount = useMemo(() => new Set(accounts.map((item) => item.platform)).size, [accounts]);
  const assetChannel = accounts.find((item) => item.id === assetAccountId);
  const activeChannelAssets = assetAccountId
    ? assets.filter((item) => item.account_id === assetAccountId && (assetCategory === "all" || item.media_type.startsWith(`${assetCategory}/`)))
    : [];
  const tiktokApiOrigin = API_URL || window.location.origin;
  const tiktokAuthCommand = `npx --yes gpd-tiktok-login --api-url "${tiktokApiOrigin}" --account-id "${tiktokSetupAccount?.id ?? "<account-id>"}"`;
  const tiktokExistingBrowserCommand = `${tiktokAuthCommand} --cdp-url "http://127.0.0.1:9222"`;

  async function downloadTikTokLauncher() {
    if (!tiktokSetupAccount) return;
    try {
      setBusy(true);
      const response = await api<{ launcher_script: string }>(
        `/api/accounts/${tiktokSetupAccount.id}/tiktok-login/launcher?api_url=${encodeURIComponent(tiktokApiOrigin)}`,
        token,
      );
      const blob = new Blob([response.launcher_script], { type: "text/plain;charset=windows-1252" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `gpd-tiktok-login-${tiktokSetupAccount.id}.bat`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setMessage("TikTok launcher downloaded. Double-click it to open Windows Terminal: it checks Node/npm and Chrome, prompts you to close existing Chrome windows, installs missing prerequisites, and opens the TikTok sign-in browser.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function applyAuth(result: AuthResponse) {
    setToken(result.access_token);
    setTokenExpiresAt(Date.now() + result.expires_in * 1000);
  }

  function requestCampaignLocation(replaceExisting = false) {
    const requestId = ++campaignLocationRequestRef.current;
    if (!navigator.geolocation) {
      setCampaignLocationMessage("Location is unavailable in this browser. Enter coordinates manually.");
      return;
    }
    setCampaignLocationMessage("Finding your current location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (requestId !== campaignLocationRequestRef.current) return;
        setCampaign((current) => {
          if (!replaceExisting && (current.latitude.trim() || current.longitude.trim())) return current;
          return {
            ...current,
            latitude: coords.latitude.toFixed(6),
            longitude: coords.longitude.toFixed(6),
          };
        });
        setCampaignLocationMessage("");
      },
      (cause) => {
        if (requestId !== campaignLocationRequestRef.current) return;
        const reason = cause.code === cause.PERMISSION_DENIED
          ? "Location permission was denied."
          : cause.code === cause.POSITION_UNAVAILABLE
            ? "Your current location is unavailable."
            : "Finding your location timed out.";
        setCampaignLocationMessage(`${reason} Enter coordinates manually or try again.`);
      },
      { enableHighAccuracy: false, maximumAge: 300000, timeout: 10000 },
    );
  }

  function openCampaignForm() {
    campaignLocationRequestRef.current += 1;
    setCampaign((current) => ({ ...current, latitude: "", longitude: "" }));
    setCampaignLocationMessage("");
    setShowCampaignForm(true);
  }

  function openLegalPage(page: LegalPageKey) {
    const url = new URL(window.location.href);
    url.searchParams.set("legal", page);
    window.history.pushState({ legal: page }, "", `${url.pathname}${url.search}${url.hash}`);
    setLegalPage(page);
  }

  function closeLegalPage() {
    const url = new URL(window.location.href);
    url.searchParams.delete("legal");
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setLegalPage(null);
  }

  useEffect(() => {
    function syncLegalPage() {
      const requested = new URLSearchParams(window.location.search).get("legal");
      setLegalPage(
        requested === "privacy" || requested === "cookies" || requested === "terms"
          ? requested
          : null,
      );
    }
    window.addEventListener("popstate", syncLegalPage);
    return () => window.removeEventListener("popstate", syncLegalPage);
  }, []);

  useEffect(() => {
    let active = true;
    api<AuthResponse>("/api/auth/refresh", undefined, { method: "POST" })
      .then(async (result) => {
        const user = await api<{ email: string; is_admin: boolean }>("/api/me", result.access_token);
        if (active) {
          applyAuth(result);
          setEmail(user.email);
          setIsAdmin(user.is_admin);
          if (!user.is_admin) {
            api<{ is_admin: boolean }>("/api/admin/bootstrap", result.access_token, { method: "POST" })
              .then((bootstrapped) => setIsAdmin(bootstrapped.is_admin))
              .catch(() => undefined);
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setAuthRestoring(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!token || !tokenExpiresAt) return undefined;
    const refreshDelay = Math.max(1000, tokenExpiresAt - Date.now() - 60_000);
    const timer = window.setTimeout(() => {
      api<AuthResponse>("/api/auth/refresh", undefined, { method: "POST" })
        .then(applyAuth)
        .catch(() => {
          setToken("");
          setTokenExpiresAt(0);
          setEmail("");
        });
    }, refreshDelay);
    return () => window.clearTimeout(timer);
  }, [token, tokenExpiresAt]);

  useEffect(() => {
    if (!token || !accountSettings.push_notifications_enabled
      || !("Notification" in window) || Notification.permission !== "granted") return undefined;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void listenForForegroundPush((payload, registration) => {
      const title = payload.notification?.title ?? payload.data?.title ?? "GPD Studio";
      const body = payload.notification?.body ?? payload.data?.body ?? "You have a new update.";
      void registration.showNotification(title, { body, icon: "/icon.PNG" }).catch((cause: Error) => {
        if (active) setError(`Could not display push notification: ${cause.message}`);
      });
    }).then((stopListening) => {
      if (active) unsubscribe = stopListening;
      else stopListening();
    }).catch((cause: Error) => {
      if (active) setError(`Could not initialize push notifications: ${cause.message}`);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [token, accountSettings.push_notifications_enabled]);

  async function refreshData(activeToken: string) {
    const [nextAccounts, nextCampaigns, generationResponse, nextPublishingSummary, nextAssetCount] = await Promise.all([
      api<SocialAccount[]>("/api/accounts", activeToken),
      api<Campaign[]>("/api/campaigns", activeToken),
      api<{ jobs: CampaignGenerationJob[] }>("/api/campaign-generations", activeToken),
      api<PublishingSummary>("/api/publishing/summary", activeToken),
      api<{ count: number }>("/api/assets/count", activeToken),
    ]);
    setAccounts(nextAccounts);
    setCampaigns(nextCampaigns);
    writeLocalCache("accounts", nextAccounts);
    writeLocalCache("campaigns", nextCampaigns);
    const activeAccountIds = new Set(nextAccounts.map((item) => item.id));
    setAssets((current) => current.filter((item) => item.account_id === null || activeAccountIds.has(item.account_id)));
    setAssetPreviews((current) => Object.fromEntries(
      Object.entries(current).filter(([accountId]) => activeAccountIds.has(accountId)),
    ));
    setGenerationJobs(generationResponse.jobs);
    setPublishingSummary(nextPublishingSummary);
    setAssetCount(nextAssetCount.count);
  }

  async function refreshAllAssets(activeToken: string, force = false) {
    const cached = readLocalCacheEnvelope<MarketingAsset[]>("assets");
    const recentlyCached = cached && Date.now() - cached.savedAt < 5 * 60 * 1000;
    const nextAssetCount = await api<{ count: number }>("/api/assets/count", activeToken);
    setAssetCount(nextAssetCount.count);
    if (!force && recentlyCached && assets.length === nextAssetCount.count) {
      setAssetsLoaded(true);
      return;
    }
    const nextAssets = await api<MarketingAsset[]>("/api/assets", activeToken);
    setAssets(nextAssets);
    writeLocalCache("assets", nextAssets);
    setAssetsLoaded(true);
  }

  async function refreshAccountAssets(activeToken: string, accountId: string, category: "all" | "image" | "audio" | "video" = "all", offset = 0) {
    const query = new URLSearchParams({ account_id: accountId, media_type: category, limit: "24", offset: String(offset) });
    const [nextAssets, nextAssetCount] = await Promise.all([
      api<MarketingAsset[]>(`/api/assets?${query.toString()}`, activeToken),
      api<{ count: number }>("/api/assets/count", activeToken),
    ]);
    setAssets((current) => {
      const next = offset === 0
        ? [...current.filter((item) => item.account_id !== accountId), ...nextAssets]
        : [...current.filter((item) => item.account_id !== accountId), ...current.filter((item) => item.account_id === accountId), ...nextAssets];
      writeLocalCache("assets", next);
      return next;
    });
    setAssetCount(nextAssetCount.count);
    setAssetOffset(offset + nextAssets.length);
    setAssetHasMore(nextAssets.length === 24);
    return nextAssets;
  }

  async function loadMoreAssets() {
    if (assetAccountId) {
      await refreshAccountAssets(token, assetAccountId, assetCategory, assetOffset);
      return;
    }
    if (unassignedRoute) {
      const query = new URLSearchParams({ unassigned_only: "true", media_type: assetCategory, limit: "24", offset: String(assetOffset) });
      const nextAssets = await api<MarketingAsset[]>(`/api/assets?${query.toString()}`, token);
      setUnassignedAssets((current) => [...current, ...nextAssets]);
      setAssetOffset(assetOffset + nextAssets.length);
      setAssetHasMore(nextAssets.length === 24);
    }
  }

  function navigateTo(
    nextView: View,
    nextAssetAccountId: string | null = null,
    replace = false,
    showUnassignedAssets = false,
    nextAssetCategory: AssetCategory = "all",
    scrollToTop = true,
  ) {
    const categorySegment = nextAssetCategory === "image" ? "images" : nextAssetCategory === "audio" ? "audios" : nextAssetCategory === "video" ? "videos" : "";
    const baseAssetPath = showUnassignedAssets
      ? "/assets/unassigned"
      : nextAssetAccountId
        ? `/assets/${encodeURIComponent(nextAssetAccountId)}`
        : "/assets";
    const pathname = nextView !== "assets"
      ? `/${nextView}`
      : categorySegment
        ? `${baseAssetPath}/${categorySegment}`
        : baseAssetPath;
    window.history[replace ? "replaceState" : "pushState"]({}, "", pathname);
    setRoute({
      view: nextView,
      assetAccountId: nextView === "assets" && !showUnassignedAssets ? nextAssetAccountId : null,
      assetCategory: nextView === "assets" ? nextAssetCategory : "all",
      unassignedAssets: nextView === "assets" && showUnassignedAssets,
      campaignId: null,
    });
    setAssetFiles([]);
    setAssetUrl("");
    setSocialVideoUrl("");
    setError("");
    setMessage("");
    if (scrollToTop) window.scrollTo(0, 0);
  }

  useEffect(() => {
    function syncRoute() {
      setRoute(readAppRoute());
      setError("");
      setMessage("");
    }
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  useEffect(() => {
    if (!campaignId) {
      setPostsCampaign(null);
      setCampaignPosts([]);
      return;
    }
    if (!token) return;

    const selectedCampaign = campaigns.find((item) => item.id === campaignId);
    if (selectedCampaign) setPostsCampaign(selectedCampaign);

    let active = true;
    async function refreshCampaignPosts() {
      try {
        const posts = await api<ScheduledPost[]>(`/api/campaigns/${campaignId}/posts`, token);
        if (!active) return;
        setCampaignPosts(posts);
        if (posts.some((post) =>
          post.planning_metadata.video_only === true
          && post.asset_id
          && !assets.some((asset) => asset.id === post.asset_id)
        )) {
          await refreshAllAssets(token, true);
        }
      } catch (cause) {
        if (active) setError((cause as Error).message);
      }
    }
    void refreshCampaignPosts();
    const timer = window.setInterval(() => void refreshCampaignPosts(), 5000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token, campaignId, campaigns, assets]);

  useEffect(() => {
    if (!token) return;
    refreshData(token).catch((cause: Error) => setError(cause.message));
  }, [token]);

  useEffect(() => {
    if (!token || view !== "videos") return;
    refreshAllAssets(token).catch((cause: Error) => setError(cause.message || "Media assets could not be loaded."));
  }, [token, view]);

  useEffect(() => {
    if (!token || (view !== "settings" && view !== "history")) return;
    Promise.all([
      api<AccountSettings>("/api/settings", token),
      api<ActivityEvent[]>("/api/history?limit=100", token),
    ]).then(async ([settingsResponse, historyResponse]) => {
      setAccountSettings(settingsResponse);
      setActivityHistory(historyResponse);
      if (isAdmin) {
        const colab = await api<{ instances: Array<{ id: string; label: string; notebook_url: string; enabled: boolean }> }>("/api/admin/colab/config", token);
        setAdminColabInstances(colab.instances);
      }
    }).catch((cause: Error) => setError(cause.message));
  }, [token, view, isAdmin]);

  useEffect(() => {
    const accountId = connectionPairing?.account_id;
    if (!token || !accountId || connectionPairingStatus?.paired) return undefined;
    let active = true;
    const refreshPairStatus = () => api<{ paired: boolean; paired_at: string | null }>(
      `/api/settings/connection-qr/${accountId}/status`,
      token,
    ).then((result) => {
      if (active) setConnectionPairingStatus(result);
    }).catch(() => undefined);
    void refreshPairStatus();
    const timer = window.setInterval(refreshPairStatus, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token, connectionPairing?.account_id, connectionPairingStatus?.paired]);

  function addColabInstance() {
    setAdminColabInstances((current) => [
      ...current,
      { id: `colab-${current.length + 1}`, label: `Colab ${current.length + 1}`, notebook_url: "", enabled: true },
    ]);
  }

  async function saveAdminColabConfig() {
    setSettingsBusy(true);
    setError("");
    try {
      const saved = await api<{ instances: Array<{ id: string; label: string; notebook_url: string; enabled: boolean }> }>(
        "/api/admin/colab/config",
        token,
        { method: "PUT", body: JSON.stringify({ instances: adminColabInstances }) },
      );
      setAdminColabInstances(saved.instances);
      setMessage("Colab instances saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function uploadAdminColabBrowserState(instanceId: string) {
    const text = adminColabBrowserStates[instanceId]?.trim();
    if (!text) {
      setError("Paste the Playwright storage-state JSON for this Colab instance.");
      return;
    }
    setSettingsBusy(true);
    setError("");
    try {
      const state = JSON.parse(text);
      await api("/api/admin/colab/browser-state", token, {
        method: "PUT",
        body: JSON.stringify({ instance_id: instanceId, storage_state: state }),
      });
      setMessage(`Browser session saved for ${instanceId}.`);
    } catch (cause) {
      setError(cause instanceof SyntaxError ? "The browser-state JSON is invalid." : (cause as Error).message);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function sendTestNotification() {
    setSettingsBusy(true);
    try {
      await api("/api/settings/notifications/test", token, { method: "POST" });
      setActivityHistory(await api<ActivityEvent[]>("/api/history?limit=100", token));
      setMessage("Test push notification sent.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function connectPushNotifications() {
    setSettingsBusy(true);
    setError("");
    try {
      const pushToken = await requestPushToken();
      const saved = await api<AccountSettings>(
        "/api/settings/notifications/push",
        token,
        {
          method: "PUT",
          body: JSON.stringify({
            token: pushToken,
            enabled: true,
            notify_on_publish: accountSettings.notify_on_publish,
            notify_on_failure: accountSettings.notify_on_failure,
            notify_on_needs_attention: accountSettings.notify_on_needs_attention,
          }),
        },
      );
      setAccountSettings(saved);
      setActivityHistory(await api<ActivityEvent[]>("/api/history?limit=100", token));
      setMessage("Push notifications connected. An initial notification was sent.");
    } catch (cause) {
      setError((cause as Error).message || "Push notifications could not be connected.");
    } finally {
      setSettingsBusy(false);
    }
  }

  async function createConnectionPairing(accountId: string) {
    setSettingsBusy(true);
    try {
      setConnectionPairing(await api<ConnectionPairing>(`/api/settings/connection-qr/${accountId}`, token, { method: "POST" }));
      setConnectionPairingStatus({ paired: false, paired_at: null });
      setActivityHistory(await api<ActivityEvent[]>("/api/history?limit=100", token));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSettingsBusy(false);
    }
  }

  async function redeemDevicePairing() {
    if (!pairingPrompt) return;
    setSettingsBusy(true);
    setError("");
    try {
      await api("/api/settings/connection-pairing/redeem", token, {
        method: "POST",
        body: JSON.stringify(pairingPrompt),
      });
      setPairingPrompt(null);
      const url = new URL(window.location.href);
      url.searchParams.delete("pairing_account");
      url.searchParams.delete("pairing_code");
      window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      setActivityHistory(await api<ActivityEvent[]>("/api/history?limit=100", token));
      setMessage("This device is paired with your account.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSettingsBusy(false);
    }
  }

  useEffect(() => {
    if (!token || (view !== "campaigns" && view !== "videos") || assetsLoaded) return undefined;
    let active = true;
    api<MarketingAsset[]>("/api/assets", token)
      .then((nextAssets) => {
        if (!active) return;
        setAssets(nextAssets);
        setAssetsLoaded(true);
      })
      .catch((cause: Error) => {
        if (active) setError(cause.message || "Assets could not be loaded.");
      });
    return () => { active = false; };
  }, [token, view, assetsLoaded]);

  useEffect(() => {
    if (!token || view !== "assets" || assetAccountId || unassignedRoute) {
      setAssetIndexLoading(false);
      return undefined;
    }
    let active = true;
    setAssetIndexLoading(true);
    const previews = Promise.all(accounts.map(async (channel) => {
      const query = new URLSearchParams({ account_id: channel.id, limit: "1", visual_only: "true" });
      try {
        const [asset] = await api<MarketingAsset[]>(`/api/assets?${query.toString()}`, token);
        return [channel.id, asset ?? null] as const;
      } catch {
        return [channel.id, null] as const;
      }
    }));
    const unassignedQuery = new URLSearchParams({ unassigned_only: "true", limit: "1" });
    Promise.all([previews, api<MarketingAsset[]>(`/api/assets?${unassignedQuery.toString()}`, token)])
      .then(([previewRows, legacyAssets]) => {
        if (!active) return;
        setAssetPreviews(Object.fromEntries(previewRows));
        setUnassignedPreview(legacyAssets[0] ?? null);
      })
      .catch((cause: Error) => {
        if (active) setError(cause.message || "The asset library could not be loaded.");
      })
      .finally(() => {
        if (active) setAssetIndexLoading(false);
      });
    return () => { active = false; };
  }, [token, view, assetAccountId, unassignedRoute, accounts]);

  useEffect(() => {
    setAssetCategory(routeAssetCategory);
    setAssetOffset(0);
  }, [assetAccountId, unassignedRoute, routeAssetCategory]);

  useEffect(() => {
    if (!token || view !== "assets" || !assetAccountId) return;
    const cacheKey = `asset-folder-counts:${assetAccountId}`;
    const cached = readLocalCacheEnvelope<{ all: number; image: number; audio: number; video: number }>(cacheKey);
    if (cached) setAssetFolderCounts(cached.value);
    let active = true;
    api<{ all: number; image: number; audio: number; video: number }>(
      `/api/assets/folders/${assetAccountId}`,
      token,
    ).then((counts) => {
      if (!active) return;
      setAssetFolderCounts(counts);
      writeLocalCache(cacheKey, counts);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [token, view, assetAccountId]);

  useEffect(() => {
    if (!token || view !== "assets" || !assetAccountId) {
      if (!unassignedRoute) setAssetDetailLoading(false);
      return undefined;
    }
    let active = true;
    setAssetDetailLoading(true);
    setAssetOffset(0);
    const query = new URLSearchParams({
      account_id: assetAccountId,
      media_type: assetCategory,
      limit: "24",
      offset: "0",
    });
    Promise.all([
      api<MarketingAsset[]>(`/api/assets?${query.toString()}`, token),
      api<{ all: number; image: number; audio: number; video: number }>(
        `/api/assets/folders/${assetAccountId}`,
        token,
      ),
    ])
      .then(([folderAssets, counts]) => {
        if (!active) return;
        setAssets((current) => [
          ...current.filter((item) => item.account_id !== assetAccountId),
          ...folderAssets,
        ]);
        setAssetFolderCounts(counts);
        writeLocalCache(`asset-folder-counts:${assetAccountId}`, counts);
        setAssetOffset(folderAssets.length);
        setAssetHasMore(folderAssets.length === 24);
      })
      .catch((cause: Error) => {
        if (active) setError(cause.message || "This channel's assets could not be loaded.");
      })
      .finally(() => {
        if (active) setAssetDetailLoading(false);
      });
    return () => { active = false; };
  }, [token, view, assetAccountId, unassignedRoute, assetCategory]);

  useEffect(() => {
    if (!token || view !== "assets" || !unassignedRoute) {
      if (!assetAccountId) setAssetDetailLoading(false);
      return undefined;
    }
    let active = true;
    setAssetDetailLoading(true);
    setAssetOffset(0);
    const query = new URLSearchParams({ unassigned_only: "true", media_type: assetCategory, limit: "24", offset: "0" });
    api<MarketingAsset[]>(`/api/assets?${query.toString()}`, token)
      .then((nextAssets) => {
        if (active) {
          setUnassignedAssets(nextAssets);
          setAssetOffset(nextAssets.length);
          setAssetHasMore(nextAssets.length === 24);
        }
      })
      .catch((cause: Error) => {
        if (active) setError(cause.message || "Unassigned media could not be loaded.");
      })
      .finally(() => {
        if (active) setAssetDetailLoading(false);
      });
    return () => { active = false; };
  }, [token, view, unassignedRoute, assetAccountId, assetCategory]);

  useEffect(() => {
    const accountId = tiktokSetupAccount?.id;
    if (!token || !accountId || tiktokSession?.connected) return undefined;
    let active = true;
    async function refreshTikTokSession() {
      try {
        const session = await api<{ connected: boolean; expires_at: string | null }>(
          `/api/accounts/${accountId}/browser-session`,
          token,
        );
        if (active) setTikTokSession(session);
      } catch (cause) {
        if (active) setError((current) => current || (cause as Error).message);
      }
    }
    void refreshTikTokSession();
    const timer = window.setInterval(refreshTikTokSession, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token, tiktokSetupAccount?.id, tiktokSession?.connected]);

  useEffect(() => {
    const handlePopState = () => setRoute(readAppRoute());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    async function refreshAutomationStatus() {
      try {
        const [generationResponse, nextPublishingSummary] = await Promise.all([
          api<{ jobs: CampaignGenerationJob[] }>("/api/campaign-generations", token),
          api<PublishingSummary>("/api/publishing/summary", token),
        ]);
        if (active) {
          setGenerationJobs(generationResponse.jobs);
          setPublishingSummary(nextPublishingSummary);
        }
      } catch (cause) {
        if (active) setError((cause as Error).message);
      }
    }
    void refreshAutomationStatus();
    const timer = window.setInterval(refreshAutomationStatus, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token]);

  useEffect(() => {
    let active = true;
    async function checkHealth() {
      try {
        await api<{ status: string }>("/health");
        if (active) setApiHealth("healthy");
      } catch {
        if (active) setApiHealth("unavailable");
      }
    }
    void checkHealth();
    const timer = window.setInterval(checkHealth, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (showCampaignForm) requestCampaignLocation();
  }, [showCampaignForm]);

  async function authenticate(event: React.FormEvent) {
    event.preventDefault();
    if (authMode === "register" && password !== confirmPassword) {
      setAuthError("The passwords do not match.");
      return;
    }
    if (authMode === "register" && !termsAccepted) {
      setAuthError("Please accept the Terms of Service to create an account.");
      return;
    }
    setAuthBusy(true);
    setAuthError("");
    try {
      const result = await api<AuthResponse>(`/api/auth/${authMode}`, undefined, {
        method: "POST",
        body: JSON.stringify({
          email,
          password,
          remember_me: rememberMe,
          ...(authMode === "register" ? { terms_accepted: termsAccepted } : {}),
        }),
      });
      applyAuth(result);
      setEmail(email.trim());
      try {
        const user = await api<{ is_admin: boolean }>("/api/me", result.access_token);
        setIsAdmin(user.is_admin);
      } catch {
        setIsAdmin(false);
      }
      setPassword("");
      setConfirmPassword("");
    } catch (cause) {
      setAuthError((cause as Error).message);
    } finally {
      setAuthBusy(false);
    }
  }

  async function saveAccount(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let credentials: Record<string, string> = {};
      if (account.platform !== "tiktok") {
        try {
          credentials = JSON.parse(account.credentials) as Record<string, string>;
        } catch {
          throw new Error('Enter credentials as JSON, e.g. {"access_token":"…"}');
        }
      }
      const created = await api<SocialAccount>("/api/accounts", token, {
        method: "POST",
        body: JSON.stringify({
          platform: account.platform,
          display_name: account.display_name,
          external_id: account.external_id,
          credentials,
          expires_at: account.expires_at ? new Date(account.expires_at).toISOString() : null,
        }),
      });
      await refreshData(token);
      setShowAccountForm(false);
      setAccount({ platform: "facebook", display_name: "", external_id: "", credentials: "", expires_at: "" });
      setMessage("Channel saved. Configure at least one page-specific AI provider before creating campaigns.");
      await openAISettings(created.id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function openAISettings(accountId: string) {
    setError("");
    setMessage("");
    try {
      const configured = await api<AIProviderConfig[]>(`/api/accounts/${accountId}/ai-providers`, token);
      setSavedAIProviders(configured);
      setAIProviderRows(configured.length
        ? configured.map(({ provider, model, priority }) => ({ provider, model, priority, api_key: "" }))
        : [{ provider: "gemini", model: "gemini-3.5-flash-lite", priority: 1, api_key: "" }]);
      setAiAccountId(accountId);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  function addAIProvider() {
    const available = providerOptions.find((option) => !aiProviderRows.some((row) => row.provider === option.id));
    if (!available) {
      setError("All supported providers are already configured for this page.");
      return;
    }
    setAIProviderRows((rows) => [...rows, {
      provider: available.id,
      model: available.model,
      priority: rows.length + 1,
      api_key: "",
    }]);
    setError("");
  }

  async function saveAISettings(event: React.FormEvent) {
    event.preventDefault();
    if (!aiAccountId || aiProviderRows.length === 0) {
      setError("Keep at least one verified AI provider configured for this page.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const remaining = new Set(aiProviderRows.map((row) => row.provider));
      for (const saved of savedAIProviders) {
        if (!remaining.has(saved.provider)) {
          await api(`/api/accounts/${aiAccountId}/ai-providers/${saved.provider}`, token, { method: "DELETE" });
        }
      }
      for (const row of aiProviderRows) {
        await api<AIProviderConfig>(`/api/accounts/${aiAccountId}/ai-providers/${row.provider}`, token, {
          method: "PUT",
          body: JSON.stringify({
            model: row.model,
            priority: row.priority,
            ...(row.api_key ? { api_key: row.api_key } : {}),
          }),
        });
      }
      setSavedAIProviders(await api<AIProviderConfig[]>(`/api/accounts/${aiAccountId}/ai-providers`, token));
      setAIProviderRows((rows) => rows.map((row) => ({ ...row, api_key: "" })));
      setAiAccountId(null);
      setMessage("Provider keys verified and saved encrypted for this page. They are never sent to Hugging Face.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openProfileSettings(item: SocialAccount) {
    setProfileAccount(item);
    setProfileDraft(item.profile);
    setNewsSourceText(item.profile.news_source_urls.join("\n"));
    setError("");
    setMessage("");
  }

  async function openTikTokSetup(item: SocialAccount) {
    setTikTokSetupAccount(item);
    setTikTokSession(null);
    setTikTokCheck(null);
    setError("");
  }

  async function checkTikTokConnection() {
    if (!tiktokSetupAccount) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ ready: boolean; message: string }>(
        `/api/accounts/${tiktokSetupAccount.id}/browser-session/check`,
        token,
        { method: "POST" },
      );
      setTikTokCheck(result);
      if (result.ready) setMessage(result.message);
      else setError(result.message);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveProfileSettings(event: React.FormEvent) {
    event.preventDefault();
    if (!profileAccount || !profileDraft) return;
    setBusy(true);
    setError("");
    try {
      await api<SocialAccount>(`/api/accounts/${profileAccount.id}/profile`, token, {
        method: "PUT",
        body: JSON.stringify({
          ...profileDraft,
          news_source_urls: newsSourceText.split("\n").map((value) => value.trim()).filter(Boolean),
        }),
      });
      await refreshData(token);
      await refreshAllAssets(token, true);
      setProfileAccount(null);
      setProfileDraft(null);
      setMessage("Page profile preferences and writing-style guide saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function learnWritingStyle() {
    if (!profileAccount) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ account: SocialAccount; sampled_posts: number }>(
        `/api/accounts/${profileAccount.id}/writing-style/learn`,
        token,
        { method: "POST", body: JSON.stringify({ sample_size: 100 }) },
      );
      setAccounts((current) => current.map((item) => item.id === result.account.id ? result.account : item));
      setProfileAccount(result.account);
      setProfileDraft((current) => current
        ? { ...current, writing_style: result.account.profile.writing_style }
        : result.account.profile);
      setMessage(`Learned a writing style from ${result.sampled_posts} recent posts. Review or edit it below.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveCampaign(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const specificTimes = campaign.specific_times
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      await api("/api/campaigns", token, {
        method: "POST",
        body: JSON.stringify({
          name: campaign.name,
          objective: campaign.objective,
          strategies: campaign.strategies,
          tone: campaign.tone,
          geography: campaign.geography,
          starts_at: new Date(campaign.starts_at).toISOString(),
          ends_at: new Date(campaign.ends_at).toISOString(),
          timezone: campaign.timezone,
          account_ids: campaign.account_ids,
          planning_preferences: {
            schedule_mode: campaign.schedule_mode,
            specific_times: campaign.schedule_mode === "specific_times" ? specificTimes : [],
            latitude: campaign.latitude.trim() ? Number(campaign.latitude) : null,
            longitude: campaign.longitude.trim() ? Number(campaign.longitude) : null,
            image_source: campaign.image_source,
            media_source: campaign.media_source,
            campaign_format: campaign.campaign_format,
            faith_guidance: campaign.faith_guidance,
          },
        }),
      });
      await refreshData(token);
      setShowCampaignForm(false);
      setMessage("Campaign saved. Schedule approved posts for its selected channels.");
    } catch (cause) {
      setError((cause as Error).message || "Campaign could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  function openScheduleForm(item: Campaign) {
    const firstAccount = item.account_ids[0] ?? "";
    const date = new Date(item.starts_at);
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    setScheduleForm({
      account_id: firstAccount,
      asset_id: "",
      text: "",
      scheduled_at: date.toISOString().slice(0, 16),
    });
    setScheduleCampaign(item);
    setError("");
  }

  async function generateCampaignPlan(item: Campaign, rolling = false) {
    setBusy(true);
    setPlanningCampaignId(item.id);
    setError("");
    setMessage("");
    try {
      const result = await api<CampaignGenerationJob>(
        `/api/campaigns/${item.id}/generate-plan/queue`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            days: 7,
            offset_days: 0,
            posts_per_day: postsPerDay,
            rolling_generation: rolling,
            auto_approve: autoApprovePosts,
          }),
        },
      );
      await refreshData(token);
      setMessage(result.rolling_generation
        ? `Campaign generation for “${item.name}” started. GPD is creating the first seven-day batch and will continue on the rolling schedule.`
        : `Campaign generation for “${item.name}” started. GPD is creating the seven-day plan now.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      setPlanningCampaignId("");
    }
  }

  async function resumeCampaignGeneration(item: Campaign) {
    setBusy(true);
    setPlanningCampaignId(item.id);
    setError("");
    setMessage("");
    try {
      await api<CampaignGenerationJob>(`/api/campaign-generations/${item.id}/resume`, token, {
        method: "POST",
      });
      await refreshData(token);
      setMessage(`Rolling generation for “${item.name}” has been resumed from its next ungenerated batch. The worker will process it on its next run.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
      setPlanningCampaignId("");
    }
  }

  async function openCampaignPosts(item: Campaign) {
    setError("");
    try {
      const posts = await api<ScheduledPost[]>(`/api/campaigns/${item.id}/posts`, token);
      setCampaignPosts(posts);
      setPostsCampaign(item);
      window.history.pushState({}, "", `/campaigns/${encodeURIComponent(item.id)}`);
      setRoute({ view: "campaigns", assetAccountId: null, assetCategory: "all", unassignedAssets: false, campaignId: item.id });
      window.scrollTo(0, 0);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function convertCampaignToVideo(item: Campaign) {
    if (!window.confirm("Convert queued image posts in this campaign into branded short videos with text as narration and a final CTA frame? This removes the queued image posts and replaces them with video render jobs.")) return;
    setBusy(true);
    setError("");
    try {
      const hasTikTok = item.account_ids.some((id) => accounts.find((channel) => channel.id === id)?.platform === "tiktok");
      const ctaHandle = window.prompt("CTA channel handle or name (optional)", hasTikTok ? "@yourchannel" : "")?.trim() || "";
      const ctaUrl = window.prompt("CTA channel or website URL (optional)", "")?.trim() || "";
      const result = await api<{ converted_posts: number; media_jobs: unknown[] }>(`/api/campaigns/${item.id}/convert-to-video`, token, {
        method: "POST",
        body: JSON.stringify({
          final_seconds: 15,
          language: "English",
          tone: "Warm and reassuring",
          cta_platform: hasTikTok ? "TikTok" : null,
          cta_handle: ctaHandle,
          cta_url: ctaUrl,
          consent_confirmed: true,
        }),
      });
      await refreshData(token);
      setMessage(`Converted ${result.converted_posts} image post${result.converted_posts === 1 ? "" : "s"} into short video render jobs.`);
      navigateTo("videos");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteCampaign(item: Campaign) {
    if (!window.confirm(`Delete “${item.name}” and its scheduled posts? This cannot be undone. Generated assets will remain in your library.`)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/campaigns/${item.id}`, token, { method: "DELETE" });
      setPostsCampaign((current) => current?.id === item.id ? null : current);
      setCampaignPosts((current) => current.filter((post) => post.campaign_id !== item.id));
      await refreshData(token);
      if (campaignId === item.id) navigateTo("campaigns");
      setMessage(`Campaign “${item.name}” deleted. Its generated assets remain available.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function approvePost(post: ScheduledPost) {
    if (!postsCampaign) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/campaigns/${postsCampaign.id}/posts/${post.id}/approve`, token, { method: "POST" });
      setCampaignPosts(await api<ScheduledPost[]>(`/api/campaigns/${postsCampaign.id}/posts`, token));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removePost(post: ScheduledPost) {
    if (!postsCampaign) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/campaigns/${postsCampaign.id}/posts/${post.id}`, token, { method: "DELETE" });
      setCampaignPosts((items) => items.filter((item) => item.id !== post.id));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function retryPost(post: ScheduledPost) {
    if (!postsCampaign) return;
    if (!window.confirm("Retry this post now? If TikTok submitted it but confirmation failed, retrying could create a duplicate.")) return;
    setBusy(true);
    setError("");
    try {
      await api<ScheduledPost>(`/api/campaigns/${postsCampaign.id}/posts/${post.id}/retry`, token, { method: "POST" });
      setCampaignPosts(await api<ScheduledPost[]>(`/api/campaigns/${postsCampaign.id}/posts`, token));
      setMessage("The post was re-queued and will be picked up by the publishing worker.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function generateScheduledCopy() {
    if (!scheduleCampaign || !scheduleForm.account_id) {
      setError("Choose a campaign channel before generating copy.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const channel = accounts.find((item) => item.id === scheduleForm.account_id);
      const asset = assets.find((item) => item.id === scheduleForm.asset_id);
      const result = await api<{ text: string; provider: LLMProvider; model: string }>(
        `/api/accounts/${scheduleForm.account_id}/ai/generate`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            prompt: [
              `Write a social post for ${channel?.platform ?? "this page"}.`,
              `Campaign: ${scheduleCampaign.name}.`,
              `Objective: ${scheduleCampaign.objective}.`,
              `Marketing strategies: ${scheduleCampaign.strategies.join(", ")}.`,
              `Page voice: ${scheduleCampaign.tone}.`,
              asset ? `Use this asset context: ${asset.description}. Labels: ${asset.labels.join(", ")}.` : "",
              "Use only facts in the brief, avoid unsupported claims, keep it natural, and return only the post copy.",
            ].filter(Boolean).join("\n"),
          }),
        },
      );
      setScheduleForm((form) => ({ ...form, text: result.text }));
      setMessage(`Copy generated with ${result.provider} (${result.model}); review it before scheduling.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveScheduledPost(event: React.FormEvent) {
    event.preventDefault();
    if (!scheduleCampaign) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/campaigns/${scheduleCampaign.id}/posts`, token, {
        method: "POST",
        body: JSON.stringify({
          ...scheduleForm,
          asset_id: scheduleForm.asset_id || null,
          scheduled_at: new Date(scheduleForm.scheduled_at).toISOString(),
          idempotency_key: crypto.randomUUID(),
        }),
      });
      setScheduleCampaign(null);
      setMessage("Post queued for the selected time. The publishing worker will report its outcome.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnectAccount(id: string) {
    if (!window.confirm("Disconnect this social account? Scheduled posts for this channel will no longer run.")) return;
    setError("");
    try {
      await api(`/api/accounts/${id}`, token, { method: "DELETE" });
      await refreshData(token);
      setMessage("Channel disconnected.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function validateAccount(id: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ display_name: string; verified_at: string }>(`/api/accounts/${id}/validate`, token, { method: "POST" });
      await refreshData(token);
      setMessage(`${result.display_name} credentials verified with the platform.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function uploadAsset(event: React.FormEvent) {
    event.preventDefault();
    if (!assetFiles.length || !assetAccountId) {
      setError("Choose the page that owns this media before uploading.");
      return;
    }
    const files = assetFiles;
    let uploadedCount = 0;
    const failures: string[] = [];
    setAssetAction("upload");
    setError("");
    setMessage("");
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setAssetProgress(`Uploading ${index + 1} of ${files.length}: ${file.name}`);
        try {
          const intent = await api<CloudinaryUploadIntent>("/api/assets/upload-signature", token, {
            method: "POST",
            body: JSON.stringify({
              account_id: assetAccountId,
              media_type: file.type,
              original_name: file.name,
              file_size: file.size,
            }),
          });
          const uploaded = await uploadToCloudinary(file, intent);
          await api<MarketingAsset>("/api/assets/complete", token, {
            method: "POST",
            body: JSON.stringify({
              public_id: uploaded.public_id,
              version: uploaded.version,
              signature: uploaded.signature,
              resource_type: uploaded.resource_type,
              original_name: file.name,
              account_id: assetAccountId,
            }),
          });
          uploadedCount += 1;
        } catch (cause) {
          failures.push(`${file.name}: ${(cause as Error).message}`);
        }
      }
      await refreshAccountAssets(token, assetAccountId);
      setAssetFiles([]);
      if (assetInputRef.current) assetInputRef.current.value = "";
      if (failures.length) {
        const failedNames = failures.slice(0, 3).join("; ");
        const moreFailures = failures.length > 3 ? `; and ${failures.length - 3} more` : "";
        setError(`Uploaded and analyzed ${uploadedCount} of ${files.length} files. ${failures.length} failed: ${failedNames}${moreFailures}`);
      } else {
        setMessage(`Uploaded and analyzed ${uploadedCount} media file${uploadedCount === 1 ? "" : "s"} with Cloudinary and the Hugging Face inference service.`);
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setAssetProgress("");
      setAssetAction(null);
    }
  }

  async function importMediaFromUrl(accountId: string, url: string, originalName: string) {
    const intent = await api<CloudinaryUploadIntent>("/api/assets/from-url", token, {
      method: "POST",
      body: JSON.stringify({ account_id: accountId, url }),
    });
    const uploaded = await uploadToCloudinary(url, intent);
    return api<MarketingAsset>("/api/assets/complete", token, {
      method: "POST",
      body: JSON.stringify({
        public_id: uploaded.public_id,
        version: uploaded.version,
        signature: uploaded.signature,
        resource_type: uploaded.resource_type,
        original_name: originalName,
        account_id: accountId,
      }),
    });
  }

  async function importAssetFromUrl(event: React.FormEvent) {
    event.preventDefault();
    if (!assetAccountId) {
      setError("Choose the page that owns this media before importing.");
      return;
    }
    setAssetAction("url");
    setError("");
    setMessage("");
    try {
      const originalName = decodeURIComponent(new URL(assetUrl).pathname.split("/").pop() || "external-media");
      await importMediaFromUrl(assetAccountId, assetUrl, originalName);
      await refreshAccountAssets(token, assetAccountId);
      setAssetUrl("");
      setMessage("Linked media uploaded to Cloudinary and analyzed by the Hugging Face inference service.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setAssetAction(null);
    }
  }

  async function createImageAudioVideo(event: React.FormEvent) {
    event.preventDefault();
    if (!assetAccountId || !imageAudioImageId || (!imageAudioAudioId && !imageAudioAudioUrl.trim())) {
      setError("Choose one image and one audio source for this channel.");
      return;
    }
    setAssetAction("image-audio");
    setError("");
    setMessage("");
    try {
      let audioAssetId = imageAudioAudioId;
      if (!audioAssetId && imageAudioAudioUrl.trim()) {
        const audioUrl = imageAudioAudioUrl.trim();
        const originalName = decodeURIComponent(new URL(audioUrl).pathname.split("/").pop() || "external-audio");
        const importedAudio = await importMediaFromUrl(assetAccountId, audioUrl, originalName);
        if (!importedAudio.media_type.startsWith("audio/")) {
          throw new Error("The web source did not resolve to a supported audio file.");
        }
        audioAssetId = importedAudio.id;
        setImageAudioAudioId(importedAudio.id);
      }

      await api<MarketingAsset>("/api/assets/image-audio-video", token, {
        method: "POST",
        body: JSON.stringify({
          account_id: assetAccountId,
          image_asset_id: imageAudioImageId,
          audio_asset_id: audioAssetId,
          duration_seconds: imageAudioDuration,
          overlay_text: imageAudioOverlay,
        }),
      });
      await refreshAccountAssets(token, assetAccountId);
      setImageAudioImageId("");
      setImageAudioAudioId("");
      setImageAudioAudioUrl("");
      setImageAudioOverlay("");
      setMessage("Created a vertical 15–60 second image-and-audio video for this channel.");
    } catch (cause) {
      setError((cause as Error).message || "The image-and-audio video could not be created.");
    } finally {
      setAssetAction(null);
    }
  }

  async function importSocialVideo(event: React.FormEvent) {
    event.preventDefault();
    if (!assetAccountId || !socialVideoUrl.trim()) {
      setError("Choose a channel and enter a YouTube, TikTok, or Facebook video link.");
      return;
    }
    setAssetAction("social-video");
    setError("");
    setMessage("");
    try {
      await api<MarketingAsset>("/api/assets/social-video", token, {
        method: "POST",
        body: JSON.stringify({ account_id: assetAccountId, url: socialVideoUrl.trim() }),
      });
      await refreshAccountAssets(token, assetAccountId);
      setSocialVideoUrl("");
      setMessage("Social video downloaded, transcribed, and added as an original reusable source.");
    } catch (cause) {
      setError((cause as Error).message || "The social video could not be imported.");
    } finally {
      setAssetAction(null);
    }
  }

  async function importFacebookGallery() {
    const pageAccount = accounts.find((item) => item.id === assetAccountId);
    if (!pageAccount || pageAccount.platform !== "facebook") {
      setError("Choose a Facebook Page before importing its photo gallery.");
      return;
    }
    if (!window.confirm(`Import all uploaded photos from ${pageAccount.display_name}? This can take time. Photos already imported to this page will be skipped.`)) return;

    const knownNames = new Set(
      assets
        .filter((item) => item.account_id === pageAccount.id)
        .map((item) => item.original_name),
    );
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let pageNumber = 1;
    let photoCount = 0;
    let importedCount = 0;
    let skippedCount = 0;
    const failures: string[] = [];
    let operationError = "";
    setAssetAction("facebook-gallery");
    setError("");
    setMessage("");
    try {
      do {
        setAssetProgress(`Loading Facebook Page photos · page ${pageNumber}`);
        const query = new URLSearchParams({ limit: "50" });
        if (cursor) query.set("after", cursor);
        const page = await api<FacebookGalleryPage>(
          `/api/accounts/${pageAccount.id}/facebook-gallery?${query.toString()}`,
          token,
        );
        for (const photo of page.photos) {
          photoCount += 1;
          const originalName = `facebook-photo-${photo.id}.jpg`;
          if (knownNames.has(originalName)) {
            skippedCount += 1;
            continue;
          }
          setAssetProgress(`Importing Page photo ${photoCount}${page.next_cursor ? " · more photos available" : ""}`);
          try {
            await importMediaFromUrl(pageAccount.id, photo.image_url, originalName);
            knownNames.add(originalName);
            importedCount += 1;
          } catch (cause) {
            failures.push(`Photo ${photo.id}: ${(cause as Error).message}`);
          }
        }
        cursor = page.next_cursor ?? undefined;
        if (cursor && seenCursors.has(cursor)) {
          operationError = "Facebook returned a repeated gallery page cursor, so the import stopped to avoid looping.";
          break;
        }
        if (cursor) seenCursors.add(cursor);
        pageNumber += 1;
      } while (cursor);
    } catch (cause) {
      operationError = (cause as Error).message;
    }

    if (importedCount) {
      try {
        await refreshAccountAssets(token, pageAccount.id);
      } catch (cause) {
        operationError = [operationError, `The import finished but the asset library could not refresh: ${(cause as Error).message}`]
          .filter(Boolean)
          .join(" ");
      }
    }
    const summary = `Imported ${importedCount} photo${importedCount === 1 ? "" : "s"}; skipped ${skippedCount} already in the library.`;
    if (operationError || failures.length) {
      const failedNames = failures.slice(0, 3).join("; ");
      const moreFailures = failures.length > 3 ? `; and ${failures.length - 3} more` : "";
      setError(`${operationError ? `${operationError} ` : ""}${summary}${failures.length ? ` ${failures.length} photos failed: ${failedNames}${moreFailures}` : ""}`);
    } else if (photoCount === 0) {
      setMessage("Facebook did not return any uploaded Page photos.");
    } else {
      setMessage(summary);
    }
    setAssetProgress("");
    setAssetAction(null);
  }

  async function assignAssetToAccount(asset: MarketingAsset) {
    const accountId = assetAssignmentAccounts[asset.id];
    if (!accountId) {
      setError("Choose a page before assigning this existing asset.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api<MarketingAsset>(`/api/assets/${asset.id}/account`, token, {
        method: "PUT",
        body: JSON.stringify({ account_id: accountId }),
      });
      setAssets((current) => current.map((item) => item.id === asset.id
        ? { ...item, account_id: accountId }
        : item));
      setUnassignedAssets((current) => current.filter((item) => item.id !== asset.id));
      await refreshAccountAssets(token, accountId);
      setMessage(`“${asset.original_name}” is now organized under ${accounts.find((item) => item.id === accountId)?.display_name ?? "the selected page"}.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function renderAssetCard(item: MarketingAsset) {
    const mediaKind = item.media_type.startsWith("video/")
      ? "Video"
      : item.media_type.startsWith("audio/")
        ? "Audio"
        : "Image";
    return (
      <article className="asset-card" key={item.id}>
        {item.analysis_status === "needs_reupload"
          ? <div className="asset-unavailable">This asset is in the previous storage provider. Re-upload it to Cloudinary to use it.</div>
          : item.media_type.startsWith("video/")
            ? <video controls playsInline preload="metadata" aria-label={item.description || item.original_name}><source src={item.download_url} type={item.media_type} /></video>
            : item.media_type.startsWith("audio/")
              ? <div className="asset-audio-frame"><audio controls preload="metadata" aria-label={item.description || item.original_name}><source src={item.download_url} type={item.media_type} /></audio></div>
            : <img src={item.download_url} alt={item.description || item.original_name} />}
        <div className="asset-card-copy">
          <div className="asset-card-title"><b>{item.original_name}</b><span>{mediaKind}</span></div>
          <small className="asset-description">{item.description}</small>
          <small>{item.analysis_status === "complete" ? item.labels.slice(0, 5).join(" · ") : item.analysis_status === "needs_reupload" ? "Re-upload required" : "Analysis pending"}</small>
        </div>
        {item.account_id === null && accounts.length > 0 && (
          <div className="asset-assignment">
            <label htmlFor={`asset-account-${item.id}`}>Assign legacy asset to a page</label>
            <select
              id={`asset-account-${item.id}`}
              value={assetAssignmentAccounts[item.id] ?? ""}
              onChange={(event) => setAssetAssignmentAccounts((current) => ({ ...current, [item.id]: event.target.value }))}
            >
              <option value="">Choose page</option>
              {accounts.map((channel) => <option value={channel.id} key={channel.id}>{channel.display_name} · {channel.platform}</option>)}
            </select>
            <button type="button" className="button secondary" disabled={busy || !assetAssignmentAccounts[item.id]} onClick={() => assignAssetToAccount(item)}>Assign to page</button>
          </div>
        )}
      </article>
    );
  }

  async function signOut() {
    try {
      await api<void>("/api/auth/logout", undefined, { method: "POST" });
    } catch (cause) {
      setAuthError(`Signed out on this device, but the server could not revoke the remembered session: ${(cause as Error).message}`);
    } finally {
      ["accounts", "campaigns", "assets"].forEach((key) => window.localStorage.removeItem("gpd-cache-v1:" + key));
      setToken("");
      setTokenExpiresAt(0);
      setAccounts([]);
      setCampaigns([]);
      setAssets([]);
      setUnassignedAssets([]);
      setSocialVideoUrl("");
      setAssetPreviews({});
      setAssetsLoaded(false);
      setGenerationJobs([]);
      setPublishingSummary({ scheduled: 0, processing: 0, published: 0, failed: 0, needs_attention: 0 });
      setEmail("");
      setIsAdmin(false);
      navigateTo("overview", null, true);
    }
  }

  if (legalPage) {
    return (
      <>
        <LegalPage page={legalPage} onNavigate={openLegalPage} onBack={closeLegalPage} />
        <CookieNotice onOpenPolicy={() => openLegalPage("cookies")} />
      </>
    );
  }

  if (authRestoring) {
    return (
      <div className="auth-page" aria-busy="true">
        <main className="auth-card" role="status" aria-live="polite">
          <LoaderCircle className="spin" size={22} aria-hidden="true" />
          <p>Checking for a saved sign-in…</p>
        </main>
        <CookieNotice onOpenPolicy={() => openLegalPage("cookies")} />
      </div>
    );
  }

  if (!token) {
    return (
      <div className="auth-page">
        <a className="skip-link" href="#auth-form">Skip to sign-in form</a>
        <div className="auth-brand"><span className="brand-icon" aria-hidden="true">g</span><span><b>GPD Studio</b><small>Marketing, made meaningful.</small></span></div>
        <main className="auth-card" id="auth-form">
          <div className="auth-eyebrow"><Sparkles size={14} aria-hidden="true" /> YOUR SOCIAL WORKSPACE</div>
          <h1>{authMode === "login" ? "Welcome back." : "Create your studio."}</h1>
          <p>Plan thoughtful campaigns and bring every channel into one place.</p>
          <form onSubmit={authenticate} className="stack-form" aria-busy={authBusy}>
            <label htmlFor="auth-email">Email address<input id="auth-email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label htmlFor="auth-password">Password</label>
            <div className="password-field">
              <input
                id="auth-password"
                type={showPasswords ? "text" : "password"}
                autoComplete={authMode === "login" ? "current-password" : "new-password"}
                minLength={authMode === "register" ? 12 : undefined}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-describedby={authMode === "register" ? "password-guidance" : undefined}
              />
              <button
                className="password-toggle"
                type="button"
                aria-label={showPasswords ? "Hide password" : "Show password"}
                aria-pressed={showPasswords}
                onClick={() => setShowPasswords((visible) => !visible)}
              >
                {showPasswords ? "Hide" : "Show"}
              </button>
            </div>
            {authMode === "register" && (
              <>
                <small id="password-guidance" className="auth-guidance">
                  Use at least 12 characters, including an uppercase letter, a lowercase letter, and a number.
                </small>
                <label htmlFor="auth-confirm-password">Confirm password</label>
                <input
                  id="auth-confirm-password"
                  type={showPasswords ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  aria-invalid={!!confirmPassword && password !== confirmPassword}
                  aria-describedby={confirmPassword && password !== confirmPassword ? "password-mismatch" : undefined}
                />
                {!!confirmPassword && password !== confirmPassword && (
                  <small id="password-mismatch" className="error-text" role="alert">
                    The passwords do not match.
                  </small>
                )}
              </>
            )}
            <label className="auth-check-row">
              <input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />
              <span>Remember me on this device</span>
            </label>
            <small className="auth-guidance">
              When selected, your secure session lasts until you sign out or is inactive for 400 days.
            </small>
            {authMode === "register" && (
              <div className="auth-terms">
                <p>Review the <a href="/?legal=terms" onClick={(event) => { event.preventDefault(); openLegalPage("terms"); }}>Terms of Service</a> and <a href="/?legal=privacy" onClick={(event) => { event.preventDefault(); openLegalPage("privacy"); }}>Privacy Policy</a>.</p>
                <label className="auth-check-row">
                  <input
                    type="checkbox"
                    required
                    checked={termsAccepted}
                    onChange={(event) => setTermsAccepted(event.target.checked)}
                  />
                  <span>I agree to the Terms of Service and acknowledge the Privacy Policy.</span>
                </label>
              </div>
            )}
            {authError && <p className="error-text" role="alert" aria-live="assertive">{authError}</p>}
            <button className="button primary wide" type="submit" disabled={authBusy || (authMode === "register" && password !== confirmPassword)}>
              {authBusy ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : null}
              {authMode === "login" ? "Sign in" : "Create account"}
              {!authBusy && <ArrowRight size={16} aria-hidden="true" />}
            </button>
          </form>
          <button className="auth-switch" type="button" onClick={() => {
            setAuthMode(authMode === "login" ? "register" : "login");
            setAuthError("");
            setConfirmPassword("");
            setTermsAccepted(false);
          }}>
            {authMode === "login" ? "New to GPD Studio? Create an account" : "Already have an account? Sign in"}
          </button>
          <div className="auth-security"><LockKeyhole size={13} aria-hidden="true" /> Channel credentials are encrypted at rest.</div>
          <LegalLinks onNavigate={openLegalPage} />
        </main>
        <div className="auth-orbit orbit-one" aria-hidden="true" /><div className="auth-orbit orbit-two" aria-hidden="true" />
        <CookieNotice onOpenPolicy={() => openLegalPage("cookies")} />
      </div>
    );
  }

  return (
    <div className="app-layout">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <aside className="sidebar">
        <a className="brand" href="/overview" onClick={(event) => { event.preventDefault(); navigateTo("overview"); }}><span className="brand-icon">g</span><span><b>GPD Studio</b><small>Marketing workspace</small></span></a>
        <div className="side-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          <button type="button" aria-current={view === "overview" ? "page" : undefined} className={view === "overview" ? "selected" : ""} onClick={() => navigateTo("overview")}><Target size={17} aria-hidden="true" /> Overview</button>
          <button type="button" aria-current={view === "channels" ? "page" : undefined} className={view === "channels" ? "selected" : ""} onClick={() => navigateTo("channels")}><Send size={17} aria-hidden="true" /> Channels <span className="nav-count">{accounts.length}</span></button>
          <button type="button" aria-current={view === "campaigns" ? "page" : undefined} className={view === "campaigns" ? "selected" : ""} onClick={() => navigateTo("campaigns")}><CalendarDays size={17} aria-hidden="true" /> Campaigns <span className="nav-count">{campaigns.length}</span></button>
          <button type="button" aria-current={view === "videos" ? "page" : undefined} className={view === "videos" ? "selected" : ""} onClick={() => navigateTo("videos")}><Video size={17} aria-hidden="true" /> Video studio</button>
          <button type="button" aria-current={view === "assets" ? "page" : undefined} className={view === "assets" ? "selected" : ""} onClick={() => navigateTo("assets")}><FileImage size={17} aria-hidden="true" /> Assets <span className="nav-count">{assetCount ?? ""}</span></button>
          <button type="button" aria-current={view === "settings" || view === "history" ? "page" : undefined} className={view === "settings" || view === "history" ? "selected" : ""} onClick={() => navigateTo("settings")}><Settings2 size={17} aria-hidden="true" /> Settings</button>
        </nav>
        <div className="sidebar-fill" />
        <div className="side-note"><Sparkles size={15} /><b>Better stories, together.</b><p>One calm place to plan your next good idea.</p></div>
        <button className="profile-button" onClick={signOut}><span className="profile-avatar">{email.slice(0, 1).toUpperCase() || "G"}</span><span><b>{email || "Your workspace"}</b><small>Sign out</small></span><LogOut size={15} /></button>
      </aside>

      <main className="main-area" id="main-content" tabIndex={-1}>
        <header className="topbar">
          <div className="top-crumb">Workspace <span>/</span> <b>{view === "assets" ? unassignedRoute ? "Assets / Unassigned" : assetChannel ? `Assets / ${assetChannel.display_name}` : "Assets" : view === "history" ? "Settings / History" : view[0].toUpperCase() + view.slice(1)}</b></div>
          <div className="top-actions"><div className={`system-status ${apiHealth}`} role="status" aria-live="polite"><i aria-hidden="true" />{apiHealth === "healthy" ? "API healthy" : apiHealth === "checking" ? "Checking API" : "API unavailable"}</div><a className="icon-button" href="mailto:albertmkwanda@gmail.com?subject=GPD%20Studio%20help" aria-label="Email GPD Studio support"><CircleHelp size={17} aria-hidden="true" /></a><span className="top-avatar" role="img" aria-label={`Signed in as ${email}`}>{email.slice(0, 1).toUpperCase() || "G"}</span></div>
        </header>

        <div className={
          view === "videos"
            ? "page-content page-content-video-studio"
            : view === "campaigns"
              ? "page-content page-content-campaigns"
              : view === "settings" || view === "history"
                ? "page-content page-content-account"
                : "page-content"
        }>
          <section className={campaignId || view === "settings" || view === "history" ? "welcome-row dedicated-route-welcome" : "welcome-row"}>
            <div><div className="eyebrow"><span /> THE WORK BEHIND THE GOOD WORK</div><h1>{view === "overview" ? "Make your next move." : view === "channels" ? "Your channels, together." : view === "campaigns" ? "Campaigns with intention." : view === "videos" ? "Make the whole story move." : view === "settings" ? "Your account, in one place." : view === "history" ? "Your account history." : unassignedRoute ? "Unassigned media." : assetChannel ? `Media for ${assetChannel.display_name}.` : "Your media, organized."}</h1><p>{view === "videos" ? "Create page-branded motion videos, add music, and schedule each finished story." : view === "settings" ? "Manage notifications and channel connections." : view === "history" ? "Review the account changes recorded across this workspace." : view === "assets" ? unassignedRoute ? "Review older assets and move each one into a channel library." : assetChannel ? "Browse, upload, and organize media for this channel." : "Choose a channel or unassigned folder to browse media." : "Build a consistent voice, connect the right people, and grow with purpose."}</p></div>
            <div className="date-chip"><CalendarDays size={15} /> {new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date())}</div>
          </section>

          {(error || message) && <div className={`notice ${error ? "notice-error" : ""}`} role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"}><span>{error || message}</span><button type="button" aria-label="Dismiss notification" onClick={() => { setError(""); setMessage(""); }}><X size={15} aria-hidden="true" /></button></div>}

          {view !== "settings" && view !== "history" && <div className="metric-grid">
            <article className="metric-card"><span className="metric-icon green"><Send size={17} /></span><span className="metric-label">SAVED CHANNELS</span><strong>{accounts.length}<small> / 4</small></strong><p>{channelCount} platforms represented</p></article>
            <article className="metric-card"><span className="metric-icon lilac"><CalendarDays size={17} /></span><span className="metric-label">ACTIVE CAMPAIGNS</span><strong>{campaigns.length}</strong><p>Across your connected pages</p></article>
            <article className="metric-card"><span className="metric-icon amber"><Clock3 size={17} /></span><span className="metric-label">SCHEDULED POSTS</span><strong>{publishingSummary.scheduled + publishingSummary.processing}</strong><p>{publishingSummary.published} published · {publishingSummary.needs_attention + publishingSummary.failed} need attention</p></article>
            <article className="metric-card"><span className="metric-icon rose"><HeartHandshake size={17} /></span><span className="metric-label">ASSETS ANALYZED</span><strong>{assetCount ?? "—"}</strong><p>{assetCount === null ? "Counting available assets" : "Images described and labeled"}</p></article>
          </div>}

          <section className={`content-card${campaignId ? " workspace-detail-card" : ""}${view === "settings" || view === "history" ? " account-detail-card" : ""}`}>
            {(campaignId || view === "settings" || view === "history") ? null : <div className="section-head">
              <div><div className="section-kicker">YOUR WORKSPACE</div><h2>{view === "channels" ? "Connected channels" : view === "campaigns" ? "Your campaigns" : view === "videos" ? "Video studio" : view === "assets" ? unassignedRoute ? "Unassigned media" : assetChannel ? `${assetChannel.display_name} media` : "Choose a media library" : "Start with a strong foundation"}</h2><p>{view === "channels" ? "Connect the pages and profiles you manage." : view === "campaigns" ? "Bring your goals, strategy, and audience into focus." : view === "videos" ? "Build complete short-form videos for a campaign or a single page." : view === "assets" ? unassignedRoute ? "Assign these assets to a channel to use them in campaigns." : assetChannel ? "All media and upload tools for this channel." : "Each channel and unassigned media set has its own folder." : "Connect your pages, then shape a campaign around what matters."}</p></div>
              <div className="section-buttons">
                {(view === "channels" || view === "overview") && <button className="button secondary" onClick={() => setShowAccountForm(true)}><Plus size={16} /> Connect a channel</button>}
                {(view === "campaigns" || view === "overview") && <button className="button primary" onClick={openCampaignForm}><Sparkles size={15} /> New campaign</button>}
                {view === "assets" && assetChannel && <button className="button primary" onClick={() => assetInputRef.current?.click()}><ImagePlus size={15} /> Add media</button>}
              </div>
            </div>}

            {pairingPrompt && <section className="pairing-confirmation" role="region" aria-labelledby="pairing-confirmation-title">
              <div><div className="section-kicker">DEVICE PAIRING</div><h3 id="pairing-confirmation-title">Confirm this device</h3><p>Confirming links this signed-in device to your account. It does not transfer social-network cookies or passwords.</p></div>
              <button type="button" className="button primary" disabled={settingsBusy} onClick={() => void redeemDevicePairing()}>{settingsBusy ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />} Confirm pairing</button>
            </section>}

            {view === "settings" ? (
              <div className="account-settings-layout">
                <section className="account-settings-section push-settings-section">
                  <div className="account-settings-heading"><div><div className="section-kicker">ACCOUNT PREFERENCES</div><h3>Push notifications</h3><p>Connect this Android or web device to receive GPD Studio alerts.</p></div><Smartphone size={20} aria-hidden="true" /></div>
                  <div className="account-settings-form">
                    <div className={`push-status ${accountSettings.push_notifications_enabled ? "connected" : ""}`}>
                      <b>{accountSettings.push_notifications_enabled ? "This device is connected" : "Not connected"}</b>
                      <small>{accountSettings.push_notifications_enabled ? "Firebase push notifications are enabled for this account." : "Allow browser notifications, then connect this device."}</small>
                    </div>
                    <div className="settings-event-options">
                      <label><input type="checkbox" checked={accountSettings.notify_on_publish} onChange={(event) => setAccountSettings({ ...accountSettings, notify_on_publish: event.target.checked })} /> Posts published</label>
                      <label><input type="checkbox" checked={accountSettings.notify_on_failure} onChange={(event) => setAccountSettings({ ...accountSettings, notify_on_failure: event.target.checked })} /> Publishing failures</label>
                      <label><input type="checkbox" checked={accountSettings.notify_on_needs_attention} onChange={(event) => setAccountSettings({ ...accountSettings, notify_on_needs_attention: event.target.checked })} /> Posts needing attention</label>
                    </div>
                    <div className="settings-actions">
                      <button className="button primary" type="button" disabled={settingsBusy} onClick={() => void connectPushNotifications()}>{settingsBusy ? <LoaderCircle className="spin" size={14} /> : <Smartphone size={14} />} {accountSettings.push_notifications_enabled ? "Reconnect push notifications" : "Connect push notifications"}</button>
                      <button className="button secondary" type="button" disabled={settingsBusy || !accountSettings.push_notifications_enabled} onClick={() => void sendTestNotification()}>Send test push</button>
                    </div>
                  </div>
                </section>
                <section className="account-settings-section">
                  <div className="account-settings-heading"><div><div className="section-kicker">CHANNEL CONNECTION</div><h3>Pair a device with QR</h3><p>Create a short-lived pairing code for an account connection.</p></div><QrCode size={20} aria-hidden="true" /></div>
                  {accounts.length ? <div className="settings-connection-list">{accounts.map((channel) => <div className="settings-connection-row" key={channel.id}><span><b>{channel.display_name}</b><small>{channel.platform} · {channel.external_id}</small></span><button type="button" className="button secondary" disabled={settingsBusy} onClick={() => void createConnectionPairing(channel.id)}><QrCode size={14} /> Generate QR</button></div>)}</div> : <p className="settings-empty">Connect a channel before creating a pairing code.</p>}
                </section>
                {isAdmin && <section className="account-settings-section admin-colab-settings">
                  <div className="account-settings-heading"><div><div className="section-kicker">ADMINISTRATOR</div><h3>Colab instances</h3><p>Add as many notebook sessions as needed. Instance changes do not require a server or workflow redeploy.</p></div><Settings2 size={20} aria-hidden="true" /></div>
                  <div className="admin-colab-list">
                    {adminColabInstances.map((instance, index) => <div className="admin-colab-row" key={instance.id}>
                      <div className="admin-colab-fields">
                        <label>Instance ID<input value={instance.id} onChange={(event) => setAdminColabInstances((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, id: event.target.value } : item))} /></label>
                        <label>Label<input value={instance.label} onChange={(event) => setAdminColabInstances((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} /></label>
                        <label>Notebook URL<input type="url" value={instance.notebook_url} onChange={(event) => setAdminColabInstances((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, notebook_url: event.target.value } : item))} /></label>
                        <label className="settings-toggle"><input type="checkbox" checked={instance.enabled} onChange={(event) => setAdminColabInstances((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, enabled: event.target.checked } : item))} /><span><b>Enabled</b></span></label>
                        <label>Playwright storage-state JSON<textarea rows={5} value={adminColabBrowserStates[instance.id] ?? ""} onChange={(event) => setAdminColabBrowserStates((current) => ({ ...current, [instance.id]: event.target.value }))} placeholder="Paste storage-state JSON exported after Google/Colab sign-in." /></label>
                      </div>
                      <div className="admin-colab-actions">
                        <button type="button" className="button secondary" disabled={settingsBusy || !adminColabBrowserStates[instance.id]?.trim()} onClick={() => void uploadAdminColabBrowserState(instance.id)}>Upload browser session</button>
                        <button type="button" className="icon-button" aria-label={`Remove ${instance.label}`} onClick={() => setAdminColabInstances((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={14} /></button>
                      </div>
                    </div>)}
                  </div>
                  <div className="settings-actions"><button type="button" className="button secondary" onClick={addColabInstance}><Plus size={14} /> Add Colab instance</button><button type="button" className="button primary" disabled={settingsBusy} onClick={() => void saveAdminColabConfig()}>{settingsBusy ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />} Save Colab configuration</button></div>
                </section>}
                <button type="button" className="account-history-card" onClick={() => navigateTo("history")}>
                  <span className="account-history-icon"><Clock3 size={19} /></span>
                  <span className="account-history-copy"><small>ACCOUNT ACTIVITY</small><b>History</b><p>{activityHistory.length ? `${activityHistory.length} recorded event${activityHistory.length === 1 ? "" : "s"}` : "No account activity yet"}</p></span>
                  <span className="account-history-action"><ArrowRight size={17} /></span>
                </button>
              </div>
            ) : view === "history" ? (
              <div className="history-route">
                <div className="history-route-head">
                  <button type="button" className="button secondary" onClick={() => navigateTo("settings")}>← Back to settings</button>
                  <div><div className="section-kicker">ACCOUNT ACTIVITY</div><h3>History</h3><p>Settings and account-management events, newest first.</p></div>
                  <span className="history-count">{activityHistory.length} event{activityHistory.length === 1 ? "" : "s"}</span>
                </div>
                <div className="history-list">{activityHistory.length ? activityHistory.map((event) => <article className="history-item" key={event.id}><i aria-hidden="true" /><div><b>{event.message}</b><small>{new Date(event.created_at).toLocaleString()}</small></div></article>) : <div className="empty-state compact"><b>No account activity</b><p>Settings and account changes will appear here.</p></div>}</div>
              </div>
            ) : view === "videos" ? (
              <VideoStudio
                accounts={accounts}
                campaigns={campaigns}
                assets={assets}
                token={token}
                onAssetsUpdated={() => refreshAllAssets(token)}
                onSetPageLogo={() => navigateTo("channels")}
              />
            ) : view === "campaigns" ? (
              campaignId ? (
                postsCampaign?.id === campaignId ? (
                  <div className="campaign-detail-route">
                    <div className="campaign-detail-route-head">
                      <button type="button" className="campaign-back-button" onClick={() => navigateTo("campaigns")}>← <span>Campaigns</span></button>
                      <div className="campaign-detail-title">
                        <div className="campaign-detail-kicker"><span className="campaign-status-dot" /> {generationJobs.find((job) => job.campaign_id === postsCampaign.id)?.status === "active" ? "Automating" : "Campaign workspace"}</div>
                        <h3>{postsCampaign.name}</h3>
                        <p>{postsCampaign.objective}</p>
                      </div>
                      <button type="button" className="button secondary danger" disabled={busy} onClick={() => void deleteCampaign(postsCampaign)}><Trash2 size={14} /> Delete</button>
                    </div>
                    <div className="campaign-detail-summary">
                      <div><small>OBJECTIVE</small><p>{postsCampaign.objective}</p></div>
                      <div><small>RUN DATES</small><p>{new Date(postsCampaign.starts_at).toLocaleString()} – {new Date(postsCampaign.ends_at).toLocaleString()} · {postsCampaign.timezone}</p></div>
                      <div><small>CHANNELS</small><p>{postsCampaign.account_ids.map((id) => accounts.find((channel) => channel.id === id)?.display_name ?? "Disconnected channel").join(" · ") || "No channels"}</p></div>
                      <div><small>STRATEGIES</small><p>{postsCampaign.strategies.map((strategy) => strategy.replaceAll("-", " ")).join(" · ")} · {postsCampaign.tone}</p></div>
                    </div>
                    <div className="campaign-detail-tools">
                      <button type="button" className="button primary" disabled={busy || !postsCampaign.account_ids.length} onClick={() => openScheduleForm(postsCampaign)}><Plus size={14} /> Create post</button>
                      <button type="button" className="button secondary" disabled={busy || !postsCampaign.account_ids.length} onClick={() => generateCampaignPlan(postsCampaign)}><Sparkles size={14} /> Generate plan</button>
                      <button type="button" className="button secondary" disabled={busy || !postsCampaign.account_ids.length} onClick={() => void convertCampaignToVideo(postsCampaign)}><Video size={14} /> Convert to video</button>
                    </div>
                    <div className="campaign-detail-post-heading"><div><div className="section-kicker">PLANNED PUBLISHING</div><h3>{campaignPosts.length} post{campaignPosts.length === 1 ? "" : "s"}</h3></div><span className="campaign-post-count">{campaignPosts.filter((post) => post.status === "published").length} published</span></div>
                    <div className="scheduled-post-list">
                      {campaignPosts.length ? campaignPosts.map((post) => {
                        const channel = accounts.find((item) => item.id === post.account_id);
                        const postAsset = assets.find((item) => item.id === post.asset_id);
                        const videoRendering = post.planning_metadata.video_only === true && !post.asset_id;
                        return <article className="scheduled-post-card" key={post.id}>
                          <div className="scheduled-post-head"><b>{channel?.display_name ?? "Channel"}</b><span className={`state-pill ${post.status === "published" ? "approved" : post.approved ? "approved" : "review"}`}>{post.status === "published" ? "Published" : post.approved ? "Queued" : "Review needed"}</span></div>
                          <small>{new Date(post.scheduled_at).toLocaleString()}</small>
                          {postAsset?.media_type.startsWith("video/") ? <video className="post-media-preview" controls playsInline preload="metadata"><source src={postAsset.download_url} type={postAsset.media_type} /></video> : postAsset && <img className="post-media-preview" src={postAsset.download_url} alt={postAsset.description || postAsset.original_name} />}
                          {videoRendering && <small className="form-hint">Video rendering is queued. Approval will be available when it is ready.</small>}
                          <p>{post.text}</p>
                          {post.last_error && <small className="error-text">{post.last_error}</small>}
                          <div className="scheduled-post-actions">
                            {!post.approved && post.status === "scheduled" && !videoRendering && <button className="button primary" disabled={busy} onClick={() => approvePost(post)}><Check size={13} /> Approve</button>}
                            {post.status === "scheduled" && <button className="button secondary" disabled={busy} onClick={() => removePost(post)}>Cancel</button>}
                            {post.status === "needs_attention" && <button className="button primary" disabled={busy} onClick={() => void retryPost(post)}><Send size={13} /> Retry now</button>}
                          </div>
                        </article>;
                      }) : <div className="empty-state compact"><b>No posts planned yet</b><p>Generate a plan or create an individual scheduled post.</p></div>}
                    </div>
                  </div>
                ) : <div className="asset-index-loading" role="status"><LoaderCircle className="spin" size={17} /> Loading campaign details…</div>
              ) : campaigns.length ? <>
                <div className="campaign-generation-panel">
                  <div className="campaign-generation-heading">
                    <div><b>Campaign automation</b><span>Set the daily publishing rhythm and review mode for generated plans.</span></div>
                    <span className="automation-badge"><Clock3 size={13} /> Daily schedule</span>
                  </div>
                  <div className="campaign-generation-settings">
                    <label>Posts per page, per day
                      <select value={postsPerDay} onChange={(event) => setPostsPerDay(Number(event.target.value))}>
                        <option value={1}>1 post</option>
                        <option value={2}>2 posts</option>
                        <option value={3}>3 posts</option>
                      </select>
                    </label>
                    <label className={`auto-approve-option ${autoApprovePosts ? "enabled" : ""}`}>
                      <span className="auto-approve-copy"><b>Automatic approval</b><small>{autoApprovePosts ? "Posts can publish at their scheduled time." : "Review each generated post before publishing."}</small></span>
                      <input type="checkbox" checked={autoApprovePosts} onChange={(event) => setAutoApprovePosts(event.target.checked)} />
                    </label>
                    <p><LockKeyhole size={13} /> These settings apply to both 7-day plans and rolling campaign generation. Generate more continues on the day after the last scheduled post.</p>
                  </div>
                </div>
                {planningCampaignId && (
                  <div className="generation-progress" role="status" aria-live="polite" aria-busy="true">
                    <LoaderCircle className="spin" size={18} aria-hidden="true" />
                    <div><b>Building your campaign plan</b><span>Creating post copy and page-specific imagery. This can take a few minutes.</span></div>
                    <span className="generation-progress-bar" aria-hidden="true" />
                  </div>
                )}
                <div className="campaign-table-wrap">
                  <table className="campaign-table">
                    <thead><tr><th>Campaign</th><th>Channels</th><th>Dates</th><th>Status</th><th>Actions</th></tr></thead>
                    <tbody>{campaigns.map((item) => {
                      const generation = generationJobs.find((job) => job.campaign_id === item.id);
                      const channelNames = item.account_ids.map((id) => accounts.find((channel) => channel.id === id)?.display_name).filter(Boolean);
                      return <tr key={item.id}>
                        <td data-label="Campaign"><button type="button" className="campaign-table-name" onClick={() => void openCampaignPosts(item)}><b>{item.name}</b><small>{item.campaign_code ? `Code ${item.campaign_code}` : item.objective}</small></button></td>
                        <td data-label="Channels"><div className="campaign-table-channels">{channelNames.map((name) => <span key={name}>{name}</span>)}</div></td>
                        <td data-label="Dates"><time dateTime={item.starts_at}>{new Date(item.starts_at).toLocaleDateString()}</time><span> – </span><time dateTime={item.ends_at}>{new Date(item.ends_at).toLocaleDateString()}</time></td>
                        <td data-label="Status"><span className={`campaign-table-status ${generation?.status === "failed" ? "failed" : generation?.status ?? "ready"}`}>{generation?.status === "processing" ? "Processing" : generation?.status === "failed" ? "Needs attention" : generation?.status === "active" ? "Automating" : "Ready"}</span></td>
                        <td data-label="Actions"><div className="campaign-table-actions">
                          <button type="button" className="button primary" disabled={busy || !item.account_ids.length} onClick={() => void openCampaignPosts(item)}><Check size={13} /> Details</button>
                          <button type="button" className="button secondary" disabled={busy || !item.account_ids.length} onClick={() => openScheduleForm(item)}><Plus size={13} /> Create post</button>
                          <button type="button" className="button secondary" disabled={busy || !item.account_ids.length || generation?.status === "active" || generation?.status === "processing"} onClick={() => generation?.rolling_generation && generation.status === "failed" ? resumeCampaignGeneration(item) : generateCampaignPlan(item)}><Sparkles size={13} /> Generate</button>
                          <button type="button" className="button secondary" disabled={busy || !item.account_ids.length} onClick={() => void convertCampaignToVideo(item)}><Video size={13} /> Convert to video</button>
                          <button type="button" className="icon-button campaign-table-delete" disabled={busy} aria-label={`Delete ${item.name}`} title="Delete campaign" onClick={() => void deleteCampaign(item)}><Trash2 size={14} /></button>
                        </div></td>
                      </tr>;
                    })}</tbody>
                  </table>
                </div>
              </> : <EmptyState icon={<CalendarDays size={21} />} title="No campaigns just yet" text="Create a campaign to define your goal, audience, tone, and channels." action="Create campaign" onAction={openCampaignForm} />
            ) : view === "channels" ? (
              accounts.length ? <div className="channel-grid">{accounts.map((item) => <ChannelCard key={item.id} account={item} onRemove={disconnectAccount} onAIConfigure={openAISettings} onValidate={validateAccount} onProfile={openProfileSettings} onTikTokSetup={openTikTokSetup} />)}<button className="add-channel-card" onClick={() => setShowAccountForm(true)}><span><Plus size={19} /></span><b>Connect another channel</b><small>Facebook · Instagram · X · TikTok</small></button></div> : <EmptyState icon={<Send size={21} />} title="Your social channels live here" text="Connect a page or profile to start building cross-channel campaigns." action="Connect a channel" onAction={() => setShowAccountForm(true)} />
            ) : view === "assets" ? (
              !assetAccountId && !unassignedRoute ? (
                <div className="asset-library">
                  {assetIndexLoading && <div className="asset-index-loading" role="status"><LoaderCircle className="spin" size={17} /> Loading channel libraries…</div>}
                  {accounts.length || unassignedPreview ? <div className="asset-channel-grid">
                    {accounts.map((channel) => {
                      const preview = assetPreviews[channel.id];
                      return <button type="button" className="asset-channel-card" key={channel.id} onClick={() => navigateTo("assets", channel.id)}>
                        <span className="asset-channel-thumbnail">
                          {preview?.download_url && preview.media_type.startsWith("image/")
                            ? <img src={preview.download_url} alt="" loading="lazy" />
                            : preview?.download_url && preview.media_type.startsWith("video/")
                              ? <video src={preview.download_url} muted playsInline preload="metadata" aria-label={`${channel.display_name} video preview`} />
                              : <span className="asset-channel-placeholder"><FileImage size={25} /></span>}
                          <span className="asset-channel-open"><ArrowRight size={16} aria-hidden="true" /></span>
                        </span>
                        <span className="asset-channel-copy"><b>{channel.display_name}</b><small>{channel.platform} <span aria-hidden="true">·</span> Open media library</small></span>
                      </button>;
                    })}
                    {unassignedPreview && <button type="button" className="asset-channel-card asset-unassigned-card" onClick={() => navigateTo("assets", null, false, true)}>
                      <span className="asset-channel-thumbnail">
                        {unassignedPreview.download_url && unassignedPreview.media_type.startsWith("image/")
                          ? <img src={unassignedPreview.download_url} alt="" loading="lazy" />
                          : unassignedPreview.download_url && unassignedPreview.media_type.startsWith("video/")
                            ? <video src={unassignedPreview.download_url} muted playsInline preload="metadata" aria-label="Unassigned media preview" />
                            : <span className="asset-channel-placeholder"><FileImage size={25} /></span>}
                        <span className="asset-channel-open"><ArrowRight size={16} aria-hidden="true" /></span>
                      </span>
                      <span className="asset-channel-copy"><b>Unassigned media</b><small>Legacy assets <span aria-hidden="true">·</span> Open folder</small></span>
                    </button>}
                  </div> : <EmptyState icon={<Send size={21} />} title="No media libraries yet" text="Connect a channel to create its library. Unassigned legacy media will also appear here." action="Connect a channel" onAction={() => navigateTo("channels")} />}
                </div>
              ) : unassignedRoute ? (
                <div className="asset-library asset-channel-library">
                  <div className="asset-library-heading">
                    <button className="button secondary" type="button" onClick={() => navigateTo("assets")}><ArrowRight className="asset-back-icon" size={14} /> All libraries</button>
                    <span>Legacy media · assign to a channel</span>
                  </div>
                  <p className="asset-unassigned-note">These files are not attached to a channel yet. Assign each asset below to make it available in that channel’s library.</p>
                  <div className="asset-category-tabs" role="tablist" aria-label="Unassigned asset folders">
                    {([["all", "All"], ["image", "Images"], ["audio", "Audio"], ["video", "Videos"]] as const).map(([category, label]) => (
                      <button type="button" role="tab" aria-selected={assetCategory === category} className={assetCategory === category ? "selected" : ""} key={category} onClick={() => navigateTo("assets", null, false, true, category, false)}>{label}</button>
                    ))}
                  </div>
                  {assetDetailLoading
                    ? <div className="asset-index-loading" role="status"><LoaderCircle className="spin" size={17} /> Loading unassigned media…</div>
                    : unassignedAssets.length
                      ? <><div className="asset-grid">{unassignedAssets.map(renderAssetCard)}</div>{assetHasMore && <button type="button" className="button secondary asset-load-more" onClick={() => void loadMoreAssets()} disabled={assetDetailLoading}>Load more</button>}</>
                      : <EmptyState icon={<FileImage size={21} />} title="No unassigned media" text="All media is already organized in channel libraries." action="Back to libraries" onAction={() => navigateTo("assets")} />}
                </div>
              ) : assetChannel ? (
                <div className="asset-library asset-channel-library">
                  <div className="asset-library-heading">
                    <button className="button secondary" type="button" onClick={() => navigateTo("assets")}><ArrowRight className="asset-back-icon" size={14} /> All channels</button>
                    <span>{assetChannel.platform} media library</span>
                  </div>
                  <div className="asset-detail-tools">
                    <form className="asset-upload" onSubmit={uploadAsset}>
                      <input ref={assetInputRef} id="asset-file-input" type="file" multiple disabled={busy || assetAction !== null || assetDetailLoading} accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/flac" onChange={(event) => setAssetFiles(Array.from(event.target.files ?? []))} />
                      <div className="asset-upload-icon"><ImagePlus size={19} /></div>
                      <b>{assetFiles.length ? `${assetFiles.length} file${assetFiles.length === 1 ? "" : "s"} selected` : "Add media to this channel"}</b>
                      {assetFiles.length > 0 && <small className="asset-file-list">{assetFiles.slice(0, 4).map((file) => file.name).join(" · ")}{assetFiles.length > 4 ? ` · and ${assetFiles.length - 4} more` : ""}</small>}
                      <small>Images up to 12 MB · audio up to 25 MB · video up to 100 MB</small>
                      <div className="asset-upload-actions"><button type="button" className="button secondary" disabled={busy || assetAction !== null || assetDetailLoading} onClick={() => assetInputRef.current?.click()}><FileImage size={14} /> Choose files</button><button type="submit" className="button primary" disabled={!assetFiles.length || busy || assetAction !== null || assetDetailLoading}>{assetAction === "upload" ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Upload &amp; analyze</button></div>
                    </form>
                    <form className="image-audio-video-form" onSubmit={createImageAudioVideo}>
                      <strong className="image-audio-video-title">Create a video from image and audio</strong>
                      <div className="image-audio-picker-grid">
                        <label><span>Image</span><select required value={imageAudioImageId} onChange={(event) => setImageAudioImageId(event.target.value)}><option value="">Choose image</option>{activeChannelAssets.filter((asset) => asset.media_type.startsWith("image/")).map((asset) => <option value={asset.id} key={asset.id}>{asset.original_name}</option>)}</select></label>
                        <label><span>Audio asset</span><select value={imageAudioAudioId} onChange={(event) => { setImageAudioAudioId(event.target.value); if (event.target.value) setImageAudioAudioUrl(""); }}><option value="">Choose audio</option>{activeChannelAssets.filter((asset) => asset.media_type.startsWith("audio/")).map((asset) => <option value={asset.id} key={asset.id}>{asset.original_name}</option>)}</select></label>
                        <label><span>Duration</span><select value={imageAudioDuration} onChange={(event) => setImageAudioDuration(Number(event.target.value))}>{[15, 20, 30, 45, 60].map((duration) => <option value={duration} key={duration}>{duration} seconds</option>)}</select></label>
                      </div>
                      <label className="image-audio-video-field"><span>Audio from web</span><input type="url" inputMode="url" maxLength={2048} value={imageAudioAudioUrl} onChange={(event) => { setImageAudioAudioUrl(event.target.value); if (event.target.value) setImageAudioAudioId(""); }} placeholder="Paste a public HTTPS audio URL" /></label>
                      <label className="image-audio-video-field"><span>Text overlay</span><input type="text" maxLength={240} value={imageAudioOverlay} onChange={(event) => setImageAudioOverlay(event.target.value)} placeholder="Optional text overlay" /></label>
                      <button className="button secondary" type="submit" disabled={!imageAudioImageId || (!imageAudioAudioId && !imageAudioAudioUrl.trim()) || busy || assetAction !== null || assetDetailLoading}>{assetAction === "image-audio" ? <LoaderCircle className="spin" size={14} /> : <Video size={14} />} Create campaign video</button>
                      <small>Creates a 1080×1920 MP4 with the page logo and this channel’s selected assets.</small>
                    </form>
                    <form className="asset-url-import social-video-import" onSubmit={importSocialVideo}>
                      <label htmlFor="social-video-url-input">Import YouTube, TikTok, or Facebook video</label>
                      <div><input id="social-video-url-input" type="url" required inputMode="url" placeholder="https://youtube.com/watch?v=…" value={socialVideoUrl} onChange={(event) => setSocialVideoUrl(event.target.value)} /><button className="button secondary" type="submit" disabled={!socialVideoUrl || busy || assetAction !== null || assetDetailLoading}>{assetAction === "social-video" ? <LoaderCircle className="spin" size={14} /> : <ArrowRight size={14} />} Import &amp; transcribe</button></div>
                      <small>The original remains reusable; transcribed campaign cuts are saved separately and cannot be reused as source footage.</small>
                    </form>
                    <form className="asset-url-import" onSubmit={importAssetFromUrl}>
                      <label htmlFor="asset-url-input">Import a direct media link</label>
                      <div><input id="asset-url-input" type="url" required inputMode="url" placeholder="https://example.com/campaign-image.jpg" value={assetUrl} onChange={(event) => setAssetUrl(event.target.value)} /><button className="button secondary" type="submit" disabled={!assetUrl || busy || assetAction !== null || assetDetailLoading}>{assetAction === "url" ? <LoaderCircle className="spin" size={14} /> : <ArrowRight size={14} />} Import URL</button></div>
                      <small>Public HTTPS links · images 12 MB · audio 25 MB · video 100 MB</small>
                    </form>
                    {assetChannel.platform === "facebook" && <section className="facebook-gallery-import">
                      <div><b>Facebook Page photo gallery</b><p>Import uploaded Page photos into this channel. Existing photos are skipped.</p></div>
                      <button className="button secondary" type="button" disabled={busy || assetAction !== null || assetDetailLoading} onClick={importFacebookGallery}>{assetAction === "facebook-gallery" ? <LoaderCircle className="spin" size={14} /> : <ImagePlus size={14} />} Import Page gallery</button>
                      <small>Requires a Facebook Page token that can read Page photos.</small>
                    </section>}
                  </div>
                  {assetProgress && <div className="asset-operation-progress" role="status" aria-live="polite" aria-busy="true"><LoaderCircle className="spin" size={15} /><span>{assetProgress}</span><i aria-hidden="true" /></div>}
                  <div className="asset-folder-grid" aria-label={`${assetChannel.display_name} media folders`}>
                    {([
                      ["all", "All media", "Every file", FileImage],
                      ["image", "Images", "Photos and graphics", ImagePlus],
                      ["audio", "Audio", "Music and voice", Play],
                      ["video", "Videos", "Rendered clips", Video],
                    ] as const).map(([category, label, description, Icon]) => (
                      <button
                        type="button"
                        key={category}
                        className={`asset-folder-card ${assetCategory === category ? "selected" : ""}`}
                        aria-pressed={assetCategory === category}
                        onClick={() => navigateTo("assets", assetAccountId, false, false, category, false)}
                      >
                        <span className={`asset-folder-icon ${category}`}><Icon size={18} /></span>
                        <span><b>{label}</b><small>{assetFolderCounts[category]} item{assetFolderCounts[category] === 1 ? "" : "s"}</small></span>
                        <small className="asset-folder-description">{description}</small>
                        <ArrowRight className="asset-folder-arrow" size={14} />
                      </button>
                    ))}
                  </div>
                  <div className="asset-category-tabs" role="tablist" aria-label="Channel asset folders">
                    {([["all", "All"], ["image", "Images"], ["audio", "Audio"], ["video", "Videos"]] as const).map(([category, label]) => (
                      <button type="button" role="tab" aria-selected={assetCategory === category} className={assetCategory === category ? "selected" : ""} key={category} onClick={() => navigateTo("assets", assetAccountId, false, false, category, false)}>{label}</button>
                    ))}
                  </div>
                  {assetDetailLoading
                    ? <div className="asset-index-loading" role="status"><LoaderCircle className="spin" size={17} /> Loading {assetChannel.display_name} media…</div>
                    : activeChannelAssets.length
                      ? <><div className="asset-grid">{activeChannelAssets.map(renderAssetCard)}</div>{assetHasMore && <button type="button" className="button secondary asset-load-more" onClick={() => void loadMoreAssets()} disabled={assetDetailLoading}>Load more</button>}</>
                      : <EmptyState icon={<FileImage size={21} />} title="No media in this channel yet" text="Upload a file or import a direct link to start this channel’s library." action="Choose files" onAction={() => assetInputRef.current?.click()} />}
                </div>
              ) : (
                <EmptyState icon={<FileImage size={21} />} title="Channel not found" text="This media library is unavailable or the channel has been disconnected." action="Back to asset libraries" onAction={() => navigateTo("assets")} />
              )
            ) : (
              <div className="overview-grid">
                <div className="overview-primary">
                  {accounts.length === 0 && <SetupStep number="01" title="Connect a channel" text="Bring your Facebook, Instagram, X, or TikTok account into your workspace." action="Connect channel" onAction={() => setShowAccountForm(true)} icon={<Send size={16} />} />}
                  {campaigns.length === 0 && <SetupStep number={accounts.length ? "01" : "02"} title="Shape your first campaign" text="Choose a marketing goal, audience, and voice that fits your page." action="Create campaign" onAction={openCampaignForm} icon={<Target size={16} />} />}
                  <div className="insight-card"><div className="insight-mark"><Sparkles size={17} /></div><div><b>Thoughtful beats noisy.</b><p>Start with one clear audience and one useful message. We'll help you build from there.</p></div><ArrowRight size={16} /></div>
                </div>
                <div className="side-summary"><div className="summary-head"><b>Saved channels</b><button onClick={() => navigateTo("channels")}>View all <ArrowRight size={13} /></button></div>{accounts.length ? accounts.slice(0, 4).map((item) => <ChannelMini key={item.id} account={item} />) : <div className="summary-empty"><FileImage size={20} /><span>No channels saved</span><small>Your saved pages will show here.</small></div>}<div className="summary-divider" /><div className="summary-foot"><span><MessageCircle size={14} /> Planning with purpose</span><span><Settings2 size={14} /> Workspace settings</span></div></div>
              </div>
            )}
          </section>
          <footer className="footer-line">
            <span>GPD MARKETING STUDIO</span>
            <span>Make it useful. Make it human.</span>
            <LegalLinks onNavigate={openLegalPage} />
          </footer>
        </div>
      </main>

      {connectionPairing && <Modal
        title="Pair a device"
        description="Scan this temporary QR code with the device you want to connect."
        onClose={() => {
          setConnectionPairing(null);
          setConnectionPairingStatus(null);
        }}
      >
        <div className="settings-pairing-modal">
          <QRCodeSVG
            value={(() => {
              const url = new URL("/settings", window.location.origin);
              url.searchParams.set("pairing_account", connectionPairing.account_id);
              url.searchParams.set("pairing_code", connectionPairing.pairing_code);
              return url.toString();
            })()}
            size={164}
            level="M"
            marginSize={2}
            title="Temporary GPD Studio device pairing"
          />
          <div>
            <b>{accounts.find((channel) => channel.id === connectionPairing.account_id)?.display_name ?? "Channel"}</b>
            <small>{connectionPairingStatus?.paired
              ? `Paired at ${new Date(connectionPairingStatus.paired_at ?? "").toLocaleTimeString()}.`
              : `Code expires ${new Date(connectionPairing.expires_at).toLocaleTimeString()}.`}</small>
            <code>{connectionPairing.pairing_code}</code>
          </div>
        </div>
      </Modal>}

      {showAccountForm && <Modal title="Connect a channel" description="Connect a page or profile you have permission to manage." onClose={() => setShowAccountForm(false)}>
        <form className="modal-form" onSubmit={saveAccount}>
          <label>Platform<select required value={account.platform} onChange={(event) => setAccount({ ...account, platform: event.target.value as Platform })}>{platforms.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
          <div className="form-pair"><label>Page or profile name<input required maxLength={160} value={account.display_name} onChange={(event) => setAccount({ ...account, display_name: event.target.value })} placeholder="e.g. GPD Blog" /></label><label>Platform page / profile ID<input required maxLength={255} value={account.external_id} onChange={(event) => setAccount({ ...account, external_id: event.target.value })} placeholder="ID from your platform" /></label></div>
          {account.platform === "tiktok" ? (
            <div className="tiktok-hint">After connecting this profile, open Channels → TikTok login to launch the owner-assisted browser sign-in. The account owner completes login and any CAPTCHA locally; the authenticated browser state is then encrypted by the backend.</div>
          ) : (
            <>
              <label>Page / developer credentials JSON<textarea required rows={4} value={account.credentials} onChange={(event) => setAccount({ ...account, credentials: event.target.value })} placeholder={account.platform === "facebook" ? '{"page_access_token":"long-lived page token"}' : account.platform === "instagram" ? '{"access_token":"long-lived Instagram token"}' : '{"access_token":"user access token"}'} /></label>
              <label>Credential expiry <small>Optional; add it when the platform provides a known expiry.</small><input type="datetime-local" value={account.expires_at} onChange={(event) => setAccount({ ...account, expires_at: event.target.value })} /></label>
              <p className="form-hint"><LockKeyhole size={13} /> Encrypted in PostgreSQL and not sent to Hugging Face. Verify access after connecting; only supported official platform publishing endpoints can be scheduled.</p>
            </>
          )}
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setShowAccountForm(false)}>Cancel</button><button className="button primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <Plus size={15} />} Connect channel</button></div>
        </form>
      </Modal>}

      {aiAccountId && <Modal title="Page AI providers" description="Add one or more provider keys for this page. Each key is verified before encrypted storage." onClose={() => setAiAccountId(null)}>
        <form className="modal-form" onSubmit={saveAISettings}>
          <div className="provider-list">
            {aiProviderRows.map((row, index) => {
              const isSaved = savedAIProviders.some((item) => item.provider === row.provider);
              return <fieldset className="provider-row" key={`${row.provider}-${index}`}>
                <legend>{providerOptions.find((option) => option.id === row.provider)?.label}</legend>
                <div className="form-pair">
                  <label>Provider<select value={row.provider} onChange={(event) => {
                    const provider = event.target.value as LLMProvider;
                    const defaultModel = providerOptions.find((option) => option.id === provider)?.model ?? "";
                    setAIProviderRows((rows) => rows.map((item, rowIndex) => rowIndex === index
                      ? { ...item, provider, model: defaultModel, api_key: "" }
                      : item));
                  }}>{providerOptions.filter((option) => option.id === row.provider || !aiProviderRows.some((item) => item.provider === option.id)).map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}</select></label>
                  <label>Model ID<input required maxLength={160} value={row.model} onChange={(event) => setAIProviderRows((rows) => rows.map((item, rowIndex) => rowIndex === index ? { ...item, model: event.target.value } : item))} placeholder="Provider model identifier" /></label>
                </div>
                <div className="form-pair">
                  <label>API key<input type="password" autoComplete="new-password" minLength={16} maxLength={4096} value={row.api_key} onChange={(event) => setAIProviderRows((rows) => rows.map((item, rowIndex) => rowIndex === index ? { ...item, api_key: event.target.value } : item))} placeholder={isSaved ? "Saved securely — leave blank to keep" : "Paste provider API key"} required={!isSaved} /></label>
                  <label>Priority <small>Lower number is tried first.</small><input type="number" min={1} max={999} required value={row.priority} onChange={(event) => setAIProviderRows((rows) => rows.map((item, rowIndex) => rowIndex === index ? { ...item, priority: Number(event.target.value) } : item))} /></label>
                </div>
                <button type="button" className="text-button provider-remove" onClick={() => setAIProviderRows((rows) => rows.filter((_, rowIndex) => rowIndex !== index))}>Remove provider</button>
              </fieldset>;
            })}
          </div>
          <button type="button" className="button secondary provider-add" onClick={addAIProvider}><Plus size={14} /> Add another provider</button>
          <p className="form-hint"><LockKeyhole size={13} /> Keys are encrypted in your database, never returned by the API, and never sent to Hugging Face.</p>
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setAiAccountId(null)}>Cancel</button><button className="button primary" disabled={busy || !aiProviderRows.length}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Verify &amp; save</button></div>
        </form>
      </Modal>}

      {profileAccount && profileDraft && <Modal title={`${profileAccount.display_name} page profile`} description="Set the languages, visual identity, writing style, and faith presentation the AI should respect for this page." onClose={() => { setProfileAccount(null); setProfileDraft(null); }}>
        <form className="modal-form" onSubmit={saveProfileSettings}>
          <label>Preferred languages <small>Posts use one language each. The planner can create separate variants when it judges them useful.</small><select multiple size={5} required value={profileDraft.languages} onChange={(event) => setProfileDraft({ ...profileDraft, languages: Array.from(event.target.selectedOptions, (option) => option.value) })}><option value="en">English</option><option value="es">Spanish</option><option value="fr">French</option><option value="pt">Portuguese</option><option value="sw">Swahili</option><option value="ny">Chichewa</option><option value="ar">Arabic</option><option value="zh">Chinese</option><option value="de">German</option><option value="hi">Hindi</option></select></label>
          <div className="form-pair"><label>Primary color<input type="color" value={profileDraft.primary_color} onChange={(event) => setProfileDraft({ ...profileDraft, primary_color: event.target.value })} /></label><label>Accent color<input type="color" value={profileDraft.accent_color} onChange={(event) => setProfileDraft({ ...profileDraft, accent_color: event.target.value })} /></label></div>
          <div className="form-pair"><label>Image font<select value={profileDraft.font_family} onChange={(event) => setProfileDraft({ ...profileDraft, font_family: event.target.value as PageProfile["font_family"] })}><option value="sans">Sans-serif</option><option value="serif">Serif</option><option value="display">Display</option></select></label><label>Brand logo<select value={profileDraft.logo_asset_id ?? ""} onChange={(event) => setProfileDraft({ ...profileDraft, logo_asset_id: event.target.value || null })}><option value="">No logo</option>{assets.filter((asset) => asset.account_id === profileAccount.id && asset.media_type.startsWith("image/")).map((asset) => <option value={asset.id} key={asset.id}>{asset.original_name}</option>)}</select></label></div>
          <label>Faith presentation<select value={profileDraft.faith_presentation} onChange={(event) => setProfileDraft({ ...profileDraft, faith_presentation: event.target.value as PageProfile["faith_presentation"] })}><option value="subtle">Subtle: principles reflected, no explicit religious terms</option><option value="explicit">Explicit: page may mention faith and Scripture references</option><option value="off">Off: no faith editorial guidance</option></select></label>
          <fieldset><legend>Writing style</legend>
            <label>Learned style guide<textarea maxLength={2000} rows={4} value={profileDraft.writing_style} onChange={(event) => setProfileDraft({ ...profileDraft, writing_style: event.target.value })} placeholder="Learn from recent Facebook Page posts or write style guidance yourself." /></label>
            <p className="form-hint">This guide belongs only to {profileAccount.display_name}; it is never shared with your other Pages.</p>
            <label className="check-option">
              <input
                type="checkbox"
                checked={profileDraft.use_learned_writing_style}
                disabled={!profileDraft.writing_style.trim()}
                onChange={(event) => setProfileDraft({
                  ...profileDraft,
                  use_learned_writing_style: event.target.checked,
                })}
              />
              <span><Check size={12} /></span>Use this style in future campaign captions
            </label>
            <p className="form-hint">Off by default. Learning a style does not enable it; turn this on whenever you want campaign captions to use it.</p>
            {profileAccount.platform === "facebook" ? (
              <>
                <p className="form-hint">Learn from up to 100 text posts already published on this Facebook Page; app-scheduled posts are not used unless they have been published on Facebook. Only a compact style guide is saved, not the post text. The Page token needs pages_read_engagement permission.</p>
                <button type="button" className="button secondary" disabled={busy} onClick={() => void learnWritingStyle()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Learn from latest 100 posts</button>
              </>
            ) : <p className="form-hint">Automatic post learning currently supports Facebook Pages. You can enter a style guide manually for this channel.</p>}
            {message && <p className="form-hint" role="status">{message}</p>}
            {error && <p className="error-text" role="alert">{error}</p>}
          </fieldset>
          <fieldset>
            <legend>News context</legend>
            <label>News source URLs <small>One public HTTPS RSS/Atom feed or news page per line. These sources are used for this channel before the general news fallback.</small><textarea rows={4} value={newsSourceText} onChange={(event) => setNewsSourceText(event.target.value)} placeholder="https://example.com/news/feed.xml\nhttps://example.com/news" /></label>
            <p className="form-hint">Use sources you trust and have permission to access. The app reads headlines and links only; it does not copy full articles.</p>
          </fieldset>
          <p className="form-hint"><LockKeyhole size={13} /> The default is subtle, with no verse quotations. Bible references are restricted to reviewed references and included as internal review metadata.</p>
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => { setProfileAccount(null); setProfileDraft(null); }}>Cancel</button><button className="button primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Save page profile</button></div>
        </form>
      </Modal>}

      {tiktokSetupAccount && <Modal title={`${tiktokSetupAccount.display_name} TikTok login`} description="The owner signs in in a local visible browser; GPD never receives the TikTok password." onClose={() => { setTikTokSetupAccount(null); setTikTokSession(null); setTikTokCheck(null); }}>
        <div className="modal-form">
          <div className="tiktok-session-status"><b>{tiktokSession?.connected ? "Browser session saved" : tiktokSession ? "Sign-in required" : "Checking session…"}</b>{tiktokSession?.expires_at && <small>Recorded expiry: {new Date(tiktokSession.expires_at).toLocaleString()}</small>}</div>
          {tiktokCheck && <p className={`form-hint ${tiktokCheck.ready ? "success-text" : "error-text"}`} role="status">{tiktokCheck.message}</p>}
          <button type="button" className="button secondary" disabled={busy || !tiktokSession?.connected} onClick={() => void checkTikTokConnection()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />} Check posting access</button>
          <section className="tiktok-launcher-guide">
            <div><span>1</span><p><b>Download the setup</b><small>One small Windows launcher is generated for this TikTok page.</small></p></div>
            <div><span>2</span><p><b>Open it once</b><small>In Downloads, double-click the file. If Windows asks, choose “More info” then “Run anyway.”</small></p></div>
            <div><span>3</span><p><b>Sign in in the browser</b><small>The launcher handles setup and opens TikTok. Complete sign-in and CAPTCHA yourself.</small></p></div>
          </section>
          <p className="form-hint">Windows does not allow a website to launch downloaded software automatically. After your one-time confirmation, the launcher performs the setup by itself.</p>
          <p className="form-hint">This status refreshes every few seconds while this dialog is open. After the helper reports success, it will change to “Browser session saved.”</p>
          <code className="setup-command">{tiktokAuthCommand}</code>
          <button type="button" className="button primary" disabled={busy} onClick={() => void downloadTikTokLauncher()}>{busy ? <LoaderCircle className="spin" size={14} /> : <ArrowRight size={14} />} Download Windows launcher</button>
          <button type="button" className="button secondary" onClick={() => {
            void navigator.clipboard.writeText(tiktokAuthCommand)
              .then(() => setMessage("TikTok setup command copied."))
              .catch(() => setError("Could not access the clipboard; copy the command above."));
          }}>Copy setup command</button>
          <p className="form-hint">For an existing browser started with remote debugging on this computer:</p>
          <code className="setup-command">{tiktokExistingBrowserCommand}</code>
          <button type="button" className="button secondary" onClick={() => {
            void navigator.clipboard.writeText(tiktokExistingBrowserCommand)
              .then(() => setMessage("Existing-browser TikTok command copied."))
              .catch(() => setError("Could not access the clipboard; copy the command above."));
          }}>Copy existing-browser command</button>
          <p className="form-hint"><LockKeyhole size={13} /> Remote debugging must be bound to localhost only; do not expose its port to a network. Verify it is running at http://127.0.0.1:9222/json/version before using the existing-browser command. Chrome 136+ requires a separate --user-data-dir. If TikTok is not already signed in, the helper opens its login URL in the attached browser.</p>
          <p className="form-hint"><LockKeyhole size={13} /> The publishing worker uses the saved browser session and official TikTok website UI—not a posting API. Expired sessions are paused for owner re-authentication; no CAPTCHA or anti-bot controls are bypassed.</p>
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => { setTikTokSetupAccount(null); setTikTokSession(null); }}>Close</button></div>
        </div>
      </Modal>}

      {showCampaignForm && <Modal title="Create a campaign" description="Set the objective, voice, dates, and channels before scheduling posts." onClose={() => setShowCampaignForm(false)}>
        <form className="modal-form" onSubmit={saveCampaign}>
          <label>Campaign name<input required maxLength={180} value={campaign.name} onChange={(event) => setCampaign({ ...campaign, name: event.target.value })} placeholder="A name your team will recognize" /></label>
          <label>What are you marketing?<textarea required minLength={10} maxLength={5000} rows={3} value={campaign.objective} onChange={(event) => setCampaign({ ...campaign, objective: event.target.value })} placeholder="Describe the product, service, offer, or community goal." /></label>
          <fieldset><legend>Choose marketing strategies</legend><div className="strategy-grid">{strategyOptions.map(([id, label]) => <label className="check-option" key={id}><input type="checkbox" checked={campaign.strategies.includes(id)} onChange={(event) => setCampaign({ ...campaign, strategies: event.target.checked ? [...campaign.strategies, id] : campaign.strategies.filter((item) => item !== id) })} /><span><Check size={12} /></span>{label}</label>)}</div></fieldset>
          <label>Voice / post style<input required maxLength={80} value={campaign.tone} onChange={(event) => setCampaign({ ...campaign, tone: event.target.value })} placeholder="Warm, witty, educational…" /></label>
          <GeographyPicker
            value={campaign.geography}
            onChange={(geography) => setCampaign({ ...campaign, geography })}
          />
          <p className="form-hint">Audience geography is separate from the scheduling coordinates below. Choose countries, regions, cities, and local districts for targeting.</p>
          <div className="form-pair"><label>Start date &amp; time<input type="datetime-local" required value={campaign.starts_at} onChange={(event) => setCampaign({ ...campaign, starts_at: event.target.value })} /></label><label>End date &amp; time<input type="datetime-local" required value={campaign.ends_at} onChange={(event) => setCampaign({ ...campaign, ends_at: event.target.value })} /></label></div>
          <label>Timezone<input required value={campaign.timezone} onChange={(event) => setCampaign({ ...campaign, timezone: event.target.value })} /></label>
          <fieldset><legend>AI scheduling</legend>
            <label>Timing mode<select value={campaign.schedule_mode} onChange={(event) => setCampaign({ ...campaign, schedule_mode: event.target.value as "auto" | "specific_times" })}><option value="auto">AI selects real planetary-hour windows</option><option value="specific_times">Use my selected local times</option></select></label>
            {campaign.schedule_mode === "specific_times" && <label>Preferred local times <small>Comma-separated, 24-hour time; AI chooses how many to use each day.</small><input required value={campaign.specific_times} onChange={(event) => setCampaign({ ...campaign, specific_times: event.target.value })} placeholder="09:00, 13:30, 18:00" /></label>}
            <p className="form-hint">Current location fills editable coordinates used to calculate sunrise and sunset for automatic scheduling.</p>
            <div className="form-pair"><label>Location latitude<input type="number" step="any" min="-90" max="90" required={campaign.schedule_mode === "auto"} value={campaign.latitude} onChange={(event) => { campaignLocationRequestRef.current += 1; setCampaignLocationMessage(""); setCampaign({ ...campaign, latitude: event.target.value }); }} placeholder="e.g. 0.3476" /></label><label>Location longitude<input type="number" step="any" min="-180" max="180" required={campaign.schedule_mode === "auto"} value={campaign.longitude} onChange={(event) => { campaignLocationRequestRef.current += 1; setCampaignLocationMessage(""); setCampaign({ ...campaign, longitude: event.target.value }); }} placeholder="e.g. 32.5825" /></label></div>
            <button type="button" className="button secondary" onClick={() => requestCampaignLocation(true)}>Use current location</button>
            {campaignLocationMessage && <p className="form-hint" role="status">{campaignLocationMessage}</p>}
            <label className="check-option"><input type="checkbox" checked={campaign.faith_guidance} onChange={(event) => setCampaign({ ...campaign, faith_guidance: event.target.checked })} /><span><Check size={12} /></span>Include subtle Christian editorial guidance</label>
            <p className="form-hint">Angel and Scripture guide tags are generated only when this is enabled and the page profile’s Faith presentation is not set to Off.</p>
            <p className="form-hint"><CircleHelp size={13} /> Auto mode calculates sunrise and sunset for your coordinates. Planetary-hour associations are symbolic timing guidance, not Biblical doctrine or a promise of results. Scripture references are validated and kept out of copy unless the page is set to explicit faith presentation.</p>
          </fieldset>
          <fieldset><legend>Publish to</legend><div className="strategy-grid">{accounts.map((item) => <label className="check-option" key={item.id}><input type="checkbox" checked={campaign.account_ids.includes(item.id)} onChange={(event) => setCampaign({ ...campaign, account_ids: event.target.checked ? [...campaign.account_ids, item.id] : campaign.account_ids.filter((id) => id !== item.id) })} /><span><Check size={12} /></span>{item.display_name} <small>({item.platform})</small></label>)}</div>{!accounts.length && <p className="form-hint">Connect at least one social channel first.</p>}</fieldset>
          <fieldset><legend>Campaign format</legend>
            <label>Post format<select value={campaign.campaign_format} onChange={(event) => setCampaign({ ...campaign, campaign_format: event.target.value as "standard" | "video_only" })}><option value="standard">Standard campaign posts</option><option value="video_only">Video-only campaign</option></select></label>
            <p className="form-hint">Video-only campaigns create video jobs as well as using eligible uploaded videos. Facebook posts publish as Reels and TikTok posts publish as videos.</p>
          </fieldset>
          <fieldset><legend>Campaign media sources</legend>
            <label>Video and media source<select value={campaign.media_source} onChange={(event) => setCampaign({ ...campaign, media_source: event.target.value as "ai_only" | "uploaded_only" | "mixed" })}><option value="ai_only">AI generated only</option><option value="uploaded_only">Uploaded original videos only</option><option value="mixed">Mix AI and uploaded original videos</option></select></label>
            <p className="form-hint">{campaign.campaign_format !== "video_only"
              ? "Uploaded videos are reviewed for campaign relevance and cut into 15–60 second clips with the page logo and text overlay. Generated clips are not reusable as source footage."
              : campaign.media_source === "uploaded_only"
                ? "Video-only plans use uploaded original videos only."
                : campaign.media_source === "ai_only"
                  ? "Video-only plans create AI videos narrated with post copy, and image-and-audio videos when the channel has audio."
                  : "Video-only plans balance and randomly shuffle uploaded originals, newly generated AI videos with narration, and image-and-audio videos when the channel has audio. Generated clips are not reusable as source footage."}</p>
          </fieldset>
          {campaign.campaign_format !== "video_only" && <fieldset><legend>Campaign photos</legend>
            <label>Photo source<select value={campaign.image_source} onChange={(event) => setCampaign({ ...campaign, image_source: event.target.value as "ai_generated" | "gallery" })}>
              <option value="ai_generated">Generate new AI photos</option>
              <option value="gallery">Use existing photos from the gallery</option>
            </select></label>
            <p className="form-hint">{campaign.image_source === "ai_generated"
              ? "New campaign photos will be generated for image-based channels. TikTok still requires an existing video from its gallery."
              : "Campaign posts will use existing gallery photos. TikTok channels require existing video assets instead."}</p>
            {campaign.image_source === "gallery" && campaign.account_ids.length > 0 && (
              <div className="campaign-gallery-counts">
                {accounts.filter((item) => campaign.account_ids.includes(item.id)).map((item) => {
                  const mediaType = item.platform === "tiktok" ? "video/" : "image/";
                  const count = assets.filter((asset) => asset.account_id === item.id && asset.media_type.startsWith(mediaType) && !asset.metadata?.derived_clip).length;
                  return <small key={item.id}>{item.display_name}: {count} {item.platform === "tiktok" ? "videos" : "photos"} available</small>;
                })}
              </div>
            )}
          </fieldset>}
          <div className="form-hint"><Sparkles size={13} /> AI chooses a conservative daily cadence based on campaign objectives, channel, and audience; it avoids exceeding three posts per channel per day.</div>
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setShowCampaignForm(false)}>Cancel</button><button className="button primary" disabled={busy || !accounts.length}>{busy ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />} Save campaign</button></div>
        </form>
      </Modal>}

      {mediaCampaign && <CampaignMediaStudio
        campaign={mediaCampaign}
        accounts={accounts}
        assets={assets}
        token={token}
        onClose={() => setMediaCampaign(null)}
        onAssetsUpdated={() => refreshAllAssets(token)}
      />}

      {scheduleCampaign && <Modal title="Schedule a post" description="Generate copy with this page's AI provider, review it, then choose a publication time." onClose={() => setScheduleCampaign(null)}>
        <form className="modal-form" onSubmit={saveScheduledPost}>
          <label>Channel<select required value={scheduleForm.account_id} onChange={(event) => setScheduleForm({ ...scheduleForm, account_id: event.target.value, asset_id: "" })}>{accounts.filter((item) => scheduleCampaign.account_ids.includes(item.id)).map((item) => <option value={item.id} key={item.id}>{item.display_name} · {item.platform}</option>)}</select></label>
          <label>Media asset<select value={scheduleForm.asset_id} onChange={(event) => setScheduleForm({ ...scheduleForm, asset_id: event.target.value })}><option value="">Text only</option>{assets.filter((item) => item.account_id === scheduleForm.account_id && (item.media_type.startsWith("image/") || item.media_type.startsWith("video/"))).map((item) => <option value={item.id} key={item.id}>{item.original_name} · {item.media_type}</option>)}</select></label>
          <label>Post copy<textarea required minLength={1} maxLength={5000} rows={5} value={scheduleForm.text} onChange={(event) => setScheduleForm({ ...scheduleForm, text: event.target.value })} placeholder="Write or generate copy, then review it before scheduling." /></label>
          <div className="form-pair"><button type="button" className="button secondary" onClick={generateScheduledCopy} disabled={busy || !scheduleForm.account_id}>{busy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Generate copy</button><label>Publish time<input type="datetime-local" required value={scheduleForm.scheduled_at} onChange={(event) => setScheduleForm({ ...scheduleForm, scheduled_at: event.target.value })} /></label></div>
          <p className="form-hint"><Check size={13} /> Scheduled posts publish automatically after channel validation. You can cancel them while still queued.</p>
          <div className="modal-actions"><button type="button" className="button secondary" onClick={() => setScheduleCampaign(null)}>Cancel</button><button className="button primary" disabled={busy || !scheduleForm.account_id || !scheduleForm.text.trim()}>{busy ? <LoaderCircle className="spin" size={15} /> : <CalendarDays size={15} />} Schedule post</button></div>
        </form>
      </Modal>}

      <CookieNotice onOpenPolicy={() => openLegalPage("cookies")} />
    </div>
  );
}

const VIDEO_JOB_PAGE_SIZE = 8;
const VIDEO_MOTION_DURATIONS = [2, 4, 5, 10, 15, 20, 25, 30] as const;

function getVideoMotionDuration(finalDuration: number, hasEndCard: boolean): number {
  const maximumMotionDuration = finalDuration - (hasEndCard ? 2 : 0);
  return [...VIDEO_MOTION_DURATIONS].reverse().find((seconds) => seconds <= maximumMotionDuration) ?? 2;
}

function VideoStudio({
  accounts,
  campaigns,
  assets,
  token,
  onAssetsUpdated,
  onSetPageLogo,
}: {
  accounts: SocialAccount[];
  campaigns: Campaign[];
  assets: MarketingAsset[];
  token: string;
  onAssetsUpdated: () => Promise<void>;
  onSetPageLogo: () => void;
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [campaignId, setCampaignId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [duration, setDuration] = useState(10);
  const [narrationText, setNarrationText] = useState("");
  const [language, setLanguage] = useState("English");
  const [tone, setTone] = useState("Warm and reassuring");
  const [characterReferenceAssetId, setCharacterReferenceAssetId] = useState("");
  const [overlayText, setOverlayText] = useState("");
  const [ctaPlatform, setCtaPlatform] = useState<"YouTube" | "Facebook" | "TikTok" | "Instagram" | "">("");
  const [ctaHandle, setCtaHandle] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [voiceReferenceAssetId, setVoiceReferenceAssetId] = useState("");
  const [voiceReferenceText, setVoiceReferenceText] = useState("");
  const [soundtrackAssetId, setSoundtrackAssetId] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [scheduleVideo, setScheduleVideo] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(() => defaultVideoScheduleTime());
  const [caption, setCaption] = useState("");
  const [autoPublish, setAutoPublish] = useState(false);
  const [batchCount, setBatchCount] = useState(1);
  const [studioMode, setStudioMode] = useState<"ai_video" | "image_audio">("ai_video");
  const [batchAudioAssetId, setBatchAudioAssetId] = useState("");
  const [batchImageAssetIds, setBatchImageAssetIds] = useState<string[]>([]);
  const [batchImageSource, setBatchImageSource] = useState<"uploaded" | "ai" | "mixed">("uploaded");
  const [audioBatchCount, setAudioBatchCount] = useState(3);
  const [audioBatchClipSeconds, setAudioBatchClipSeconds] = useState(15);
  const [audioBatchGoal, setAudioBatchGoal] = useState("");
  const [audioBatchOverlayStyle, setAudioBatchOverlayStyle] = useState<"lyric" | "headline" | "mixed">("mixed");
  const [audioBatchPreview, setAudioBatchPreview] = useState<ImageAudioPreview | null>(null);
  const [audioBatchApprovedLyrics, setAudioBatchApprovedLyrics] = useState("");
  const [postsPerDay, setVideoPostsPerDay] = useState(1);
  const [scheduleDays, setScheduleDays] = useState(1);
  const [jobs, setJobs] = useState<MediaGenerationJob[]>([]);
  const [scheduledPage, setScheduledPage] = useState(0);
  const [renderPage, setRenderPage] = useState(0);
  const [selectedScheduledJobIds, setSelectedScheduledJobIds] = useState<string[]>([]);
  const [deletingScheduledVideos, setDeletingScheduledVideos] = useState(false);
  const [scheduleMessage, setScheduleMessage] = useState("");
  const [kaggleStatus, setKaggleStatus] = useState<{
    autostartReady: boolean;
    missingSettings: string[];
    bridgeActive: boolean;
    bridgeName: string | null;
  } | null>(null);
  const [suggestingNarration, setSuggestingNarration] = useState(false);
  const [scheduleDrafts, setScheduleDrafts] = useState<Record<string, {
    scheduledAt: string;
    caption: string;
    autoPublish: boolean;
  }>>({});
  const [busy, setBusy] = useState(false);
  const [showAIVideoForm, setShowAIVideoForm] = useState(false);
  const [showImageAudioForm, setShowImageAudioForm] = useState(false);
  const [selectedVideoJobId, setSelectedVideoJobId] = useState<string | null>(null);
  const [approvingJobId, setApprovingJobId] = useState("");
  const [processingJobId, setProcessingJobId] = useState("");
  const [error, setError] = useState("");
  const refreshedJobs = useRef(new Set<string>());
  const onAssetsUpdatedRef = useRef(onAssetsUpdated);
  onAssetsUpdatedRef.current = onAssetsUpdated;

  const channel = accounts.find((item) => item.id === accountId);
  const pageAssets = assets.filter((asset) => asset.account_id === accountId);
  const imageAssets = pageAssets.filter((asset) => asset.media_type.startsWith("image/"));
  const audioAssets = pageAssets.filter((asset) => asset.media_type.startsWith("audio/"));
  const characterReferenceAsset = imageAssets.find((asset) => asset.id === characterReferenceAssetId);
  const voiceReferenceAsset = audioAssets.find((asset) => asset.id === voiceReferenceAssetId);
  const soundtrackAsset = audioAssets.find((asset) => asset.id === soundtrackAssetId);
  const logoAsset = assets.find(
    (asset) => asset.id === channel?.profile.logo_asset_id
      && (asset.account_id === accountId || asset.account_id === null),
  );
  const eligibleCampaigns = campaigns.filter((item) => item.account_ids.includes(accountId));
  const supportedLanguageCodes = new Set([
    "de", "en", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh",
  ]);
  const voiceLanguages = channel?.profile.languages.filter((code) => supportedLanguageCodes.has(code)) ?? [];
  const selectedLanguage = voiceLanguages.length ? voiceLanguages : ["en"];
  const scheduledJobs = jobs
    .filter((job) => job.scheduled_at)
    .sort((left, right) => Date.parse(left.scheduled_at!) - Date.parse(right.scheduled_at!));
  const selectableScheduledJobs = scheduledJobs.filter((job) => (
    job.status !== "processing"
    && !["processing", "published"].includes(job.scheduled_post_status ?? "")
  ));
  const allScheduledJobsSelected = selectableScheduledJobs.length > 0
    && selectableScheduledJobs.every((job) => selectedScheduledJobIds.includes(job.id));
  const unscheduledJobs = jobs.filter((job) => !job.scheduled_at);
  const scheduledAtTimestamp = new Date(scheduledAt).getTime();
  const scheduleTimeIsFuture = Number.isFinite(scheduledAtTimestamp) && scheduledAtTimestamp > Date.now();
  const hasEndCard = Boolean(ctaPlatform || ctaHandle.trim() || ctaUrl.trim());
  const motionDuration = getVideoMotionDuration(duration, hasEndCard);
  const scheduledPageCount = Math.ceil(scheduledJobs.length / VIDEO_JOB_PAGE_SIZE);
  const renderPageCount = Math.ceil(unscheduledJobs.length / VIDEO_JOB_PAGE_SIZE);
  const activeScheduledPage = Math.min(scheduledPage, Math.max(0, scheduledPageCount - 1));
  const activeRenderPage = Math.min(renderPage, Math.max(0, renderPageCount - 1));
  const visibleScheduledJobs = scheduledJobs.slice(
    activeScheduledPage * VIDEO_JOB_PAGE_SIZE,
    (activeScheduledPage + 1) * VIDEO_JOB_PAGE_SIZE,
  );
  const visibleUnscheduledJobs = unscheduledJobs.slice(
    activeRenderPage * VIDEO_JOB_PAGE_SIZE,
    (activeRenderPage + 1) * VIDEO_JOB_PAGE_SIZE,
  );

  useEffect(() => {
    setScheduledPage((current) => Math.min(current, Math.max(0, scheduledPageCount - 1)));
    setRenderPage((current) => Math.min(current, Math.max(0, renderPageCount - 1)));
  }, [scheduledPageCount, renderPageCount]);

  useEffect(() => {
    if (!accountId && accounts.length) {
      const firstAccount = accounts[0];
      setAccountId(firstAccount.id);
      setLanguage(languageName(firstAccount.profile.languages.find((code) => supportedLanguageCodes.has(code)) ?? "en"));
    }
  }, [accountId, accounts]);

  useEffect(() => {
    if (!eligibleCampaigns.some((item) => item.id === campaignId)) setCampaignId("");
  }, [accountId, campaignId, eligibleCampaigns]);

  useEffect(() => {
    let active = true;
    async function refreshJobs() {
      try {
        const response = await api<VideoStudioJobs>("/api/video-studio/jobs", token);
        if (!active) return;
        setJobs(response.jobs);
        setKaggleStatus({
          autostartReady: response.kaggle_autostart_ready,
          missingSettings: response.kaggle_autostart_missing,
          bridgeActive: response.kaggle_bridge_active,
          bridgeName: response.media_bridge_name ?? null,
        });
        const completed = response.jobs.filter(
          (job) => job.status === "completed" && !refreshedJobs.current.has(job.id),
        );
        if (completed.length) {
          completed.forEach((job) => refreshedJobs.current.add(job.id));
          await onAssetsUpdatedRef.current();
        }
      } catch (cause) {
        if (active) setError((cause as Error).message || "Video jobs could not be loaded.");
      }
    }
    void refreshJobs();
    const timer = window.setInterval(() => void refreshJobs(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token]);

  async function createVideo(event: React.FormEvent) {
    event.preventDefault();
    const totalJobs = scheduleVideo ? postsPerDay * scheduleDays : batchCount;
    const scheduleStart = new Date(scheduledAt);
    if (scheduleVideo && (!Number.isFinite(scheduleStart.getTime()) || scheduleStart <= new Date())) {
      setError("Choose a future schedule start time.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const createdJobs: MediaGenerationJob[] = [];
      for (let index = 0; index < totalJobs; index += 1) {
        const scheduledTime = scheduleVideo
          ? new Date(scheduleStart.getTime()
            + Math.floor(index / postsPerDay) * 24 * 60 * 60 * 1000
            + (index % postsPerDay) * (24 * 60 * 60 * 1000 / postsPerDay))
          : null;
        const job = await api<MediaGenerationJob>("/api/video-studio/jobs", token, {
          method: "POST",
          body: JSON.stringify({
            campaign_id: campaignId || null,
            account_id: accountId,
            prompt: prompt.trim() || "Create a polished social media image and audio video.",
            motion_seconds: motionDuration,
            final_seconds: duration,
            narration_text: narrationText,
            voice_reference_text: voiceReferenceText,
            language,
            tone,
            character_reference_asset_id: characterReferenceAssetId || null,
            voice_reference_asset_id: voiceReferenceAssetId || null,
            soundtrack_asset_id: soundtrackAssetId || null,
            source_image_asset_id: null,
            image_audio_mode: false,
            overlay_text: overlayText,
            cta_platform: ctaPlatform || null,
            cta_handle: ctaHandle,
            cta_url: ctaUrl,
            consent_confirmed: consentConfirmed,
            caption: scheduleVideo ? caption : "",
            scheduled_at: scheduledTime?.toISOString() ?? null,
            auto_publish: scheduleVideo && autoPublish,
          }),
        });
        createdJobs.push(job);
      }
      setJobs((current) => [...createdJobs, ...current.filter((item) => !createdJobs.some((created) => created.id === item.id))]);
      setShowAIVideoForm(false);
    } catch (cause) {
      setError((cause as Error).message || "The video could not be queued.");
    } finally {
      setBusy(false);
    }
  }

  async function suggestNarration() {
    if (!channel) return;
    setSuggestingNarration(true);
    setError("");
    try {
      const targetWords = Math.max(10, Math.floor(duration * 2.2));
      const result = await api<{ text: string }>(`/api/accounts/${channel.id}/ai/generate`, token, {
        method: "POST",
        body: JSON.stringify({
          max_tokens: Math.min(300, Math.max(50, Math.ceil(targetWords * 1.6))),
          prompt: [
            "Write spoken narration for a social-media video.",
            `Target video duration: ${duration} seconds.`,
            `Keep the narration to about ${targetWords} words so it fits the video at a natural speaking pace.`,
            `Language: ${language}.`,
            `Delivery: ${tone}.`,
            `Visual direction: ${prompt}.`,
            "Use concise natural speech, avoid unsupported claims and stage directions, and return only the narration script.",
          ].join("\n"),
        }),
      });
      setNarrationText(result.text.trim());
    } catch (cause) {
      setError((cause as Error).message || "Narration could not be suggested.");
    } finally {
      setSuggestingNarration(false);
    }
  }

  async function approveVideoPost(job: MediaGenerationJob) {
    if (!job.scheduled_post_id) return;
    setApprovingJobId(job.id);
    setError("");
    try {
      await api<ScheduledPost>(
        `/api/campaigns/${job.campaign_id}/posts/${job.scheduled_post_id}/approve`,
        token,
        { method: "POST" },
      );
      setJobs((current) => current.map((item) => item.id === job.id
        ? { ...item, scheduled_post_approved: true }
        : item));
    } catch (cause) {
      setError((cause as Error).message || "The scheduled video could not be approved.");
    } finally {
      setApprovingJobId("");
    }
  }

  function startSchedulingVideo(job: MediaGenerationJob) {
    const linkedCampaign = campaigns.find((item) => item.id === job.campaign_id);
    setScheduleDrafts((current) => ({
      ...current,
      [job.id]: current[job.id] ?? {
        scheduledAt: defaultVideoScheduleTime(linkedCampaign?.starts_at),
        caption: job.caption || "",
        autoPublish: false,
      },
    }));
  }

  async function scheduleCompletedVideo(job: MediaGenerationJob) {
    const draft = scheduleDrafts[job.id];
    if (!draft) return;
    setApprovingJobId(job.id);
    setError("");
    try {
      const updated = await api<MediaGenerationJob>(`/api/video-studio/jobs/${job.id}/schedule`, token, {
        method: "POST",
        body: JSON.stringify({
          scheduled_at: new Date(draft.scheduledAt).toISOString(),
          caption: draft.caption,
          auto_publish: draft.autoPublish,
        }),
      });
      setJobs((current) => current.map((item) => item.id === job.id ? updated : item));
      setScheduleDrafts((current) => {
        const next = { ...current };
        delete next[job.id];
        return next;
      });
    } catch (cause) {
      setError((cause as Error).message || "A posting time could not be saved.");
    } finally {
      setApprovingJobId("");
    }
  }

  async function deleteScheduledVideos(deleteAll = false) {
    const selectedIds = deleteAll ? [] : selectedScheduledJobIds;
    if (!deleteAll && !selectedIds.length) return;
    const confirmation = deleteAll
      ? "Delete all scheduled video jobs? Jobs already rendering or published will be kept. Generated media stays in Assets."
      : `Delete ${selectedIds.length} selected scheduled video${selectedIds.length === 1 ? "" : "s"}? Generated media stays in Assets.`;
    if (!window.confirm(confirmation)) return;

    setDeletingScheduledVideos(true);
    setError("");
    setScheduleMessage("");
    try {
      const result = await api<{ deleted: number; skipped: number }>(
        "/api/video-studio/scheduled-jobs",
        token,
        {
          method: "DELETE",
          body: JSON.stringify({ job_ids: selectedIds, delete_all: deleteAll }),
        },
      );
      const deletedIds = deleteAll
        ? new Set(scheduledJobs.filter((job) => job.status !== "processing"
          && !["processing", "published"].includes(job.scheduled_post_status ?? "")).map((job) => job.id))
        : new Set(selectedIds);
      setJobs((current) => current.filter((job) => !deletedIds.has(job.id)));
      setSelectedScheduledJobIds([]);
      setScheduleMessage(
        result.skipped
          ? `Deleted ${result.deleted} scheduled video${result.deleted === 1 ? "" : "s"}; kept ${result.skipped} already rendering or published.`
          : `Deleted ${result.deleted} scheduled video${result.deleted === 1 ? "" : "s"}. Generated media remains in Assets.`,
      );
    } catch (cause) {
      setError((cause as Error).message || "Scheduled videos could not be deleted.");
    } finally {
      setDeletingScheduledVideos(false);
    }
  }

  async function retryScheduledVideoPost(job: MediaGenerationJob) {
    if (!job.scheduled_post_id) return;
    if (!window.confirm("Retry this scheduled video post now? If the platform received it but confirmation was lost, retrying could create a duplicate.")) return;
    setApprovingJobId(job.id);
    setError("");
    try {
      await api<ScheduledPost>(
        `/api/campaigns/${job.campaign_id}/posts/${job.scheduled_post_id}/retry`,
        token,
        { method: "POST" },
      );
      const refreshed = await api<VideoStudioJobs>("/api/video-studio/jobs", token);
      setJobs(refreshed.jobs);
      setSelectedVideoJobId(job.id);
      setScheduleMessage("The scheduled post was re-queued for publishing.");
    } catch (cause) {
      setError((cause as Error).message || "The scheduled video post could not be retried.");
    } finally {
      setApprovingJobId("");
    }
  }

  async function deleteScheduledVideo(job: MediaGenerationJob) {
    if (job.status === "processing" || ["processing", "published"].includes(job.scheduled_post_status ?? "")) return;
    if (!window.confirm("Delete this scheduled video job? Its generated media remains in Assets.")) return;
    setDeletingScheduledVideos(true);
    setError("");
    try {
      await api<{ deleted: number; skipped: number }>("/api/video-studio/scheduled-jobs", token, {
        method: "DELETE",
        body: JSON.stringify({ job_ids: [job.id] }),
      });
      setJobs((current) => current.filter((item) => item.id !== job.id));
      setSelectedScheduledJobIds((current) => current.filter((id) => id !== job.id));
      setSelectedVideoJobId(null);
      setScheduleMessage("Scheduled video deleted. Generated media remains in Assets.");
    } catch (cause) {
      setError((cause as Error).message || "The scheduled video could not be deleted.");
    } finally {
      setDeletingScheduledVideos(false);
    }
  }

  async function processQueuedVideo(job: MediaGenerationJob) {
    setProcessingJobId(job.id);
    setError("");
    try {
      const updated = await api<MediaGenerationJob>(
        `/api/video-studio/jobs/${job.id}/process`,
        token,
        { method: "POST" },
      );
      setJobs((current) => current.map((item) => {
        if (item.id !== job.id) return item;
        return updated;
      }));
      const schedulePassed = job.status === "failed"
        && Boolean(job.scheduled_at)
        && Date.parse(job.scheduled_at as string) <= Date.now();
      setScheduleMessage(
        schedulePassed
          ? "The failed video was retried. If the original time passed, choose a new time after the render completes."
          : "The failed video was returned to the render queue.",
      );
    } catch (cause) {
      setError((cause as Error).message || "The queued video could not be started.");
    } finally {
      setProcessingJobId("");
    }
  }

  function videoScheduleStatus(job: MediaGenerationJob) {
    return job.status === "failed"
      ? "render failed"
      : job.status !== "completed"
        ? job.auto_publish ? "auto-publish after render" : "approval required after render"
        : job.scheduled_post_status === "published"
          ? "published"
          : job.scheduled_post_status === "needs_attention"
            ? "time passed; reschedule"
            : job.scheduled_post_approved
              ? "approved to publish"
              : "awaiting approval";
  }

  function renderProcessNowButton(job: MediaGenerationJob) {
    if (job.status !== "queued" && job.status !== "failed") return null;
    const retryingFailedJob = job.status === "failed";
    const schedulePassed = retryingFailedJob
      && Boolean(job.scheduled_at)
      && Date.parse(job.scheduled_at as string) <= Date.now();
    return (
      <button
        type="button"
        className="button secondary"
        disabled={Boolean(processingJobId)}
        onClick={() => void processQueuedVideo(job)}
      >
        {processingJobId === job.id
            ? <LoaderCircle className="spin" size={13} />
            : <Play size={13} />}
        {schedulePassed ? "Retry & reschedule" : retryingFailedJob ? "Retry video" : "Process now"}
      </button>
    );
  }

  function renderVideoJobDetails(job: MediaGenerationJob) {
    const schedulePassed = Boolean(job.scheduled_at)
      && Date.parse(job.scheduled_at as string) <= Date.now();
    return (
      <>
        <p>{job.prompt}</p>
        {job.narration_text && <p><b>Narration:</b> {job.narration_text}</p>}
        {job.caption && <p><b>Post caption:</b> {job.caption}</p>}
        {job.status === "processing" && <div className="media-progress"><span /></div>}
        {job.output_url && <video className="video-job-preview" src={job.output_url} controls preload="metadata" />}
        {job.last_error && <p className="error-text">{job.last_error}</p>}
        {schedulePassed && job.status !== "completed" && (
          <p className="form-hint">The original posting time has passed. A new time will be required after this retry completes.</p>
        )}
        {job.scheduled_post_id && job.scheduled_post_status === "scheduled" && !job.scheduled_post_approved && (
            <button type="button" className="button secondary" disabled={approvingJobId === job.id} onClick={() => void approveVideoPost(job)}>
              {approvingJobId === job.id ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />} Approve scheduled post
            </button>
        )}
        {job.status === "completed" && job.output_url
            && (!job.scheduled_post_id || job.scheduled_post_status === "needs_attention") && (
              scheduleDrafts[job.id] ? (
                <div className="video-reschedule-form">
                  <label>Post date and time<input type="datetime-local" value={scheduleDrafts[job.id].scheduledAt} onChange={(event) => setScheduleDrafts((current) => ({
                    ...current,
                    [job.id]: { ...current[job.id], scheduledAt: event.target.value },
                  }))} /></label>
                  <label>Caption<textarea rows={2} maxLength={5000} value={scheduleDrafts[job.id].caption} onChange={(event) => setScheduleDrafts((current) => ({
                    ...current,
                    [job.id]: { ...current[job.id], caption: event.target.value },
                  }))} /></label>
                  <label className="auto-approve-option">
                    <span className="auto-approve-copy"><b>Auto-publish</b><small>Off by default; otherwise approve the post after scheduling.</small></span>
                    <input type="checkbox" checked={scheduleDrafts[job.id].autoPublish} onChange={(event) => setScheduleDrafts((current) => ({
                      ...current,
                      [job.id]: { ...current[job.id], autoPublish: event.target.checked },
                    }))} />
                  </label>
                  <button type="button" className="button primary" disabled={approvingJobId === job.id || !scheduleDrafts[job.id].scheduledAt || !scheduleDrafts[job.id].caption.trim()} onClick={() => void scheduleCompletedVideo(job)}>
                    {approvingJobId === job.id ? <LoaderCircle className="spin" size={13} /> : <CalendarDays size={13} />} Save schedule
                  </button>
                </div>
              ) : (
                <button type="button" className="button secondary" onClick={() => startSchedulingVideo(job)}>
                  <CalendarDays size={13} /> {job.scheduled_post_status === "needs_attention" ? "Choose a new time" : "Schedule completed video"}
                </button>
              )
            )}
      </>
    );
  }

  function renderVideoJob(job: MediaGenerationJob, selectable = false) {
    const channelName = accounts.find((item) => item.id === job.account_id)?.display_name ?? "Page video";
    const isSelectable = job.status !== "processing"
      && !["processing", "published"].includes(job.scheduled_post_status ?? "");
    return (
      <article className="video-job-card" key={job.id}>
        {selectable && <label className="video-job-select">
          <input
            type="checkbox"
            checked={selectedScheduledJobIds.includes(job.id)}
            disabled={!isSelectable || deletingScheduledVideos}
            aria-label={`Select scheduled video for ${channelName}`}
            onChange={(event) => setSelectedScheduledJobIds((current) => event.target.checked
              ? [...current, job.id]
              : current.filter((id) => id !== job.id))}
          />
          <span>{isSelectable ? "Select schedule" : "Cannot delete while rendering or after publishing"}</span>
        </label>}
        <div className="video-job-header">
          <div><b>{channelName}</b><small>{job.image_audio_mode ? "Image + audio batch" : `${job.final_seconds}s render`} · {job.stage.replace(/_/g, " ")}</small></div>
          <span className={`video-job-status ${job.status}`}>{job.status}</span>
        </div>
        {renderProcessNowButton(job)}
        <button type="button" className="button secondary video-job-open" onClick={() => setSelectedVideoJobId(job.id)}><ArrowRight size={13} /> Open details</button>
        {job.scheduled_at && (
          <div className="video-job-schedule">
            <Clock3 size={14} />
              <span><time dateTime={job.scheduled_at}>{new Date(job.scheduled_at).toLocaleString()}</time> · {videoScheduleStatus(job)}</span>
          </div>
        )}
        <details className="video-job-details">
          <summary>View video details</summary>
            {renderVideoJobDetails(job)}
        </details>
      </article>
    );
  }

  async function previewAudioBatch() {
    if (!accountId || !batchAudioAssetId) {
      setError("Choose a page and audio track before creating a preview.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const preview = await api<ImageAudioPreview>("/api/assets/image-audio-preview", token, {
        method: "POST",
        body: JSON.stringify({ account_id: accountId, audio_asset_id: batchAudioAssetId }),
      });
      setAudioBatchPreview(preview);
      setAudioBatchApprovedLyrics(preview.lyrics || preview.transcript);
    } catch (cause) {
      setError((cause as Error).message || "Audio preview could not be generated.");
    } finally {
      setBusy(false);
    }
  }

  async function createImageAudioBatch(event: React.FormEvent) {
    event.preventDefault();
    if (!accountId || !batchAudioAssetId || !audioBatchPreview) {
      setError("Choose an audio track and generate its preview before creating videos.");
      return;
    }
    if (batchImageSource !== "ai" && !batchImageAssetIds.length) {
      setError("Choose at least one uploaded image or select AI image generation.");
      return;
    }
    if (audioBatchPreview.lyrics && !audioBatchApprovedLyrics.trim()) {
      setError("Review the detected lyrics and approve the text before generating this batch.");
      return;
    }
    setBusy(true);
    setError("");
    setScheduleMessage("");
    try {
      const result = await api<ImageAudioBatchResult>("/api/assets/image-audio-batch", token, {
        method: "POST",
        body: JSON.stringify({
          account_id: accountId,
          audio_asset_id: batchAudioAssetId,
          image_asset_ids: batchImageAssetIds,
          image_source: batchImageSource,
          video_count: audioBatchCount,
          clip_seconds: audioBatchClipSeconds,
          campaign_goal: audioBatchGoal,
          approved_lyrics: audioBatchApprovedLyrics,
          overlay_style: audioBatchOverlayStyle,
          language,
        }),
      });
      const queuedCount = result.queued_jobs.length;
      setScheduleMessage(`Queued ${queuedCount} image-and-audio video${queuedCount === 1 ? "" : "s"}. Rendering continues in the background and completed files will appear in Assets.`);
      setAudioBatchPreview(result.preview);
      setShowImageAudioForm(false);
      const refreshed = await api<VideoStudioJobs>("/api/video-studio/jobs", token);
      setJobs(refreshed.jobs);
      setKaggleStatus({
        autostartReady: refreshed.kaggle_autostart_ready,
        missingSettings: refreshed.kaggle_autostart_missing,
        bridgeActive: refreshed.kaggle_bridge_active,
        bridgeName: refreshed.media_bridge_name ?? null,
      });
      await onAssetsUpdated();
    } catch (cause) {
      setError((cause as Error).message || "The image-and-audio batch could not be created.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="video-studio-layout">
      <div className="video-studio-controls">
        <div className="video-studio-toolbar">
          <div><div className="section-kicker">VIDEO CREATOR</div><h3>{studioMode === "ai_video" ? "AI motion video" : "Image + audio batch"}</h3></div>
          <div className="video-studio-toolbar-actions">
            <div className="video-mode-switch" role="group" aria-label="Video creation mode">
              <button type="button" aria-pressed={studioMode === "ai_video"} className={studioMode === "ai_video" ? "selected" : ""} onClick={() => setStudioMode("ai_video")}><Video size={14} /> AI video</button>
              <button type="button" aria-pressed={studioMode === "image_audio"} className={studioMode === "image_audio" ? "selected" : ""} onClick={() => setStudioMode("image_audio")}><Play size={14} /> Image + audio</button>
            </div>
            <button type="button" className="button primary" onClick={() => {
              setStudioMode("ai_video");
              setShowAIVideoForm(true);
            }}><Plus size={14} /> Create AI video</button>
            <button type="button" className="button secondary" onClick={() => {
              setStudioMode("image_audio");
              setShowImageAudioForm(true);
            }}><Plus size={14} /> Create batch</button>
          </div>
        </div>
        {kaggleStatus && !kaggleStatus.bridgeActive && !kaggleStatus.autostartReady && <p className="error-text" role="alert">
          Automatic Kaggle startup is not ready. Add these settings to the Render API service: {kaggleStatus.missingSettings.join(", ")}.
          Until then, renders may retry on Hugging Face instead of starting Kaggle.
        </p>}
        {kaggleStatus?.autostartReady && !kaggleStatus.bridgeActive && <p className="form-hint video-kaggle-status" role="status">
          Automatic Kaggle startup is configured. Render will request the kernel when a video needs it.
        </p>}
        {kaggleStatus?.bridgeActive && <p className="form-hint video-kaggle-status" role="status">
          {kaggleStatus.bridgeName
            ? `${kaggleStatus.bridgeName} video bridge is connected.`
            : "The video bridge is connected."}
        </p>}
      </div>
      {showImageAudioForm && <Modal
        title="Create image + audio batch"
        description="Preview the audio, review detected lyrics, then create a batch from random song segments."
        onClose={() => setShowImageAudioForm(false)}
        size="large"
      >
      <form className="video-studio-form image-audio-batch-form" onSubmit={createImageAudioBatch}>
        <div className="media-studio-intro">
          <span className="media-studio-icon"><Play size={20} /></span>
          <div><b>Turn one track into a set of short videos</b><p>Each output uses a random segment, a selected or generated image, and reviewed lyric or transcript overlays.</p></div>
        </div>
        <label>Social page<select required value={accountId} onChange={(event) => {
          setAccountId(event.target.value);
          setBatchAudioAssetId("");
          setBatchImageAssetIds([]);
          setAudioBatchPreview(null);
          setAudioBatchApprovedLyrics("");
        }}><option value="">Choose a connected page</option>{accounts.map((item) => <option value={item.id} key={item.id}>{item.display_name} · {item.platform}</option>)}</select></label>
        <SelectedMediaPreview asset={audioAssets.find((asset) => asset.id === batchAudioAssetId)} label="Selected audio track" />
        <label>Audio track<select required value={batchAudioAssetId} onChange={(event) => {
          setBatchAudioAssetId(event.target.value);
          setAudioBatchPreview(null);
          setAudioBatchApprovedLyrics("");
        }}><option value="">Choose audio</option>{audioAssets.map((asset) => <option value={asset.id} key={asset.id}>{asset.original_name}</option>)}</select></label>
        <div className="audio-preview-actions"><button type="button" className="button secondary" disabled={!batchAudioAssetId || busy} onClick={() => void previewAudioBatch()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Preview transcript &amp; lyrics</button>{audioBatchPreview && <span>{Math.round(audioBatchPreview.duration_seconds)}s · {audioBatchPreview.language} · music {audioBatchPreview.music_present ? "detected" : "not detected"}</span>}</div>
        {audioBatchPreview && <div className="audio-preview-review">
          <label>Transcript · {audioBatchPreview.language}<textarea rows={4} readOnly value={audioBatchPreview.transcript} /></label>
          <label>Review and approve lyrics / overlay text · {audioBatchPreview.lyrics_language}<textarea rows={5} maxLength={20000} value={audioBatchApprovedLyrics} onChange={(event) => setAudioBatchApprovedLyrics(event.target.value)} placeholder="Edit the detected lyrics or add approved overlay text." /></label>
        </div>}
        <div className="form-pair">
          <label>Image source<select value={batchImageSource} onChange={(event) => setBatchImageSource(event.target.value as typeof batchImageSource)}><option value="uploaded">Uploaded images</option><option value="ai">Generate images</option><option value="mixed">Mix uploaded and generated</option></select></label>
          <label>Videos in batch<input type="number" min={1} max={20} value={audioBatchCount} onChange={(event) => setAudioBatchCount(Math.max(1, Math.min(20, Number(event.target.value) || 1)))} /></label>
        </div>
        {batchImageSource !== "ai" && <fieldset className="batch-image-picker">
          <legend>Uploaded images <small>{batchImageAssetIds.length} selected</small></legend>
          {imageAssets.length ? <div className="batch-image-grid">
            {imageAssets.map((asset) => {
              const selected = batchImageAssetIds.includes(asset.id);
              return <button type="button" key={asset.id} className={`batch-image-option ${selected ? "selected" : ""}`} aria-pressed={selected} onClick={() => setBatchImageAssetIds((current) => selected ? current.filter((id) => id !== asset.id) : [...current, asset.id])}>
                {asset.download_url
                  ? <img src={asset.download_url} alt="" onError={(event) => {
                      event.currentTarget.style.display = "none";
                      event.currentTarget.parentElement?.classList.add("preview-failed");
                    }} />
                  : <span className="batch-image-placeholder"><FileImage size={19} /></span>}
                <span><b>{asset.original_name}</b><small>{selected ? "Selected" : "Select image"}</small></span>
                {selected && <i><Check size={12} /></i>}
              </button>;
            })}
          </div> : <p className="batch-image-empty">No uploaded images are available for this page.</p>}
        </fieldset>}
        <div className="form-pair">
          <label>Clip duration<select value={audioBatchClipSeconds} onChange={(event) => setAudioBatchClipSeconds(Number(event.target.value))}>{[15, 20, 30, 45, 60].map((seconds) => <option value={seconds} key={seconds}>{seconds} seconds</option>)}</select></label>
          <label>Overlay style<select value={audioBatchOverlayStyle} onChange={(event) => setAudioBatchOverlayStyle(event.target.value as typeof audioBatchOverlayStyle)}><option value="lyric">Lyrics</option><option value="headline">Transcript text</option><option value="mixed">Mix lyrics and transcript</option></select></label>
        </div>
        <label>Campaign goal <small>Optional visual guidance for generated images.</small><textarea maxLength={5000} rows={2} value={audioBatchGoal} onChange={(event) => setAudioBatchGoal(event.target.value)} placeholder="What should these short videos communicate?" /></label>
        <div className="video-studio-submit"><button className="button primary" disabled={busy || !accountId || !batchAudioAssetId || !audioBatchPreview || (batchImageSource !== "ai" && !batchImageAssetIds.length)}>{busy ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />} Create {audioBatchCount} videos</button><small>Audio is split into random segments. Videos are added to this channel’s Assets library.</small></div>
        {error && <p className="error-text" role="alert">{error}</p>}
      </form>
      </Modal>}
      {showAIVideoForm && <Modal
        title="Create AI video"
        description="Configure motion, narration, music, posting, and campaign details."
        onClose={() => setShowAIVideoForm(false)}
        size="large"
      >
      <form className="video-studio-form" onSubmit={createVideo}>
        <div className="video-studio-intro">
          <span className="media-studio-icon"><Video size={20} /></span>
          <div><b>Plan a complete moving story</b><p>Each selected second is generated as motion, with varied shots instead of a still-image extension.</p></div>
        </div>
        <label>Social page
          <select required value={accountId} onChange={(event) => {
            const nextChannel = accounts.find((item) => item.id === event.target.value);
            setAccountId(event.target.value);
            setCampaignId("");
            setLanguage(languageName(nextChannel?.profile.languages.find((code) => supportedLanguageCodes.has(code)) ?? "en"));
            setCharacterReferenceAssetId("");
            setVoiceReferenceAssetId("");
            setSoundtrackAssetId("");
          }}>
            <option value="">Choose a connected page</option>
            {accounts.map((item) => <option value={item.id} key={item.id}>{item.display_name} · {item.platform}</option>)}
          </select>
        </label>
        {channel && (
          <div className="video-brand-preview" style={{ borderColor: channel.profile.primary_color }}>
            {logoAsset?.download_url
              ? <img src={logoAsset.download_url} alt={`${channel.display_name} page logo`} />
              : <span className="video-brand-missing"><ImagePlus size={16} /> Page logo required</span>}
            <span><b>{channel.display_name}</b><small>Page colors and logo are applied to every generated video.</small></span>
            {!logoAsset?.download_url && <button type="button" className="button secondary" onClick={onSetPageLogo}>Set page logo</button>}
          </div>
        )}
        {channel && <label>Campaign connection
          <select value={campaignId} onChange={(event) => {
            const nextCampaignId = event.target.value;
            const nextCampaign = eligibleCampaigns.find((item) => item.id === nextCampaignId);
            setCampaignId(nextCampaignId);
            if (nextCampaign && new Date(scheduledAt) < new Date(nextCampaign.starts_at)) {
              setScheduledAt(defaultVideoScheduleTime(nextCampaign.starts_at));
            }
          }}>
            <option value="">Standalone video for this page</option>
            {eligibleCampaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <label>Visual direction<textarea required minLength={10} maxLength={2400} rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the story, subject, setting, lighting, and the change viewers should see." /></label>
        <fieldset>
          <legend>Text overlay</legend>
          <label>Animated text overlay<input type="text" maxLength={240} value={overlayText} onChange={(event) => setOverlayText(event.target.value)} placeholder="Optional message shown over the moving image" /></label>
          <p className="form-hint">Text is rendered into the generated video frames.</p>
        </fieldset>
        <div className="form-pair">
          <label>Video length
            <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
              {[5, 10, 15, 20, 25, 30].map((seconds) => <option value={seconds} key={seconds}>{seconds} seconds</option>)}
            </select>
          </label>
          <label>Character appearance reference
            <select value={characterReferenceAssetId} onChange={(event) => setCharacterReferenceAssetId(event.target.value)}>
              <option value="">No reference image</option>
              {imageAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}
            </select>
          </label>
        </div>
        <SelectedMediaPreview asset={characterReferenceAsset} label="Character reference image" />
        <p className="form-hint"><CircleHelp size={13} /> The free Kaggle text-to-video model uses a reference image's description as guidance; it cannot guarantee an exact person or character match.</p>
        <fieldset>
          <legend>Narration and music</legend>
          <div className="form-pair">
            <label>Language<select value={language} onChange={(event) => setLanguage(event.target.value)}>{selectedLanguage.map((code) => <option value={languageName(code)} key={code}>{languageName(code)}</option>)}</select></label>
            <label>Delivery<select value={tone} onChange={(event) => setTone(event.target.value)}>{["Warm and reassuring", "Bright and energetic", "Calm and reflective", "Confident and persuasive", "Clear and educational"].map((item) => <option value={item} key={item}>{item}</option>)}</select></label>
          </div>
          <label>Narration script<textarea maxLength={2400} rows={3} value={narrationText} onChange={(event) => setNarrationText(event.target.value)} placeholder="Optional voice-over; enter a script or suggest one with AI." /></label>
          <button type="button" className="button secondary media-studio-suggest" disabled={suggestingNarration || !accountId} onClick={() => void suggestNarration()}>
            {suggestingNarration ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Suggest narration for {duration}s
          </button>
          <p className="form-hint">Narration is synthesized when a script is provided and trimmed to the selected video length.</p>
          <div className="form-pair">
            <label>Voice sample
              <select value={voiceReferenceAssetId} onChange={(event) => {
                setVoiceReferenceAssetId(event.target.value);
                setVoiceReferenceText("");
              }}>
                <option value="">Use the default voice</option>
                {audioAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}
              </select>
            </label>
            <label>Music track
              <select value={soundtrackAssetId} onChange={(event) => setSoundtrackAssetId(event.target.value)}>
                <option value="">No background track</option>
                {audioAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}
              </select>
            </label>
          </div>
          <SelectedMediaPreview asset={voiceReferenceAsset} label="Voice reference sample" />
          <SelectedMediaPreview asset={soundtrackAsset} label="Soundtrack preview" />
          {voiceReferenceAssetId && <label>Voice sample transcript<textarea required maxLength={2400} rows={2} value={voiceReferenceText} onChange={(event) => setVoiceReferenceText(event.target.value)} /></label>}
        </fieldset>
        <fieldset>
          <legend>Posting</legend>
          <label className="check-option media-consent"><input type="checkbox" checked={scheduleVideo} onChange={(event) => setScheduleVideo(event.target.checked)} /><span><Check size={12} /></span>Schedule this video when rendering completes</label>
          {!scheduleVideo && <label>Number of videos<input type="number" min={1} max={20} value={batchCount} onChange={(event) => setBatchCount(Math.max(1, Math.min(20, Number(event.target.value) || 1)))} /></label>}
          {scheduleVideo && <>
            <div className="form-pair">
              <label>Post date and time<input type="datetime-local" required value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} /></label>
              <label>Post caption<textarea required maxLength={5000} rows={2} value={caption} onChange={(event) => setCaption(event.target.value)} /></label>
            </div>
            {!scheduleTimeIsFuture && <p className="error-text" role="alert">Choose a future schedule start time.</p>}
            <div className="form-pair">
              <label>Posts per day<select value={postsPerDay} onChange={(event) => setVideoPostsPerDay(Number(event.target.value))}>{[1, 2, 3, 4].map((count) => <option value={count} key={count}>{count} per day</option>)}</select></label>
              <label>Schedule length<select value={scheduleDays} onChange={(event) => setScheduleDays(Number(event.target.value))}>{[1, 3, 7, 14, 30].map((days) => <option value={days} key={days}>{days} day{days === 1 ? "" : "s"}</option>)}</select></label>
            </div>
            <p className="form-hint">This queues {postsPerDay * scheduleDays} videos, spacing each day&apos;s posts across the day from the selected start time.</p>
            {campaignId && <p className="form-hint">Choose a time within the selected campaign's date range.</p>}
            <label className="auto-approve-option">
              <span className="auto-approve-copy"><b>Auto-publish after rendering</b><small>Off by default. When enabled, the completed post is approved for its scheduled time.</small></span>
              <input type="checkbox" checked={autoPublish} onChange={(event) => setAutoPublish(event.target.checked)} />
            </label>
          </>}
        </fieldset>
        <fieldset>
          <legend>Subscription end card</legend>
          <div className="form-pair">
            <label>Platform<select value={ctaPlatform} onChange={(event) => setCtaPlatform(event.target.value as typeof ctaPlatform)}><option value="">No end card</option>{["YouTube", "Facebook", "TikTok", "Instagram"].map((platform) => <option value={platform} key={platform}>{platform}</option>)}</select></label>
            <label>Channel name or handle<input type="text" maxLength={160} value={ctaHandle} onChange={(event) => setCtaHandle(event.target.value)} placeholder="@yourchannel" /></label>
          </div>
          <label>Channel URL<input type="url" maxLength={500} value={ctaUrl} onChange={(event) => setCtaUrl(event.target.value)} placeholder="https://..." /></label>
          <p className="form-hint">A two-second final frame invites viewers to subscribe or follow on the selected platform.</p>
          {hasEndCard && <p className="form-hint">The end card uses 2 seconds of the selected {duration}-second video; AI motion is set to {motionDuration} seconds to fit.</p>}
        </fieldset>
        <label className="check-option media-consent"><input type="checkbox" checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} /><span><Check size={12} /></span>I have permission to use submitted voice recordings and people shown in reference images.</label>
        <div className="video-studio-submit">
          <button className="button primary" disabled={busy || !accountId || !logoAsset || !consentConfirmed || (voiceReferenceAssetId && !voiceReferenceText.trim()) || (scheduleVideo && (!scheduleTimeIsFuture || !caption.trim()))}>
            {busy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
            {scheduleVideo ? "Queue video & schedule post" : "Queue video"}
          </button>
          <small>30-second generation is best-effort on free shared Kaggle capacity and may take a while.</small>
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
      </form>
      </Modal>}
      <section className="video-studio-jobs">
        <div className="video-jobs-heading"><div><div className="section-kicker">POSTING PLAN</div><h3>Scheduled videos</h3></div><span>{scheduledJobs.length} scheduled</span></div>
        {scheduledJobs.length > 0 && <div className="scheduled-video-actions">
          <label className="scheduled-video-select-all">
            <input
              type="checkbox"
              checked={allScheduledJobsSelected}
              disabled={!selectableScheduledJobs.length || deletingScheduledVideos}
              onChange={(event) => setSelectedScheduledJobIds(event.target.checked
                ? selectableScheduledJobs.map((job) => job.id)
                : [])}
            />
            <span>Select all</span>
          </label>
          <div>
            <button
              type="button"
              className="button secondary"
              disabled={!selectedScheduledJobIds.length || deletingScheduledVideos}
              onClick={() => void deleteScheduledVideos()}
            >
              {deletingScheduledVideos ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}
              Delete selected ({selectedScheduledJobIds.length})
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={deletingScheduledVideos}
              onClick={() => void deleteScheduledVideos(true)}
            >
              <Trash2 size={14} /> Delete all
            </button>
          </div>
        </div>}
        {scheduleMessage && <p className="scheduled-video-message" role="status">{scheduleMessage}</p>}
        {scheduledJobs.length ? (
          <>
            <div className="video-scheduled-grid">{visibleScheduledJobs.map((job) => renderVideoJob(job, true))}</div>
            <VideoJobsPagination
              label="Scheduled video pages"
              page={activeScheduledPage}
              pageSize={VIDEO_JOB_PAGE_SIZE}
              total={scheduledJobs.length}
              onChange={setScheduledPage}
            />
          </>
        ) : <div className="empty-state compact"><b>No videos scheduled yet</b><p>Schedule a video while creating it, or schedule a finished render from the queue.</p></div>}
        <div className="video-jobs-heading video-render-heading"><div><div className="section-kicker">RENDER QUEUE</div><h3>Recent renders</h3></div><span>{unscheduledJobs.length} unscheduled</span></div>
        {unscheduledJobs.length
          ? <>
            <div className="video-render-grid">{visibleUnscheduledJobs.map((job) => renderVideoJob(job))}</div>
            <VideoJobsPagination
              label="Recent render pages"
              page={activeRenderPage}
              pageSize={VIDEO_JOB_PAGE_SIZE}
              total={unscheduledJobs.length}
              onChange={setRenderPage}
            />
          </>
          : <div className="empty-state compact"><b>No unscheduled renders</b><p>Submit a video brief to create your first branded render.</p></div>}
      </section>
      {selectedVideoJobId && (() => {
        const job = jobs.find((item) => item.id === selectedVideoJobId);
        if (!job) return null;
        const accountName = accounts.find((item) => item.id === job.account_id)?.display_name ?? "Channel";
        return <Modal title="Video job details" description={`${accountName} · ${job.stage.replace(/_/g, " ")}`} size="large" onClose={() => setSelectedVideoJobId(null)}>
          <div className="video-detail-window">
            <div className="video-detail-status"><span className={`media-job-state ${job.status}`}>{job.status}</span><span>{job.final_seconds}s final edit</span>{job.scheduled_at && <time dateTime={job.scheduled_at}>{new Date(job.scheduled_at).toLocaleString()}</time>}</div>
            <div className="video-detail-copy"><b>Visual direction</b><p>{job.prompt}</p>{job.caption && <><b>Post caption</b><p>{job.caption}</p></>}{job.last_error && <p className="error-text">{job.last_error}</p>}</div>
            {job.output_url && <video className="video-detail-preview" src={job.output_url} controls playsInline preload="metadata" />}
            <div className="video-detail-actions">
              {job.status === "queued" && renderProcessNowButton(job)}
              {job.scheduled_post_status === "needs_attention" && <button type="button" className="button primary" disabled={approvingJobId === job.id} onClick={() => void retryScheduledVideoPost(job)}>{approvingJobId === job.id ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />} Retry post now</button>}
              {job.status === "completed" && job.output_url && <button type="button" className="button secondary" onClick={() => startSchedulingVideo(job)}><CalendarDays size={14} /> {job.scheduled_post_status === "needs_attention" ? "Choose a new time" : "Schedule or reschedule"}</button>}
              {job.scheduled_at && !["processing", "published"].includes(job.scheduled_post_status ?? "") && <button type="button" className="button secondary danger" disabled={deletingScheduledVideos} onClick={() => void deleteScheduledVideo(job)}><Trash2 size={14} /> Delete schedule</button>}
            </div>
            {renderVideoJobDetails(job)}
          </div>
        </Modal>;
      })()}
    </div>
  );
}

function VideoJobsPagination({
  label,
  page,
  pageSize,
  total,
  onChange,
}: {
  label: string;
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const pageCount = Math.ceil(total / pageSize);
  if (pageCount <= 1) return null;
  return (
    <nav className="video-jobs-pagination" aria-label={label}>
      <span aria-live="polite">
        Showing {page * pageSize + 1}-{Math.min((page + 1) * pageSize, total)} of {total}
      </span>
      <div className="video-jobs-pagination-controls">
        <button type="button" className="button secondary" disabled={page === 0} onClick={() => onChange(page - 1)}>
          Previous
        </button>
        <span>Page {page + 1} of {pageCount}</span>
        <button type="button" className="button secondary" disabled={page + 1 >= pageCount} onClick={() => onChange(page + 1)}>
          Next
        </button>
      </div>
    </nav>
  );
}

function defaultVideoScheduleTime(notBefore?: string) {
  const scheduled = new Date(Date.now() + 2 * 60 * 60 * 1000);
  if (notBefore) {
    const minimum = new Date(notBefore);
    if (minimum > scheduled) scheduled.setTime(minimum.getTime());
  }
  scheduled.setSeconds(0, 0);
  return new Date(scheduled.getTime() - scheduled.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function SelectedMediaPreview({
  asset,
  label,
}: {
  asset?: MarketingAsset;
  label: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [asset?.id, asset?.download_url]);
  if (!asset) return null;

  return (
    <div className={`selected-media-preview ${asset.media_type.startsWith("audio/") ? "audio" : "image"}`}>
      {asset.media_type.startsWith("audio/")
        ? <audio src={asset.download_url} controls preload="metadata" aria-label={`${label}: ${asset.original_name}`} />
        : imageFailed
          ? <span className="selected-media-placeholder"><FileImage size={22} /><small>Preview unavailable</small></span>
          : <img
              src={asset.download_url}
              alt={`${label}: ${asset.original_name}`}
              loading="lazy"
              onError={() => setImageFailed(true)}
            />}
      <span><b>{label}</b><small>{asset.original_name}</small></span>
    </div>
  );
}

function CampaignMediaStudio({
  campaign,
  accounts,
  assets,
  token,
  onClose,
  onAssetsUpdated,
}: {
  campaign: Campaign;
  accounts: SocialAccount[];
  assets: MarketingAsset[];
  token: string;
  onClose: () => void;
  onAssetsUpdated: () => Promise<void>;
}) {
  const [accountId, setAccountId] = useState(campaign.account_ids[0] ?? "");
  const [prompt, setPrompt] = useState(
    `${campaign.objective}\nCampaign: ${campaign.name}\nAudience/location: ${[...campaign.geography.cities, ...campaign.geography.regions, ...campaign.geography.countries].join(", ") || "Use an inclusive, locally relevant setting."}`.slice(0, 2390),
  );
  const [motionSeconds, setMotionSeconds] = useState(2);
  const [finalSeconds, setFinalSeconds] = useState(10);
  const [narrationText, setNarrationText] = useState("");
  const [voiceReferenceText, setVoiceReferenceText] = useState("");
  const [language, setLanguage] = useState("English");
  const [tone, setTone] = useState("Warm and reassuring");
  const [voiceReferenceAssetId, setVoiceReferenceAssetId] = useState("");
  const [soundtrackAssetId, setSoundtrackAssetId] = useState("");
  const [sourceImageAssetId, setSourceImageAssetId] = useState("");
  const [posterAssetId, setPosterAssetId] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [jobs, setJobs] = useState<MediaGenerationJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState("");
  const refreshedJobs = useRef(new Set<string>());
  const onAssetsUpdatedRef = useRef(onAssetsUpdated);
  onAssetsUpdatedRef.current = onAssetsUpdated;

  const campaignReference = campaign.campaign_code ?? campaign.id;
  const accountAssets = assets.filter((asset) => asset.account_id === accountId);
  const imageAssets = accountAssets.filter((asset) => asset.media_type.startsWith("image/"));
  const audioAssets = accountAssets.filter((asset) => asset.media_type.startsWith("audio/"));
  const voiceReferenceAsset = audioAssets.find((asset) => asset.id === voiceReferenceAssetId);
  const soundtrackAsset = audioAssets.find((asset) => asset.id === soundtrackAssetId);
  const sourceImageAsset = imageAssets.find((asset) => asset.id === sourceImageAssetId);
  const posterAsset = imageAssets.find((asset) => asset.id === posterAssetId);
  const accountLanguages = accounts.find((item) => item.id === accountId)?.profile.languages ?? [];
  const supportedLanguageCodes = new Set([
    "de", "en", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh",
  ]);
  const voiceLanguages = accountLanguages.some((code) => supportedLanguageCodes.has(code))
    ? accountLanguages.filter((code) => supportedLanguageCodes.has(code))
    : ["en"];

  useEffect(() => {
    let active = true;
    async function refreshJobs() {
      try {
        const response = await api<{ jobs: MediaGenerationJob[] }>(
          `/api/campaigns/${campaignReference}/media-jobs`,
          token,
        );
        if (!active) return;
        setJobs(response.jobs);
        const completed = response.jobs.filter((job) => job.status === "completed" && !refreshedJobs.current.has(job.id));
        if (completed.length) {
          completed.forEach((job) => refreshedJobs.current.add(job.id));
          await onAssetsUpdatedRef.current();
        }
      } catch (cause) {
        if (active) setError((cause as Error).message || "Media job status could not be loaded.");
      }
    }
    void refreshJobs();
    const timer = window.setInterval(() => void refreshJobs(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [campaign.id, campaignReference, token]);

  async function suggestNarration() {
    const channel = accounts.find((item) => item.id === accountId);
    if (!channel) return;
    setSuggesting(true);
    setError("");
    try {
      const result = await api<{ text: string }>(`/api/accounts/${channel.id}/ai/generate`, token, {
        method: "POST",
        body: JSON.stringify({
          max_tokens: 300,
          prompt: [
            "Write a natural, concise spoken narration for a social-media campaign video.",
            `Campaign: ${campaign.name}.`,
            `Objective: ${campaign.objective}.`,
            `Campaign voice: ${campaign.tone}.`,
            `Language: ${language}.`,
            "Use 1-3 short sentences, avoid unsupported claims and stage directions, and return only narration text.",
          ].join("\n"),
        }),
      });
      setNarrationText(result.text.trim());
    } catch (cause) {
      setError((cause as Error).message || "Narration could not be suggested.");
    } finally {
      setSuggesting(false);
    }
  }

  async function createJob(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const job = await api<MediaGenerationJob>(`/api/campaigns/${campaignReference}/media-jobs`, token, {
        method: "POST",
        body: JSON.stringify({
          account_id: accountId,
          prompt,
          motion_seconds: motionSeconds,
          final_seconds: finalSeconds,
          narration_text: narrationText,
          voice_reference_text: voiceReferenceText,
          language,
          tone,
          voice_reference_asset_id: voiceReferenceAssetId || null,
          soundtrack_asset_id: soundtrackAssetId || null,
          source_image_asset_id: sourceImageAssetId || null,
          poster_asset_id: posterAssetId || null,
          consent_confirmed: consentConfirmed,
        }),
      });
      setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
      setMessageForJob(job);
    } catch (cause) {
      setError((cause as Error).message || "Campaign video could not be queued.");
    } finally {
      setBusy(false);
    }
  }

  function setMessageForJob(job: MediaGenerationJob) {
    setError("");
    setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]);
  }

  return (
    <Modal title="Campaign media studio" description={`Create voice-led, mixed-media video for ${campaign.name}.`} onClose={onClose}>
      <form className="modal-form media-studio-form" onSubmit={createJob}>
        <div className="media-studio-intro">
          <span className="media-studio-icon"><Video size={20} /></span>
          <div><b>Shape the story, then queue the render</b><p>AI motion runs for 2, 4, or 10 seconds. Extend the finished edit to 30 seconds with a gently animated photo scene and optional end card.</p></div>
        </div>
        <label>Campaign channel<select required value={accountId} onChange={(event) => {
          const nextAccount = accounts.find((item) => item.id === event.target.value);
          const nextLanguage = nextAccount?.profile.languages.find((code) => supportedLanguageCodes.has(code));
          setAccountId(event.target.value);
          setLanguage(languageName(nextLanguage ?? "en"));
          setVoiceReferenceAssetId("");
          setSoundtrackAssetId("");
          setSourceImageAssetId("");
          setPosterAssetId("");
          setVoiceReferenceText("");
        }}>{accounts.filter((item) => campaign.account_ids.includes(item.id)).map((item) => <option value={item.id} key={item.id}>{item.display_name} · {item.platform}</option>)}</select></label>
        <label>Visual direction<textarea required minLength={10} maxLength={2400} rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
        <div className="form-pair">
          <label>AI motion<select value={motionSeconds} onChange={(event) => setMotionSeconds(Number(event.target.value))}><option value={2}>2 seconds</option><option value={4}>4 seconds</option><option value={10}>10 seconds</option></select></label>
          <label>Final edit<select value={finalSeconds} onChange={(event) => setFinalSeconds(Number(event.target.value))}>{[2, 4, 10, 15, 20, 30].map((seconds) => <option value={seconds} key={seconds}>{seconds} seconds</option>)}</select></label>
        </div>
        <fieldset>
          <legend>Narration and sound</legend>
          <div className="media-studio-inline"><label>Language<select value={language} onChange={(event) => setLanguage(event.target.value)}>{voiceLanguages.map((code) => <option value={languageName(code)} key={code}>{languageName(code)}</option>)}</select></label><label>Delivery<select value={tone} onChange={(event) => setTone(event.target.value)}>{["Warm and reassuring", "Bright and energetic", "Calm and reflective", "Confident and persuasive", "Clear and educational"].map((item) => <option value={item} key={item}>{item}</option>)}</select></label></div>
          {!accountLanguages.some((code) => supportedLanguageCodes.has(code)) && <p className="form-hint"><CircleHelp size={13} /> The voice model does not support this page's configured language. Narration defaults to English; edit or translate the script before generating it.</p>}
          <label>Narration script<textarea maxLength={2400} rows={3} value={narrationText} onChange={(event) => setNarrationText(event.target.value)} placeholder="Write the voice-over, or ask AI to suggest an editable draft." /></label>
          <button type="button" className="button secondary media-studio-suggest" disabled={suggesting || !accountId} onClick={() => void suggestNarration()}>{suggesting ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Suggest narration</button>
          <div className="form-pair">
            <label>Voice sample<select value={voiceReferenceAssetId} onChange={(event) => {
              setVoiceReferenceAssetId(event.target.value);
              setVoiceReferenceText("");
            }}><option value="">Use the default voice</option>{audioAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}</select></label>
            <label>Background audio<select value={soundtrackAssetId} onChange={(event) => setSoundtrackAssetId(event.target.value)}><option value="">No extra soundtrack</option>{audioAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}</select></label>
          </div>
          <SelectedMediaPreview asset={voiceReferenceAsset} label="Voice reference sample" />
          <SelectedMediaPreview asset={soundtrackAsset} label="Soundtrack preview" />
          {voiceReferenceAssetId && <label>Voice sample transcript<textarea required maxLength={2400} rows={2} value={voiceReferenceText} onChange={(event) => setVoiceReferenceText(event.target.value)} placeholder="Write the words spoken in the voice sample; this helps the model clone the voice accurately." /></label>}
          <p className="form-hint"><CircleHelp size={13} /> Narration language support: English, Spanish, Chinese, Japanese, Korean, German, French, Russian, Portuguese, and Italian.</p>
        </fieldset>
        <fieldset>
          <legend>Campaign visuals</legend>
          <div className="form-pair">
            <label>Photo scene<select value={sourceImageAssetId} onChange={(event) => setSourceImageAssetId(event.target.value)}><option value="">Use a frame from generated motion</option>{imageAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}</select></label>
            <label>Promotional end card<select value={posterAssetId} onChange={(event) => setPosterAssetId(event.target.value)}><option value="">No end card</option>{imageAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}</select></label>
          </div>
          <SelectedMediaPreview asset={sourceImageAsset} label="Photo scene preview" />
          <SelectedMediaPreview asset={posterAsset} label="End-card preview" />
          <p className="form-hint"><CircleHelp size={13} /> Free-tier source photos receive a gentle pan/zoom treatment; person extraction and lip-sync are not included in this version. A two-second end card is included within the selected final duration.</p>
        </fieldset>
        <label className="check-option media-consent"><input type="checkbox" checked={consentConfirmed} onChange={(event) => setConsentConfirmed(event.target.checked)} /><span><Check size={12} /></span>I have permission to use every submitted voice recording and person shown in the selected photos.</label>
        <div className="media-studio-submit"><button className="button primary" disabled={busy || !accountId || !consentConfirmed || (voiceReferenceAssetId && !voiceReferenceText.trim()) || motionSeconds > finalSeconds - (posterAssetId ? 2 : 0)}>{busy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} Queue video generation</button><small>Processing runs through the server worker and persists in your campaign.</small></div>
        {error && <p className="error-text" role="alert">{error}</p>}
        <section className="media-job-list" aria-live="polite">
          <h3>Recent campaign renders</h3>
          {jobs.length ? jobs.map((job) => <article className="media-job-card" key={job.id}>
            <div className="media-job-heading"><b>{job.final_seconds}s campaign edit</b><span className={`media-job-state ${job.status}`}>{job.status === "completed" ? "Ready" : job.status === "failed" ? "Failed" : job.status === "processing" ? "Processing" : "Queued"}</span></div>
            {job.status === "processing" && <div className="media-progress"><span /></div>}
            <p>{job.status === "queued"
              ? `${job.last_error || (job.stage === "starting_kaggle" ? "Kaggle startup is in progress." : "Your video is queued for processing.")} Next attempt: ${new Date(job.next_run_at).toLocaleString()}.`
              : job.status === "processing"
                ? `Generating scenes and composing audio · ${job.stage.replaceAll("_", " ")}.`
                : job.status === "failed"
                  ? job.last_error
                  : `${job.motion_seconds}s of generated motion · ${job.language} narration`}</p>
            {job.output_url && <video className="media-job-preview" controls playsInline preload="metadata"><source src={job.output_url} type="video/mp4" /></video>}
          </article>) : <p className="media-job-empty">Your campaign video renders and their progress will appear here.</p>}
        </section>
      </form>
    </Modal>
  );
}

function languageName(code: string): string {
  const names: Record<string, string> = {
    de: "German", en: "English", es: "Spanish", fr: "French", it: "Italian",
    ja: "Japanese", ko: "Korean", pt: "Portuguese", ru: "Russian", zh: "Chinese",
  };
  return names[code] ?? "English";
}

function ChannelCard({ account, onRemove, onAIConfigure, onValidate, onProfile, onTikTokSetup }: { account: SocialAccount; onRemove: (id: string) => void; onAIConfigure: (id: string) => void; onValidate: (id: string) => void; onProfile: (account: SocialAccount) => void; onTikTokSetup: (account: SocialAccount) => void }) {
  const channel = platforms.find((item) => item.id === account.platform) ?? platforms[0];
  const Icon = channel.icon;
  const verified = Boolean(account.credentials_verified_at);
  return <article className={`channel-card channel-card-${account.platform}`}>
    <header className="channel-card-head">
      <span className={`platform-icon ${account.platform}`}><Icon size={18} /></span>
      <div className="channel-card-title"><b>{account.display_name}</b><small>{channel.label} channel</small></div>
      <span className={`connected ${account.platform === "tiktok" || verified ? "verified" : "unverified"}`}><i />{account.platform === "tiktok" ? "Browser publishing" : verified ? "Access verified" : "Needs verification"}</span>
    </header>
    <div className="channel-card-id"><span>Platform ID</span><code>{account.external_id}</code></div>
    <div className="channel-actions" aria-label={`${channel.label} channel actions`}>
      <button type="button" className="channel-action-button" onClick={() => onProfile(account)}><Settings2 size={14} />Page profile</button>
      {account.platform === "tiktok"
        ? <button type="button" className="channel-action-button" onClick={() => onTikTokSetup(account)}><LogOut size={14} />TikTok login</button>
        : <button type="button" className="channel-action-button" onClick={() => onValidate(account.id)}><Check size={14} />Verify access</button>}
      <button type="button" className="channel-action-button" onClick={() => onAIConfigure(account.id)}><Sparkles size={14} />AI settings</button>
      <button type="button" className="channel-action-button danger" onClick={() => onRemove(account.id)}><LogOut size={14} />Disconnect</button>
    </div>
  </article>;
}

function ChannelMini({ account }: { account: SocialAccount }) {
  const channel = platforms.find((item) => item.id === account.platform) ?? platforms[0];
  const Icon = channel.icon;
  return <div className="channel-mini"><span className={`platform-icon small ${account.platform}`}><Icon size={14} /></span><span><b>{account.display_name}</b><small>{channel.label}</small></span><i /></div>;
}

function EmptyState({ icon, title, text, action, onAction }: { icon: React.ReactNode; title: string; text: string; action: string; onAction: () => void }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><b>{title}</b><p>{text}</p><button className="button primary" onClick={onAction}><Plus size={15} /> {action}</button></div>;
}

function SetupStep({ number, title, text, action, onAction, icon }: { number: string; title: string; text: string; action: string; onAction: () => void; icon: React.ReactNode }) {
  return <article className="setup-step"><span className="step-num">{number}</span><span className="step-icon">{icon}</span><div className="step-copy"><b>{title}</b><p>{text}</p></div><button className="button secondary" onClick={onAction}>{action}<ArrowRight size={14} /></button></article>;
}

function Modal({ title, description, onClose, children, size = "default" }: { title: string; description: string; onClose: () => void; children: React.ReactNode; size?: "default" | "large" }) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    document.body.classList.add("modal-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("modal-open");
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCloseRef.current(); }}>
      <section
        ref={dialogRef}
        className={`modal${size === "large" ? " modal-large" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        <header>
          <div><h2 id={titleId}>{title}</h2><p id={descriptionId}>{description}</p></div>
          <button ref={closeButtonRef} type="button" className="icon-button" onClick={() => onCloseRef.current()} aria-label="Close dialog">
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
