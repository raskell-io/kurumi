<script lang="ts">
	import { megabytes } from '$lib/inference/load-progress';
	import { noteBackupMade } from '$lib/storage-risk';
	import { releaseNotesUrl } from '$lib/whats-new';
	import { explainSyncError } from '$lib/sync/explain';
	import SyncCheck from '$lib/components/SyncCheck.svelte';
	import { storedSyncServer, syncAddress, syncToken as cleanSyncToken } from '$lib/sync/server-address';
	import { t, msg } from '$lib/i18n';
	import { dialog } from '$lib/actions/overlay';
	import { switchInstantly } from '$lib/motion';
	import { formatDay } from '$lib/dates/format';
	import { applyEditorFont, DEFAULT_EDITOR_FONT, EDITOR_FONTS, savedEditorFont } from '$lib/editor-fonts';
	import { fadeOut } from '$lib/motion';
	import { autofocus } from '$lib/actions/autofocus';
	import ShortcutSettings from '$lib/components/ShortcutSettings.svelte';
	import AboutKurumi from '$lib/components/AboutKurumi.svelte';
	import PluginSettings from '$lib/components/PluginSettings.svelte';
	import { myNames } from '$lib/work';
	import { linkSuggestionsEnabled, setLinkSuggestionsEnabled } from '$lib/editor/linkSuggest';
	import { labsEnabled, LAB_PAGES } from '$lib/stores/labs';
	import {
		exportMemoryObjectsJSON,
		exportFullJSON,
		analyzeImport,
		importJSON,
		// Settings are about the document (export, backup, sync, reset): the
		// document-only stores, also while a linked folder is the current vault.
		docMemoryObjects as memoryObjects,
		docFolders as folders,
		docVaults as vaults,
		docCurrentVaultId as currentVaultId,
		currentVault,
		getVaultContents,
		syncEncrypted,
		getLoadStats,
		getVaultSizeStats,
		isVaultOptimized,
		optimizeVault,
		undoOptimizeVault,
		hasPreOptimizeCopy,
		noteTasksEnabled,
		setNoteTasksEnabled,
		type ImportAnalysis,
		type ConflictResolution
	} from '$lib/db';
	let noteTasksOn = $state(typeof localStorage === 'undefined' ? true : noteTasksEnabled());
	let writingSuggestionsOn = $state(typeof localStorage === 'undefined' ? true : linkSuggestionsEnabled());
	import {
		exportVaultAsMarkdown,
		exportAllVaultsAsMarkdown,
		type MarkdownExportFormat
	} from '$lib/utils/markdown-export';
	import { showNotice } from '$lib/stores/notice';
	import { importObsidianVault, type ObsidianImportResult } from '$lib/utils/obsidian-import';
	import { importRoamJSON, type RoamImportResult } from '$lib/utils/roam-import';
	import { importEvernoteEnex, type EvernoteImportResult } from '$lib/utils/evernote-import';
	import { importNotionExport, type NotionImportResult } from '$lib/utils/notion-import';
	import { generateBookmarklet } from '$lib/utils/web-clipper';
	import {
		syncState, initSyncState, sync, testConnection,
		testS3Connection, testWebDAVConnection, testLocalFSConnection, testAzureBlobConnection,
		isSyncConfigured, getSyncMethod, setSyncMethod,
		getMirrorMethods, setMirrorMethods, isMethodConfigured,
		isR2SyncConfigured, type SyncMethod
	} from '$lib/sync';
	import { getS3Config, saveS3Config, isS3Configured, type S3Config } from '$lib/sync/s3';
	import { getWebDAVConfig, saveWebDAVConfig, isWebDAVConfigured } from '$lib/sync/webdav';
	import {
		isLocalFSSupported,
		hasLocalFSHandle,
		getLocalFSFolder,
		pickLocalFSDirectory,
		clearLocalFSHandle,
		isLocalFSAllVaults,
		setLocalFSAllVaults,
		type LocalFSFolderInfo
	} from '$lib/sync/local-fs';
	import { getAzureBlobConfig, saveAzureBlobConfig, isAzureBlobConfigured } from '$lib/sync/azure-blob';
	import {
		gitSyncState,
		initGitSyncState,
		getGitSyncConfig,
		saveGitSyncConfig,
		isGitSyncConfigured,
		testGitConnection,
		GIT_PROVIDERS,
		type GitProviderId,
		type GitSyncConfig
	} from '$lib/git';
	import {
		type AIProvider,
		AVAILABLE_MODELS,
		DEFAULT_MODELS,
		getStoredProvider,
		getStoredModel,
		getStoredApiKey,
		saveAISettings,
		isAIConfigured,
		testConnection as testAIConnection
	} from '$lib/ai';
	import {
		localInferenceSettings,
		updateLocalInferenceSettings,
		whisperModelId,
		whisperModelLabel,
		textModelId,
		textModelLabel,
		embedModelId,
		embedModelLabel,
		localModelStatus,
		retryPipeline,
		preloadPipeline,
		clearLocalModelCache,
		type WhisperModelSize,
		type TextModelChoice,
		type EmbedModelChoice,
		type ModelStatus
	} from '$lib/inference';
	import { TTS_MODEL } from '$lib/inference/providers/tts-local';
	import { decodePairing } from '$lib/sync/pairing';
	import { deviceDialog, pendingPairing, pairingApplied, pairingForThisDevice } from '$lib/sync/devices';
	import { enableEncryption, disableEncryption, unlockSync, isLockMessage } from '$lib/sync/crypto';
	import LanguageSetting from '$lib/components/LanguageSetting.svelte';
	import SnapshotSettings from '$lib/components/SnapshotSettings.svelte';
	import DeviceList from '$lib/components/DeviceList.svelte';
	import { reportDialog } from '$lib/diagnostics';
	import { goto } from '$app/navigation';
	import {
		offlineInfo,
		storageInfo,
		requestPersistentStorage,
		resetOfflineCache,
		online,
		type OfflineInfo,
		type StorageInfo
	} from '$lib/pwa';
	import { onMount, untrack } from 'svelte';
	import { vimEnabled, setVimEnabled } from '$lib/editor/vim';
	import { PALETTES, PALETTE_KEY, CUSTOM_CSS_KEY, applyPalette, applyCustomCss } from '$lib/themes';
	import { isTauri } from '$lib/desktop';
	import {
		latestDesktopRelease,
		detectDesktopOS,
		isNewerVersion,
		formatSize,
		FALLBACK_DOWNLOADS,
		LATEST_RELEASE_URL,
		type DesktopRelease
	} from '$lib/desktop/release';
	import { Monitor, Sun, Moon, Upload, Download, AlertTriangle, Check, X, Trash2, RefreshCw, Wifi, Sparkles, ChevronDown, ChevronLeft, ChevronRight, Cloud, Shield, BookOpen, HardDrive, ExternalLink, Smartphone } from 'lucide-svelte';
	import { page } from '$app/stores';
	import GitConflictModal from '$lib/components/GitConflictModal.svelte';
	import {
		notificationsSupported,
		notificationPermission,
		notificationsEnabled,
		setNotificationsEnabled,
		requestNotificationPermission,
		backgroundNotificationsEnabled,
		setBackgroundNotificationsEnabled,
		periodicSyncSupported,
		ensurePeriodicSyncRegistered,
		unregisterPeriodicSync
	} from '$lib/notifications';

	// An address saved without https:// or /sync is put right as it is read.
	let syncToken = $state(storedSyncServer()?.token ?? '');
	let syncUrl = $state(storedSyncServer()?.url ?? '');

	// One name per sync method, everywhere on this page (the choice and the
	// "also copy to" list).
	const SYNC_METHOD_LABELS: Record<Exclude<SyncMethod, null>, string> = {
		r2: msg('Kurumi server'),
		git: msg('Git repository'),
		s3: msg('S3 storage'),
		webdav: msg('WebDAV'),
		'local-fs': msg('A folder on this computer'),
		'azure-blob': msg('Azure storage')
	};
	// Mirror sync methods
	let mirrorMethods = $state<SyncMethod[]>([]);

	function loadMirrors() {
		mirrorMethods = getMirrorMethods();
	}

	function toggleMirror(method: SyncMethod) {
		if (!method) return;
		if (mirrorMethods.includes(method)) {
			mirrorMethods = mirrorMethods.filter((m) => m !== method);
		} else {
			mirrorMethods = [...mirrorMethods, method];
		}
		setMirrorMethods(mirrorMethods);
	}

	// WebDAV state
	let webdavUrl = $state('');
	let webdavUsername = $state('');
	let webdavPassword = $state('');
	let webdavTesting = $state(false);
	let webdavTestResult = $state<{ success: boolean; error?: string } | null>(null);

	function loadWebDAVConfig() {
		const config = getWebDAVConfig();
		if (config) {
			webdavUrl = config.url;
			webdavUsername = config.username;
			webdavPassword = config.password;
		}
	}

	function saveWebDAVSettings() {
		saveWebDAVConfig({ url: webdavUrl.trim(), username: webdavUsername.trim(), password: webdavPassword });
		showSaved = true;
		setTimeout(() => (showSaved = false), 2000);
	}

	async function handleWebDAVTest() {
		webdavTesting = true;
		webdavTestResult = null;
		saveWebDAVSettings();
		webdavTestResult = await testWebDAVConnection();
		webdavTesting = false;
	}

	// Local FS state
	let localFSAvailable = $state(false);
	let localFSConfigured = $state(false);
	let localFSFolder = $state<LocalFSFolderInfo | null>(null);
	let localFSTesting = $state(false);
	let localFSTestResult = $state<{ success: boolean; error?: string; folder?: string } | null>(null);
	let localFSAllVaults = $state(false);

	// Keep the folder details current through syncs, automatic ones too (a
	// sync is also what asks for the folder permission again).
	$effect(() => {
		if ($syncState.status !== 'syncing' && localFSConfigured) {
			void getLocalFSFolder().then((folder) => (localFSFolder = folder));
		}
	});

	async function loadLocalFSState() {
		localFSAvailable = isLocalFSSupported();
		localFSAllVaults = isLocalFSAllVaults();
		localFSConfigured = await hasLocalFSHandle();
		localFSFolder = await getLocalFSFolder();
	}

	async function handlePickFolder() {
		const ok = await pickLocalFSDirectory();
		localFSConfigured = ok;
		localFSFolder = await getLocalFSFolder();
		localFSTestResult = null;
	}

	async function handleClearFolder() {
		await clearLocalFSHandle();
		localFSConfigured = false;
		localFSFolder = null;
		localFSTestResult = null;
	}

	async function handleLocalFSTest() {
		localFSTesting = true;
		localFSTestResult = null;
		localFSTestResult = await testLocalFSConnection();
		localFSTesting = false;
		localFSFolder = await getLocalFSFolder();
	}

	// Azure Blob state
	let azureAccountUrl = $state('');
	let azureContainer = $state('');
	let azureSasToken = $state('');
	let azureTesting = $state(false);
	let azureTestResult = $state<{ success: boolean; error?: string } | null>(null);

	function loadAzureBlobConfig() {
		const config = getAzureBlobConfig();
		if (config) {
			azureAccountUrl = config.accountUrl;
			azureContainer = config.container;
			azureSasToken = config.sasToken;
		}
	}

	function saveAzureBlobSettings() {
		saveAzureBlobConfig({ accountUrl: azureAccountUrl.trim(), container: azureContainer.trim(), sasToken: azureSasToken.trim() });
		showSaved = true;
		setTimeout(() => (showSaved = false), 2000);
	}

	async function handleAzureTest() {
		azureTesting = true;
		azureTestResult = null;
		saveAzureBlobSettings();
		azureTestResult = await testAzureBlobConnection();
		azureTesting = false;
	}

	// S3 sync state
	let s3Endpoint = $state('');
	let s3Bucket = $state('');
	let s3Region = $state('us-east-1');
	let s3AccessKey = $state('');
	let s3SecretKey = $state('');
	let s3TestResult = $state<{ success: boolean; error?: string } | null>(null);
	let s3Testing = $state(false);

	function loadS3Config() {
		const config = getS3Config();
		if (config) {
			s3Endpoint = config.endpoint;
			s3Bucket = config.bucket;
			s3Region = config.region;
			s3AccessKey = config.accessKeyId;
			s3SecretKey = config.secretAccessKey;
		}
	}

	function saveS3Settings() {
		saveS3Config({
			endpoint: s3Endpoint.trim(),
			bucket: s3Bucket.trim(),
			region: s3Region.trim(),
			accessKeyId: s3AccessKey.trim(),
			secretAccessKey: s3SecretKey.trim()
		});
		showSaved = true;
		setTimeout(() => (showSaved = false), 2000);
	}

	async function handleS3Test() {
		s3Testing = true;
		s3TestResult = null;
		saveS3Settings();
		s3TestResult = await testS3Connection();
		s3Testing = false;
	}
	let showSaved = $state(false);
	let theme = $state<'system' | 'light' | 'dark'>('system');
	let editorFont = $state(DEFAULT_EDITOR_FONT);
	let editorFontSize = $state<'small' | 'medium' | 'large'>('medium');
	type NoteWidth = 'narrow' | 'wide' | 'full';
	// The default follows the colour theme (each has its own accent); the
	// others are the same everywhere. Shades as in app.css (accent-*).
	const ACCENTS = [
		{ id: 'theme', label: msg('Theme color'), light: 'var(--theme-accent)', dark: 'var(--theme-accent)' },
		{ id: 'lavender', label: msg('Lavender'), light: '#2f4efc', dark: '#b4befe' },
		{ id: 'blue', label: msg('Blue'), light: '#0b57ee', dark: '#89b4fa' },
		{ id: 'sapphire', label: msg('Sapphire'), light: '#166f7f', dark: '#74c7ec' },
		{ id: 'teal', label: msg('Teal'), light: '#127076', dark: '#94e2d5' },
		{ id: 'green', label: msg('Green'), light: '#2e731f', dark: '#a6e3a1' },
		{ id: 'peach', label: msg('Peach'), light: '#b14101', dark: '#fab387' },
		{ id: 'mauve', label: msg('Mauve'), light: '#822fee', dark: '#cba6f7' }
	] as const;
	let accent = $state<string>(
		typeof localStorage === 'undefined' ? 'theme' : (localStorage.getItem('kurumi-accent') ?? 'theme')
	);
	function setAccent(id: string) {
		accent = id;
		localStorage.setItem('kurumi-accent', id);
		const classes = document.documentElement.classList;
		switchInstantly(() => {
			for (const a of ACCENTS) classes.remove(`accent-${a.id}`);
			classes.add(`accent-${id}`);
		});
	}
	// Colour theme and CSS snippet ($lib/themes.ts), per device
	let palette = $state<string>(
		typeof localStorage === 'undefined' ? 'catppuccin' : (localStorage.getItem(PALETTE_KEY) ?? 'catppuccin')
	);
	function setPalette(id: string) {
		palette = id;
		localStorage.setItem(PALETTE_KEY, id);
		switchInstantly(() => applyPalette(id));
	}
	let customCss = $state<string>(typeof localStorage === 'undefined' ? '' : (localStorage.getItem(CUSTOM_CSS_KEY) ?? ''));
	let customCssTimer: ReturnType<typeof setTimeout> | undefined;
	function setCustomCss(css: string) {
		customCss = css;
		applyCustomCss(css);
		clearTimeout(customCssTimer);
		customCssTimer = setTimeout(() => {
			if (css.trim()) localStorage.setItem(CUSTOM_CSS_KEY, css);
			else localStorage.removeItem(CUSTOM_CSS_KEY);
		}, 300);
	}
	let cssFileInput: HTMLInputElement | undefined = $state();
	async function loadCssFile(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (file) setCustomCss(`${customCss.trim() ? customCss.trimEnd() + '\n\n' : ''}/* ${file.name} */\n${await file.text()}`);
		(e.currentTarget as HTMLInputElement).value = '';
	}
	let noteWidth = $state<NoteWidth>(
		typeof localStorage === 'undefined' ? 'narrow' : ((localStorage.getItem('kurumi-note-width') as NoteWidth | null) ?? 'narrow')
	);

	// Derived for the local-AI status panels
	let currentWhisperModelId = $derived(whisperModelId($localInferenceSettings.whisperModel));
	let whisperStatus = $derived<ModelStatus>(
		$localModelStatus[`transcribe:${currentWhisperModelId}`] ?? { state: 'idle' }
	);
	let currentTextModelId = $derived(textModelId($localInferenceSettings.textModel));
	let textStatus = $derived(
		$localModelStatus[`text-generation:${currentTextModelId}`] ?? { state: 'idle' as const }
	);
	let currentEmbedModelId = $derived(embedModelId($localInferenceSettings.embedModel));
	let embedStatus = $derived(
		$localModelStatus[`embed:${currentEmbedModelId}`] ?? { state: 'idle' as const }
	);

	// Download every enabled model, so local AI works without a connection.
	function downloadAllModels() {
		const s = $localInferenceSettings;
		preloadPipeline('transcribe', currentWhisperModelId, { dtype: 'fp32' });
		if (s.textModelEnabled) preloadPipeline('text-generation', currentTextModelId);
		if (s.embedModelEnabled) preloadPipeline('embed', currentEmbedModelId);
		preloadPipeline('tts', TTS_MODEL);
	}
	let ttsStatus = $derived($localModelStatus[`tts:${TTS_MODEL}`] ?? { state: 'idle' as const });
	let modelStatuses = $derived([
		whisperStatus,
		...($localInferenceSettings.textModelEnabled ? [textStatus] : []),
		...($localInferenceSettings.embedModelEnabled ? [embedStatus] : []),
		ttsStatus
	]);
	let allModelsReady = $derived(modelStatuses.every((m) => m.state === 'ready'));
	let modelsLoading = $derived(modelStatuses.some((m) => m.state === 'loading'));

	// Offline & storage
	let offline = $state<OfflineInfo | null>(null);
	let storage = $state<StorageInfo | null>(null);
	let persistAsked = $state(false);
	async function refreshOfflineStatus() {
		[offline, storage] = await Promise.all([offlineInfo(), storageInfo()]);
	}
	$effect(() => {
		if (current === 'offline') void refreshOfflineStatus();
	});
	async function keepData() {
		persistAsked = true;
		await requestPersistentStorage();
		await refreshOfflineStatus();
	}
	const formatBytes = (n: number) =>
		n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
	const appVersion = __KURUMI_VERSION__;

	// Desktop app: downloads (in a browser) or update check (in the app)
	const inDesktopApp = isTauri();
	const thisOS = detectDesktopOS();
	const appSemver = __KURUMI_SEMVER__;
	let desktopRelease = $state<DesktopRelease | null>(null);
	let desktopCheck = $state<'idle' | 'checking' | 'done' | 'failed'>('idle');
	async function checkDesktopRelease() {
		desktopCheck = 'checking';
		desktopRelease = await latestDesktopRelease();
		desktopCheck = desktopRelease ? 'done' : 'failed';
	}
	$effect(() => {
		if (current === 'desktop' && desktopCheck === 'idle') void checkDesktopRelease();
	});
	let desktopDownloads = $derived(desktopRelease?.downloads ?? FALLBACK_DOWNLOADS);
	let ownDownload = $derived(desktopDownloads.find((d) => d.os === thisOS) ?? null);
	let desktopUpdate = $derived(!!desktopRelease && isNewerVersion(desktopRelease.version, appSemver));
	// Startup cost on this device (see Phase 2 notes in CLAUDE.md)
	const loadStats = getLoadStats();
	const sizeStats = getVaultSizeStats();

	// Optimize vault (Phase 2): fresh history, plain long-text fields
	let optimized = $state(isVaultOptimized());
	let optimizing = $state(false);
	let optimizeNote = $state<string | null>(null);
	let optimizeError = $state<string | null>(null);
	let canUndoOptimize = $state(false);
	$effect(() => {
		if (current === 'offline') hasPreOptimizeCopy().then((v) => (canUndoOptimize = v));
	});
	async function handleOptimize() {
		optimizing = true;
		optimizeError = optimizeNote = null;
		try {
			const { beforeBytes, afterBytes } = await optimizeVault();
			optimized = true;
			canUndoOptimize = true;
			optimizeNote = $t('Optimized: {before} → {after}. The next start loads the faster format; synced devices switch on their next sync.', {
					before: formatBytes(beforeBytes),
					after: formatBytes(afterBytes)
				});
			if (isSyncConfigured()) void sync();
		} catch (err) {
			optimizeError = err instanceof Error ? err.message : String(err);
		} finally {
			optimizing = false;
		}
	}
	async function handleUndoOptimize() {
		optimizing = true;
		optimizeError = optimizeNote = null;
		try {
			await undoOptimizeVault();
			optimized = isVaultOptimized();
			canUndoOptimize = false;
			optimizeNote = $t('Back to the previous format; edits made since were kept.');
			if (isSyncConfigured()) void sync();
		} catch (err) {
			optimizeError = err instanceof Error ? err.message : String(err);
		} finally {
			optimizing = false;
		}
	}
	// What this browser can do as an installed app (see the row above Version).
	const platform = (() => {
		if (typeof navigator === 'undefined') return 'other';
		const ua = navigator.userAgent;
		if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
		if (/Firefox\//.test(ua)) return 'firefox';
		if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return 'safari';
		return 'chromium';
	})();

	// Import state
	let showImportModal = $state(false);
	let importFileContent = $state<string | null>(null);
	let importAnalysis = $state<ImportAnalysis | null>(null);
	let importError = $state<string | null>(null);
	let isImporting = $state(false);
	let importSuccess = $state<{ vaults: number; folders: number; memoryObjects: number } | null>(
		null
	);
	let fileInputRef: HTMLInputElement | undefined = $state();

	// Clear data state
	let showClearConfirm1 = $state(false);
	let showClearConfirm2 = $state(false);
	let clearConfirmText = $state('');
	let isClearing = $state(false);

	// Git conflict modal
	let showConflictModal = $state(false);
	// Auto-open when conflicts arrive from a sync attempt.
	$effect(() => {
		if ($gitSyncState.status === 'conflict' && $gitSyncState.conflicts.length > 0) {
			showConflictModal = true;
		}
	});

	// Notifications state — refreshed on mount and when the user toggles.
	let notifEnabled = $state(false);
	let notifPermission = $state<NotificationPermission>('default');
	let notifSupported = $state(false);
	let bgNotifEnabled = $state(false);
	let bgNotifSupported = $state(false);
	let bgNotifError = $state<string | null>(null);

	async function handleNotifToggle() {
		if (!notifSupported) return;
		if (!notifEnabled) {
			// Turning on: request permission first
			const perm = await requestNotificationPermission();
			notifPermission = perm;
			if (perm === 'granted') {
				setNotificationsEnabled(true);
				notifEnabled = true;
			}
		} else {
			setNotificationsEnabled(false);
			notifEnabled = false;
		}
	}

	async function handleBackgroundNotifToggle() {
		bgNotifError = null;
		if (!bgNotifEnabled) {
			// Registering periodicsync requires the foreground notification
			// permission and the service worker to be ready. Both should
			// already be true if the user is here, but we bail cleanly on
			// any failure.
			if (Notification.permission !== 'granted') {
				const perm = await requestNotificationPermission();
				if (perm !== 'granted') {
					bgNotifError = $t('Notification permission required');
					return;
				}
				notifPermission = perm;
			}
			const ok = await ensurePeriodicSyncRegistered();
			if (!ok) {
				bgNotifError =
					$t('Background notifications need an installed PWA and browser support (currently Chromium-only).');
				return;
			}
			setBackgroundNotificationsEnabled(true);
			bgNotifEnabled = true;
		} else {
			await unregisterPeriodicSync();
			setBackgroundNotificationsEnabled(false);
			bgNotifEnabled = false;
		}
	}

	// Sync test state
	let isTesting = $state(false);
	let testResult = $state<{ success: boolean; error?: string } | null>(null);

	// Sync method state
	let syncMethod = $state<SyncMethod>(getSyncMethod());
	// "Other ways to sync" starts open when one of them (or a mirror) is in use.
	let showOtherSync = $state(false);
	onMount(() => {
		showOtherSync = (syncMethod !== null && syncMethod !== 'r2') || getMirrorMethods().length > 0;
	});

	// Git sync state
	let gitProvider = $state<GitProviderId>('github');
	let gitRepoUrl = $state('');
	let gitBranch = $state('main');
	let gitToken = $state('');
	let gitAuthorName = $state('Kurumi');
	let gitAuthorEmail = $state('kurumi@localhost');
	let showGitSaved = $state(false);
	let isTestingGit = $state(false);
	let gitTestResult = $state<{ success: boolean; error?: string } | null>(null);

	// AI settings state
	let aiProvider = $state<AIProvider>('openai');
	let openaiKey = $state('');
	let anthropicKey = $state('');
	let aiModel = $state('');
	let showAISaved = $state(false);
	let isTestingAI = $state(false);
	let aiTestResult = $state<{ success: boolean; error?: string } | null>(null);

	// Additional provider API keys (keyed by PROVIDER_CONFIGS[].apiKeyStorageKey)
	import { PROVIDER_CONFIGS } from '$lib/inference';
	let extraProviderKeys = $state<Record<string, string>>({});

	function loadExtraProviderKeys() {
		if (typeof localStorage === 'undefined') return;
		const keys: Record<string, string> = {};
		for (const config of PROVIDER_CONFIGS) {
			keys[config.apiKeyStorageKey] = localStorage.getItem(config.apiKeyStorageKey) || '';
		}
		extraProviderKeys = keys;
	}

	function saveExtraProviderKey(storageKey: string, value: string) {
		if (typeof localStorage === 'undefined') return;
		if (value.trim()) {
			localStorage.setItem(storageKey, value.trim());
		} else {
			localStorage.removeItem(storageKey);
		}
	}

	function saveAllExtraProviderKeys() {
		for (const config of PROVIDER_CONFIGS) {
			saveExtraProviderKey(config.apiKeyStorageKey, extraProviderKeys[config.apiKeyStorageKey] || '');
		}
	}

	// Documentation sections state
	let showSyncDocs = $state(false);
	let showArchDocs = $state(false);

	// Markdown export state
	let isExportingMarkdown = $state(false);
	let markdownExportFormat = $state<MarkdownExportFormat | null>(null);
	let markdownExportScope = $state<'vault' | 'all'>('vault');

	// Obsidian import state
	let isImportingObsidian = $state(false);
	let obsidianImportResult = $state<ObsidianImportResult | null>(null);
	let isImportingRoam = $state(false);
	let roamImportResult = $state<RoamImportResult | null>(null);
	let roamFileInputRef: HTMLInputElement | undefined = $state();
	let isImportingEvernote = $state(false);
	let evernoteImportResult = $state<EvernoteImportResult | null>(null);
	let evernoteFileInputRef: HTMLInputElement | undefined = $state();
	let isImportingNotion = $state(false);
	let notionImportResult = $state<NotionImportResult | null>(null);
	let notionFileInputRef: HTMLInputElement | undefined = $state();

	// In-page section nav (sticky on wide screens); highlights the section in view
	const navSections = [
		{ id: 'appearance', label: msg('Appearance') },
		{ id: 'profile', label: msg('Profile') },
		{ id: 'sync', label: msg('Sync') },
		{ id: 'local-ai', label: msg('Local AI') },
		{ id: 'ai', label: msg('AI assistant') },
		{ id: 'notifications', label: msg('Notifications') },
		{ id: 'shortcuts', label: msg('Keyboard shortcuts'), desktopOnly: true },
		{ id: 'data', label: msg('Data') },
		{ id: 'offline', label: msg('Offline & storage') },
		{ id: 'desktop', label: msg('Desktop app'), desktopOnly: true },
		{ id: 'plugins', label: msg('Plugins') },
		{ id: 'labs', label: msg('Labs') },
		{ id: 'about', label: msg('About') },
		{ id: 'danger', label: msg('Danger zone') }
	];
	// Each section is its own page: /settings/<section>. Without one, wide
	// screens show the first section and narrow screens the section list.
	let section = $derived(navSections.find((n) => n.id === $page.params.section)?.id ?? null);
	let current = $derived(section ?? navSections[0].id);
	let scrollEl: HTMLDivElement | undefined = $state();

	// Start each section at the top.
	$effect(() => {
		void current;
		scrollEl?.scrollTo({ top: 0 });
	});

	onMount(() => {
		const savedTheme = localStorage.getItem('kurumi-theme') as 'system' | 'light' | 'dark' | null;
		if (savedTheme) {
			theme = savedTheme;
		}

		// Load editor font
		// (an unknown value, e.g. a newer Kurumi's face, shows as the default)
		editorFont = savedEditorFont().id;

		// Load editor font size
		const savedFontSize = localStorage.getItem('kurumi-editor-font-size') as 'small' | 'medium' | 'large' | null;
		if (savedFontSize) {
			editorFontSize = savedFontSize;
		}

		initSyncState();
		initGitSyncState();
		loadS3Config();
		loadWebDAVConfig();
		loadAzureBlobConfig();
		void loadLocalFSState();
		loadMirrors();
		loadExtraProviderKeys();

		notifSupported = notificationsSupported();
		if (notifSupported) {
			notifPermission = notificationPermission();
			notifEnabled = notificationsEnabled() && notifPermission === 'granted';
		}

		// Feature-detect periodicsync asynchronously. If it's not there
		// or the SW registration fails we just hide the background toggle.
		void (async () => {
			bgNotifSupported = await periodicSyncSupported();
			bgNotifEnabled = bgNotifSupported && backgroundNotificationsEnabled();
		})();

		// Load sync method
		syncMethod = getSyncMethod();

		loadGitConfig();

		// Load AI settings
		aiProvider = getStoredProvider();
		openaiKey = getStoredApiKey('openai');
		anthropicKey = getStoredApiKey('anthropic');
		aiModel = getStoredModel();
	});

	function setTheme(t: 'system' | 'light' | 'dark') {
		theme = t;
		localStorage.setItem('kurumi-theme', t);
		switchInstantly(() => {
			document.documentElement.classList.remove('light', 'dark');
			if (t !== 'system') document.documentElement.classList.add(t);
		});
	}

	function setEditorFont(f: string) {
		editorFont = applyEditorFont(f).id;
	}

	function setNoteWidth(w: NoteWidth) {
		noteWidth = w;
		localStorage.setItem('kurumi-note-width', w);
		document.documentElement.classList.remove('note-width-narrow', 'note-width-wide', 'note-width-full');
		document.documentElement.classList.add(`note-width-${w}`);
	}

	function setEditorFontSize(s: 'small' | 'medium' | 'large') {
		editorFontSize = s;
		localStorage.setItem('kurumi-editor-font-size', s);
		document.documentElement.classList.remove('font-size-small', 'font-size-medium', 'font-size-large');
		document.documentElement.classList.add(`font-size-${s}`);
	}

	// Reactive copy of isR2SyncConfigured() (localStorage isn't tracked)
	let r2Configured = $state(isR2SyncConfigured());

	// A sync test's failure, said so a person can act on it.
	function inPlainWords<T extends { success: boolean; error?: string } | null>(result: T): T {
		return result && result.error ? { ...result, error: explainSyncError(result.error, navigator.onLine).text } : result;
	}

	function saveSyncSettings() {
		// As pasted: stray spaces go, and an address without /sync gets it.
		syncUrl = syncAddress(syncUrl);
		syncToken = cleanSyncToken(syncToken);
		localStorage.setItem('kurumi-sync-token', syncToken);
		localStorage.setItem('kurumi-sync-url', syncUrl);
		r2Configured = isR2SyncConfigured();
		syncMethod = getSyncMethod();
		showSaved = true;
		setTimeout(() => (showSaved = false), 2000);
	}

	async function handleTestConnection() {
		isTesting = true;
		testResult = null;
		saveSyncSettings();
		testResult = await testConnection();
		isTesting = false;
	}

	async function handleSync() {
		await sync();
	}

	// Sync method handlers
	function handleSyncMethodChange(method: SyncMethod) {
		syncMethod = method;
		setSyncMethod(method);
	}

	// Pairing link opened (?pair=…, from the sync server's setup page or
	// another device): the connect dialog takes it from here (and asks
	// first if this device has notes or a sync of its own).
	let pairError = $state<string | null>(null);
	onMount(() => {
		const code = $page.url.searchParams.get('pair');
		if (code === null) return;
		const pairing = decodePairing(code);
		if (pairing) {
			pendingPairing.set(pairing);
			deviceDialog.set('connect');
		} else {
			pairError = $t("That pairing link isn't valid. Copy it again from the device that already syncs.");
		}
		// The link holds the token: keep it out of the address bar and history.
		goto('/settings/sync', { replaceState: true });
	});

	// A device paired (the dialog above, or Connect to another device):
	// show what it's set up with now.
	let canAddDevice = $state(pairingForThisDevice() !== null);
	$effect(() => {
		if ($pairingApplied === 0) return;
		untrack(() => {
			syncMethod = getSyncMethod();
			syncUrl = storedSyncServer()?.url ?? '';
			syncToken = storedSyncServer()?.token ?? '';
			r2Configured = isR2SyncConfigured();
			loadWebDAVConfig();
			loadAzureBlobConfig();
			loadS3Config();
			loadGitConfig();
			canAddDevice = pairingForThisDevice() !== null;
		});
	});

	// End-to-end encryption of the synced copy (object-storage methods)
	const SEALABLE: SyncMethod[] = ['r2', 's3', 'webdav', 'azure-blob'];
	// Synced setting (all devices follow it), see $lib/sync/crypto
	let encOn = $derived($syncEncrypted);
	let passphrase = $state('');
	let encBusy = $state(false);
	let encNote = $state<string | null>(null);
	let encError = $state<string | null>(null);
	let syncLocked = $derived($syncState.status === 'error' && isLockMessage($syncState.error));

	async function runEncryption(step: () => Promise<void> | void, done: string) {
		encBusy = true;
		encError = encNote = null;
		try {
			await step();
			passphrase = '';
			const result = await sync();
			if (result.success) encNote = done;
			else encError = result.error ?? $t('Sync failed');
		} catch (err) {
			encError = err instanceof Error ? err.message : String(err);
		} finally {
			encBusy = false;
		}
	}

	// Git sync handlers
	function loadGitConfig() {
		const gitConfig = getGitSyncConfig();
		if (gitConfig) {
			gitProvider = gitConfig.provider;
			gitRepoUrl = gitConfig.repoUrl;
			gitBranch = gitConfig.branch;
			gitToken = gitConfig.token;
			gitAuthorName = gitConfig.authorName;
			gitAuthorEmail = gitConfig.authorEmail;
		}
	}

	function saveGitSettings() {
		const config: GitSyncConfig = {
			provider: gitProvider,
			repoUrl: gitRepoUrl,
			branch: gitBranch,
			token: gitToken,
			authorName: gitAuthorName,
			authorEmail: gitAuthorEmail
		};
		saveGitSyncConfig(config);
		showGitSaved = true;
		setTimeout(() => (showGitSaved = false), 2000);
	}

	async function handleTestGitConnection() {
		isTestingGit = true;
		gitTestResult = null;
		saveGitSettings();
		gitTestResult = await testGitConnection(gitProvider, gitRepoUrl, gitToken);
		isTestingGit = false;
	}

	let currentGitProvider = $derived(GIT_PROVIDERS[gitProvider]);

	function handleProviderChange(provider: AIProvider) {
		aiProvider = provider;
		// Update model to default for the new provider
		aiModel = DEFAULT_MODELS[provider];
	}

	function handleSaveAISettings() {
		saveAISettings(aiProvider, openaiKey, anthropicKey, aiModel);
		showAISaved = true;
		setTimeout(() => (showAISaved = false), 2000);
	}

	async function handleTestAI() {
		isTestingAI = true;
		aiTestResult = null;
		handleSaveAISettings();
		aiTestResult = await testAIConnection();
		isTestingAI = false;
	}

	// Derived: current API key based on provider
	let currentApiKey = $derived(aiProvider === 'openai' ? openaiKey : anthropicKey);
	let availableModels = $derived(AVAILABLE_MODELS[aiProvider]);

	function formatTimestamp(timestamp: number): string {
		const date = new Date(timestamp);
		const now = new Date();
		const diffMs = now.getTime() - date.getTime();
		const diffMins = Math.floor(diffMs / 60000);
		const diffHours = Math.floor(diffMs / 3600000);
		const diffDays = Math.floor(diffMs / 86400000);

		if (diffMins < 1) return $t('Just now');
		if (diffMins < 60) return $t.n(diffMins, '{n} minute ago', '{n} minutes ago');
		if (diffHours < 24) return $t.n(diffHours, '{n} hour ago', '{n} hours ago');
		if (diffDays < 7) return $t.n(diffDays, '{n} day ago', '{n} days ago');

		return formatDay(date);
	}

	function handleExport() {
		const json = exportFullJSON();
		const blob = new Blob([json], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `kurumi-export-${new Date().toISOString().split('T')[0]}.json`;
		a.click();
		URL.revokeObjectURL(url);
		noteBackupMade();
	}

	async function handleMarkdownExport(format: MarkdownExportFormat) {
		isExportingMarkdown = true;
		markdownExportFormat = format;
		try {
			if (markdownExportScope === 'all') {
				const contents = $vaults.map((v) => getVaultContents(v.id));
				await exportAllVaultsAsMarkdown(
					$vaults,
					contents.flatMap((c) => c.memories),
					contents.flatMap((c) => c.folders),
					{ format }
				);
				noteBackupMade();
				return;
			}

			const vault = $vaults.find((v) => v.id === $currentVaultId);
			if (!vault) return;

			const vaultMemories = $memoryObjects.filter((m) => m.vaultId === vault.id);
			const vaultFolders = $folders.filter((f) => f.vaultId === vault.id);

			await exportVaultAsMarkdown(vaultMemories, vaultFolders, vault, { format });
			noteBackupMade();
		} finally {
			isExportingMarkdown = false;
			markdownExportFormat = null;
		}
	}

	function handleFileSelect(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;

		const reader = new FileReader();
		reader.onload = (e) => {
			const content = e.target?.result as string;
			importFileContent = content;
			importError = null;
			importSuccess = null;

			const analysis = analyzeImport(content);
			if ('error' in analysis) {
				importError = analysis.error;
				importAnalysis = null;
			} else {
				importAnalysis = analysis;
				showImportModal = true;
			}
		};
		reader.readAsText(file);

		// Reset input so same file can be selected again
		input.value = '';
	}

	async function handleImport(resolution: ConflictResolution) {
		if (!importFileContent) return;

		isImporting = true;
		importError = null;

		const result = await importJSON(importFileContent, { conflictResolution: resolution });

		isImporting = false;

		if (result.success && result.imported) {
			importSuccess = result.imported;
			showImportModal = false;
			importFileContent = null;
			importAnalysis = null;
		} else {
			importError = result.error || $t('Import failed');
		}
	}

	function closeImportModal() {
		showImportModal = false;
		importFileContent = null;
		importAnalysis = null;
		importError = null;
	}

	function triggerFileInput() {
		fileInputRef?.click();
	}

	// Imports make many notes (and folders, records) at once: into a Kurumi
	// vault, never into a linked folder.
	function importsBlocked(): boolean {
		if ($currentVault?.kind !== 'linked') return false;
		showNotice($t('Imports go into Kurumi vaults. Switch from “{name}” to a Kurumi vault first.', { name: $currentVault.name }));
		return true;
	}

	async function handleObsidianImport() {
		if (importsBlocked()) return;
		isImportingObsidian = true;
		obsidianImportResult = null;
		try {
			obsidianImportResult = await importObsidianVault();
		} finally {
			isImportingObsidian = false;
		}
	}

	function triggerRoamImport() {
		roamFileInputRef?.click();
	}

	async function handleRoamFileSelect(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || importsBlocked()) return;
		isImportingRoam = true;
		roamImportResult = null;
		try {
			roamImportResult = await importRoamJSON(file);
		} finally {
			isImportingRoam = false;
			if (roamFileInputRef) roamFileInputRef.value = '';
		}
	}

	function triggerEvernoteImport() {
		evernoteFileInputRef?.click();
	}

	async function handleEvernoteFileSelect(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || importsBlocked()) return;
		isImportingEvernote = true;
		evernoteImportResult = null;
		try {
			evernoteImportResult = await importEvernoteEnex(file);
		} finally {
			isImportingEvernote = false;
			if (evernoteFileInputRef) evernoteFileInputRef.value = '';
		}
	}

	async function handleNotionFileSelect(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file || importsBlocked()) return;
		isImportingNotion = true;
		notionImportResult = null;
		try {
			notionImportResult = await importNotionExport(file);
		} finally {
			isImportingNotion = false;
			if (notionFileInputRef) notionFileInputRef.value = '';
		}
	}

	let bookmarkletUrl = $state('');
	$effect(() => {
		if (typeof window !== 'undefined') {
			bookmarkletUrl = generateBookmarklet(window.location.origin);
		}
	});

	function startClearData() {
		showClearConfirm1 = true;
		showClearConfirm2 = false;
		clearConfirmText = '';
	}

	function proceedToClearStep2() {
		showClearConfirm1 = false;
		showClearConfirm2 = true;
		clearConfirmText = '';
	}

	function cancelClear() {
		showClearConfirm1 = false;
		showClearConfirm2 = false;
		clearConfirmText = '';
	}

	async function confirmClearData() {
		if (clearConfirmText !== 'DELETE ALL') return;

		isClearing = true;
		try {
			// Delete the IndexedDB database (idb-keyval uses 'keyval-store' by default)
			await new Promise<void>((resolve, reject) => {
				const request = indexedDB.deleteDatabase('keyval-store');
				request.onsuccess = () => resolve();
				request.onerror = () => reject(request.error);
				request.onblocked = () => resolve(); // Proceed even if blocked
			});

			// Also clear localStorage preferences
			localStorage.removeItem('kurumi-theme');
			localStorage.removeItem('kurumi-sync-token');
			localStorage.removeItem('kurumi-sync-url');
			localStorage.removeItem('kurumi-sidebar-width');
			localStorage.removeItem('kurumi-note-width');
			localStorage.removeItem('kurumi-accent');
			localStorage.removeItem(PALETTE_KEY);
			localStorage.removeItem(CUSTOM_CSS_KEY);

			// Reload the page to reinitialize
			location.reload();
		} catch (e) {
			console.error('Failed to clear data:', e);
			isClearing = false;
		}
	}
</script>

{#snippet spinner()}
	<span class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true"></span>
{/snippet}

{#snippet testResultLine(result: { success: boolean; error?: string } | null, okLabel: string)}
	{#if result}
		{#if result.success}
			<span class="k-badge k-badge-success" role="status"><Check class="h-3 w-3" />{okLabel}</span>
		{:else}
			<p class="flex items-start gap-1.5 text-xs text-[var(--color-danger)]" role="alert">
				<AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" />
				<span>{result.error ? $t(result.error) : $t('Connection failed')}</span>
			</p>
		{/if}
	{/if}
{/snippet}

{#snippet modelStatusLine(status: ModelStatus, onDownload: () => void, onRetry: () => void = onDownload)}
	<div class="mt-2 flex flex-wrap items-center gap-2" data-model-status={status.state}>
		{#if status.state === 'ready'}
			<span class="k-badge k-badge-success">{$t('Ready')}</span>
		{:else if status.state === 'loading'}
			<span class="k-badge k-badge-accent">
				{@render spinner()}
				{#if status.phase === 'preparing'}
					{$t('Setting the model up…')}
				{:else}
					{$t('Downloading {n}%', { n: Math.round(status.progress) })}
				{/if}
			</span>
			<!-- One figure over all the model's files, with how much that is. -->
			{#if status.phase === 'preparing'}
				<span class="text-xs text-[var(--color-text-faint)]">{$t('Downloaded. This step can take a minute or two the first time.')}</span>
			{:else if status.totalBytes}
				<span class="text-xs tabular-nums text-[var(--color-text-faint)]">{$t('{done} of {total} MB', { done: megabytes(status.loadedBytes ?? 0), total: megabytes(status.totalBytes) })}</span>
			{/if}
			{#if status.stalled}
				<span class="text-xs text-[var(--color-danger)]" role="status" data-model-stalled>{$t('Nothing has arrived for a while.')}</span>
				<button type="button" onclick={onRetry} class="k-btn k-btn-sm" data-model-retry>{$t('Start again')}</button>
			{/if}
		{:else if status.state === 'error'}
			<span class="k-badge k-badge-danger">{$t('Error')}</span>
			<span class="min-w-0 text-xs text-[var(--color-danger)]">{status.error}</span>
		{:else}
			<span class="k-badge">{$t('Not downloaded')}</span>
		{/if}
		{#if status.state !== 'loading' && status.state !== 'ready'}
			<button type="button" onclick={onDownload} class="k-btn k-btn-sm">
				<Download class="h-3.5 w-3.5" />
				{status.state === 'error' ? $t('Try again') : $t('Download now')}
			</button>
		{/if}
	</div>
{/snippet}

{#snippet importResultLine(result: { success: boolean; error?: string } | null, okText: string, detail?: string)}
	{#if result}
		{#if result.success}
			<p class="mt-2 flex items-start gap-1.5 text-xs text-[var(--color-text-muted)]" role="status">
				<span class="k-badge k-badge-success shrink-0"><Check class="h-3 w-3" />{$t('Done')}</span>
				<span class="pt-0.5">{okText}{#if detail} · {detail}{/if}</span>
			</p>
		{:else if result.error}
			<p class="mt-2 flex items-start gap-1.5 text-xs text-[var(--color-danger)]" role="alert">
				<AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" />
				{result.error}
			</p>
		{/if}
	{/if}
{/snippet}

<svelte:head>
	<title>{section ? $t('{section} · Settings', { section: $t(navSections.find((n) => n.id === section)?.label ?? '') }) : $t('Settings')} - Kurumi</title>
</svelte:head>

<div class="h-full overflow-y-auto overscroll-contain" bind:this={scrollEl}>
	<div class="k-page settings-page">
		<div class="settings-layout" class:show-index={!section}>
			{#if section}
				<!-- The page's heading for screen readers; the section's own title is its h2. -->
				<h1 class="sr-only">{$t('Settings')}</h1>
			{/if}
			<!-- Section nav: a sidebar on wide screens, the index page on narrow ones -->
			<nav class="settings-nav" aria-label={$t('Settings sections')}>
				<h1 class="settings-index-title">{$t('Settings')}</h1>
				{#each navSections as s (s.id)}
					<a
						href="/settings/{s.id}"
						class="settings-nav-link"
						class:danger={s.id === 'danger'}
						class:desktop-only={'desktopOnly' in s}
						aria-current={current === s.id ? 'page' : undefined}
					>
						{$t(s.label)}
						<ChevronRight class="settings-nav-chevron h-4 w-4" />
					</a>
				{/each}
			</nav>

			<div class="settings-content min-w-0 flex-1">
				<a href="/settings" class="settings-back"><ChevronLeft class="h-4 w-4" />{$t('Settings')}</a>

				<!-- Appearance -->
				{#if current === 'appearance'}
				<section id="appearance" class="set-section" aria-labelledby="appearance-title">
					<h2 id="appearance-title" class="set-section-title">{$t('Appearance')}</h2>
					<p class="set-section-desc">{$t('Theme and editor typography. Changes apply instantly.')}</p>
					<div class="set-rows">
						<LanguageSetting />
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="theme-label">{$t('Theme')}</div>
								<p class="set-row-help">{$t('Follow the system or pick a fixed color scheme.')}</p>
							</div>
							<div class="k-segmented" role="group" aria-labelledby="theme-label">
								<button aria-pressed={theme === 'system'} onclick={() => setTheme('system')} class="inline-flex items-center gap-1.5">
									<Monitor class="h-3.5 w-3.5" />
									{$t('System')}
								</button>
								<button aria-pressed={theme === 'light'} onclick={() => setTheme('light')} class="inline-flex items-center gap-1.5">
									<Sun class="h-3.5 w-3.5" />
									{$t('Light')}
								</button>
								<button aria-pressed={theme === 'dark'} onclick={() => setTheme('dark')} class="inline-flex items-center gap-1.5">
									<Moon class="h-3.5 w-3.5" />
									{$t('Dark')}
								</button>
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="palette-label">{$t('Color theme')}</div>
								<p class="set-row-help">{$t('Background and text colors, each with a light and a dark version. On this device.')}</p>
							</div>
							<div class="palette-options" role="radiogroup" aria-labelledby="palette-label">
								{#each PALETTES as option (option.id)}
									<button
										type="button"
										role="radio"
										aria-checked={palette === option.id}
										class="palette-option"
										style="--p-light-bg: {option.light[0]}; --p-light-text: {option.light[1]}; --p-light-ref: {option.light[2]}; --p-dark-bg: {option.dark[0]}; --p-dark-text: {option.dark[1]}; --p-dark-ref: {option.dark[2]}"
										onclick={() => setPalette(option.id)}
									>
										<span class="palette-preview" aria-hidden="true"><span class="half light">{$t('Aa')}</span><span class="half dark">{$t('Aa')}</span></span>
										<span class="palette-name">{$t(option.label)}</span>
									</button>
								{/each}
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="accent-label">{$t('Accent color')}</div>
								<p class="set-row-help">{$t('Buttons, links and the touches of color in notes. The first follows the color theme. On this device.')}</p>
							</div>
							<div class="accent-swatches" role="radiogroup" aria-labelledby="accent-label">
								{#each ACCENTS as option (option.id)}
									<button
										type="button"
										role="radio"
										aria-checked={accent === option.id}
										aria-label={$t(option.label)}
										title={$t(option.label)}
										class="accent-swatch"
										style="--swatch-light: {option.light}; --swatch-dark: {option.dark}"
										onclick={() => setAccent(option.id)}
									></button>
								{/each}
							</div>
						</div>

						<div class="set-block">
							<div>
								<div class="set-row-label" id="font-label">{$t('Editor font')}</div>
								<p class="set-row-help">
									{$t('The typeface notes are set in: the editor, Read mode, split view. The interface keeps its own. A face is downloaded when you choose it, and kept for offline use.')}
								</p>
							</div>
							<!-- Each name is set in its own face: the optional faces are fetched here, when this list is shown, not before. -->
							<div class="font-options" role="radiogroup" aria-labelledby="font-label">
								{#each EDITOR_FONTS as font (font.id)}
									<button
										type="button"
										role="radio"
										class="font-option"
										aria-checked={editorFont === font.id}
										data-font={font.id}
										onclick={() => setEditorFont(font.id)}
									>
										<span class="font-option-name" style="font-family: '{font.family}', sans-serif">{font.name}</span>
										<span class="font-option-blurb">{$t(font.blurb)}</span>
									</button>
								{/each}
							</div>
							<p class="set-row-help">
								{$t('All four are open fonts under the SIL Open Font License:')}
								<a href="/fonts/licenses/iA-Writer-Quattro-LICENSE.md" target="_blank" rel="noopener">iA Writer Quattro</a>,
								<a href="/fonts/licenses/Geist-OFL.txt" target="_blank" rel="noopener">Geist</a>,
								<a href="/fonts/licenses/Newsreader-OFL.txt" target="_blank" rel="noopener">Newsreader</a>,
								<a href="/fonts/licenses/AtkinsonHyperlegibleNext-OFL.txt" target="_blank" rel="noopener">Atkinson Hyperlegible Next</a>.
								{$t("Text in a script a face doesn't have is set in your device's own font.")}
							</p>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="size-label">{$t('Editor font size')}</div>
								<p class="set-row-help">{$t('Text size in the editor.')}</p>
							</div>
							<div class="k-segmented" role="group" aria-labelledby="size-label">
								<button aria-pressed={editorFontSize === 'small'} onclick={() => setEditorFontSize('small')}>{$t('Small')}</button>
								<button aria-pressed={editorFontSize === 'medium'} onclick={() => setEditorFontSize('medium')}>{$t('Medium')}</button>
								<button aria-pressed={editorFontSize === 'large'} onclick={() => setEditorFontSize('large')}>{$t('Large')}</button>
							</div>
						</div>

						<div class="set-row desktop-only">
							<div class="set-row-text">
								<div class="set-row-label" id="width-label">{$t('Content width')}</div>
								<p class="set-row-help">{$t('How wide notes and pages are: the editor, Read mode, lists and the home page. On this device.')}</p>
							</div>
							<div class="k-segmented" role="group" aria-labelledby="width-label">
								<button aria-pressed={noteWidth === 'narrow'} onclick={() => setNoteWidth('narrow')}>{$t('Narrow')}</button>
								<button aria-pressed={noteWidth === 'wide'} onclick={() => setNoteWidth('wide')}>{$t('Wide')}</button>
								<button aria-pressed={noteWidth === 'full'} onclick={() => setNoteWidth('full')}>{$t('Full')}</button>
							</div>
						</div>

						<details class="set-disclosure">
							<summary>
								<span class="flex-1">{$t('Advanced')}</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
								<div class="set-block">
									<div>
										<div class="set-row-label" id="css-label">{$t('Your own CSS')}</div>
										<p class="set-row-help">
											{@html $t.html("Your own CSS, applied as you type, on this device. Override the theme's variables (<code>:root {'{'} --color-bg: #fafafa; {'}'}</code>, <code>--font-editor</code>, <code>--note-width</code>) or style anything. Clear it if something looks wrong.")}
										</p>
									</div>
									<textarea
										class="k-input css-snippet"
										rows="7"
										spellcheck="false"
										placeholder={':root {\n  --color-bg: #fcfcf9;\n}\n.milkdown h1 { letter-spacing: -0.02em; }'}
										aria-labelledby="css-label"
										value={customCss}
										oninput={(e) => setCustomCss(e.currentTarget.value)}
									></textarea>
									<div class="flex flex-wrap gap-1.5">
										<input bind:this={cssFileInput} type="file" accept=".css,text/css" class="hidden" onchange={loadCssFile} aria-label={$t('CSS file')} />
										<button type="button" class="k-btn" onclick={() => cssFileInput?.click()}><Upload class="h-3.5 w-3.5" />{$t('Add a .css file')}</button>
										{#if customCss.trim()}
											<button type="button" class="k-btn" onclick={() => setCustomCss('')}><X class="h-3.5 w-3.5" />{$t('Clear')}</button>
										{/if}
									</div>
								</div>
						</details>
					</div>
				</section>
				{/if}

				<!-- Profile -->
				{#if current === 'profile'}
				<section id="profile" class="set-section" aria-labelledby="profile-title">
					<h2 id="profile-title" class="set-section-title">{$t('Profile')}</h2>
					<p class="set-section-desc">{$t('How Kurumi recognizes you. Saved on this device.')}</p>
					<div class="set-rows">
						<div class="set-row">
							<div class="set-row-text">
								<label class="set-row-label" for="my-names">{$t('Your name')}</label>
								<p class="set-row-help">
									{$t('To-dos assigned to anyone else show under To-dos → Waiting for. Add each name meetings might use for you, separated by commas. "Me" and "I" always count.')}
								</p>
							</div>
							<input
								id="my-names"
								class="k-input sm:!w-64"
								placeholder={$t('e.g. Alex, Alex Kim')}
								value={$myNames.join(', ')}
								onchange={(e) =>
									myNames.set(
										(e.currentTarget as HTMLInputElement).value
											.split(',')
											.map((n) => n.trim())
											.filter(Boolean)
									)}
							/>
						</div>
						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Checkboxes in notes are to-dos')}</div>
								<p class="set-row-help">
									{@html $t.html("Every <code>- [ ]</code> line in a note shows on To-dos and stays in step with it: tick either one. A <code>//date</code> on the line is its due date, an <code>@Name</code> at the end who it's for.")}
								</p>
							</div>
							<input
								type="checkbox"
								class="k-switch"
								checked={noteTasksOn}
								onchange={(e) => {
									noteTasksOn = (e.target as HTMLInputElement).checked;
									setNoteTasksEnabled(noteTasksOn);
								}}
							/>
						</label>
					</div>
				</section>
				{/if}

				<!-- Sync -->
				{#if current === 'sync'}
				<section id="sync" class="set-section" aria-labelledby="sync-title">
					<h2 id="sync-title" class="set-section-title">
						{$t('Sync')}
						{#if isSyncConfigured()}
							<span class="k-badge k-badge-success">{$t('Configured')}</span>
						{/if}
					</h2>
					<p class="set-section-desc">
						{$t('Use Kurumi on your phone and your other computers. Your notes go to storage you own, and every device you connect keeps the same notes.')}
					</p>
					{#if $currentVault?.kind === 'linked'}
						<p class="set-section-desc">
							{$t("Linked folders aren't synced by Kurumi: “{name}” is read from its folder on this computer. Sync continues for your Kurumi vaults.", { name: $currentVault.name })}
						</p>
					{/if}
					<div class="set-rows">
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Devices')}</div>
								<p class="set-row-help">
									{#if canAddDevice}
										{$t('Use Kurumi on your phone or another computer: it scans a code from this device and is set up in one step.')}
									{:else}
										{@html $t.html('Already use Kurumi somewhere else? Scan the code that device shows under <em>Add a device</em>, and this one is set up in one step.')}
									{/if}
								</p>
								{#if pairError}
									<p class="mt-2 text-xs text-[var(--color-danger)]" role="alert">{pairError}</p>
								{/if}
							</div>
							<div class="set-actions">
								{#if canAddDevice}
									<button class="k-btn k-btn-primary" onclick={() => deviceDialog.set('add')}>
										<Smartphone class="h-4 w-4" />
										{$t('Add a device')}
									</button>
								{/if}
								<button class="k-btn {canAddDevice ? '' : 'k-btn-primary'}" onclick={() => deviceDialog.set('connect')}>
									{$t('Connect to another device')}
								</button>
							</div>
						</div>

						<DeviceList />

						{#if syncMethod === null || syncMethod === 'r2'}
								<div class="set-block">
									<div>
										<div class="set-row-label">{$t('Use Kurumi on another device')}</div>
										<p class="set-row-help">
											{$t('The recommended way: your own sync server, on a free Cloudflare account. No command line, and only you can reach it.')}
										</p>
										{#if !r2Configured}
											<ol class="sync-steps">
												<li>{$t('Set up the server with the button below. Sign in to Cloudflare, or make a free account, and keep the names it suggests.')}</li>
												<li>{@html $t.html("At the end, open the server's address and click <em>Connect Kurumi</em>. This device is then connected.")}</li>
												<li>{@html $t.html('On your other devices, open Kurumi, choose <em>Connect to another device</em> and scan the code this device shows under <em>Add a device</em>.')}</li>
											</ol>
										{/if}
									</div>
									{#if !r2Configured}
										<div class="set-actions">
											<a
												class="k-btn k-btn-primary"
												href="https://deploy.workers.cloudflare.com/?url=https://github.com/raskell-io/kurumi/tree/main/worker"
												target="_blank"
												rel="noopener noreferrer"
											>
												<Cloud class="h-4 w-4" />
												{$t('Set up on Cloudflare')}
											</a>
											<a
												class="k-btn k-btn-ghost"
												href="https://kurumi.raskell.io/manual/self-hosting"
												target="_blank"
												rel="noopener noreferrer"
											>
												<HardDrive class="h-4 w-4" />
												{$t('Or run it on your own machine')}
											</a>
										</div>
									{/if}
									<details class="set-disclosure set-disclosure-inline">
										<summary>
											<span class="flex-1">{$t('Enter a server address and token by hand')}</span>
											<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
										</summary>
										<div class="grid gap-3 pb-3">
											<div>
												<label for="syncUrl" class="k-label">{$t('Worker URL')}</label>
												<input id="syncUrl" type="text" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" bind:value={syncUrl} placeholder="https://kurumi-sync.your-domain.workers.dev/sync" class="k-input" />
											</div>
											<div>
												<label for="syncToken" class="k-label">{$t('Sync token')}</label>
												<input id="syncToken" type="password" bind:value={syncToken} placeholder={$t('Your sync authentication token')} class="k-input" />
											</div>
											<div class="set-actions">
												<button onclick={saveSyncSettings} class="k-btn k-btn-primary">
													{#if showSaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
												</button>
												<button onclick={handleTestConnection} disabled={isTesting || !syncUrl || !syncToken} class="k-btn">
													{#if isTesting}{@render spinner()}{:else}<Wifi class="h-4 w-4" />{/if}
													{$t('Test connection')}
												</button>
												{@render testResultLine(inPlainWords(testResult), $t('Connected'))}
											</div>
										</div>
									</details>
								</div>

								{#if r2Configured}
									<div class="set-row">
										<div class="set-row-text">
											<div class="set-row-label flex flex-wrap items-center gap-2">
												{$t('Status')}
												{#if $syncState.status === 'syncing'}
													<span class="k-badge k-badge-accent">{@render spinner()}{$t('Syncing…')}</span>
												{:else if $syncState.status === 'success'}
													<span class="k-badge k-badge-success">{$t('Synced')}</span>
												{:else if $syncState.status === 'error'}
													<span class="k-badge k-badge-danger">{$t('Error')}</span>
												{:else}
													<span class="k-badge">{$t('Ready')}</span>
												{/if}
											</div>
											{#if $syncState.status === 'error'}
												<p class="set-row-help !text-[var(--color-danger)]">{$syncState.error ? $t($syncState.error) : $t('Sync failed')}</p>
											{:else if $syncState.lastSyncedAt}
												<p class="set-row-help">{$t('Last synced {when}', { when: formatTimestamp($syncState.lastSyncedAt).toLowerCase() })}</p>
											{/if}
										</div>
										<button onclick={handleSync} disabled={$syncState.status === 'syncing'} class="k-btn">
											<RefreshCw class="h-4 w-4 {$syncState.status === 'syncing' ? 'animate-spin' : ''}" />
											{$t('Sync now')}
										</button>
									</div>
								{/if}

						{/if}

						{#if syncMethod || r2Configured}
							<SyncCheck />
						{/if}

						<!-- Everything else (and mirrors) folded away: open by itself when one of them is in use. -->
						<details class="set-disclosure" bind:open={showOtherSync}>
							<summary>
								<span class="flex-1">
									{$t('Other ways to sync')}
									<span class="block text-xs font-normal text-[var(--color-text-muted)]">{$t('Git, S3, WebDAV, Azure, a folder on this computer, and extra copies')}</span>
								</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
							<div class="set-rows pb-2">
								<div class="set-row">
									<div class="set-row-text">
										<div class="set-row-label" id="sync-method-label">{$t('Sync with')}</div>
										<p class="set-row-help">{$t("Where your notes are kept between devices. Each sync sends this device's changes there and brings the others' back.")}</p>
									</div>
									<div class="k-segmented flex-wrap" role="group" aria-labelledby="sync-method-label">
										{#each Object.entries(SYNC_METHOD_LABELS) as [id, label] (id)}
											<button aria-pressed={(syncMethod ?? 'r2') === id} onclick={() => handleSyncMethodChange(id as SyncMethod)}>
												{$t(label)}
											</button>
										{/each}
									</div>
								</div>

								<div class="set-row">
									<div class="set-row-text">
										<div class="set-row-label" id="mirror-label">{$t('Also copy to')}</div>
										<p class="set-row-help">
											{$t('After each sync, the same notes are copied here as well, as a backup. Kurumi only writes these copies; it never reads them back.')}
										</p>
									</div>
									<div class="k-segmented flex-wrap" role="group" aria-labelledby="mirror-label">
										{#each ['r2', 's3', 'webdav', 'local-fs', 'azure-blob'] as method (method)}
											{#if method !== (syncMethod ?? 'r2')}
												<button onclick={() => toggleMirror(method as SyncMethod)} aria-pressed={mirrorMethods.includes(method as SyncMethod)}>
													{$t(SYNC_METHOD_LABELS[method as Exclude<SyncMethod, null>])}
												</button>
											{/if}
										{/each}
									</div>
								</div>
							</div>
						</details>

						{#if syncMethod === 'webdav'}
							<!-- WebDAV Configuration -->
							<div class="set-block">
								<div>
									<div class="set-row-label">{$t('WebDAV server')}</div>
									<p class="set-row-help">
										{$t('Works with Nextcloud, ownCloud, Synology, and any WebDAV server. CORS must be configured on the server.')}
									</p>
								</div>
								<div>
									<label for="webdavUrl" class="k-label">{$t('URL')}</label>
									<input id="webdavUrl" type="text" bind:value={webdavUrl} placeholder="https://cloud.example.com/remote.php/dav/files/user" class="k-input" />
								</div>
								<div class="grid gap-3 sm:grid-cols-2">
									<div>
										<label for="webdavUser" class="k-label">{$t('Username')}</label>
										<input id="webdavUser" type="text" bind:value={webdavUsername} placeholder="user" class="k-input" autocomplete="username" />
									</div>
									<div>
										<label for="webdavPass" class="k-label">{$t('Password')}</label>
										<input id="webdavPass" type="password" bind:value={webdavPassword} placeholder="••••••" class="k-input" autocomplete="current-password" />
									</div>
								</div>
								<div class="set-actions">
									<button onclick={saveWebDAVSettings} class="k-btn k-btn-primary">
										{#if showSaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
									</button>
									<button onclick={handleWebDAVTest} disabled={webdavTesting} class="k-btn">
										{#if webdavTesting}{@render spinner()}{:else}<Wifi class="h-4 w-4" />{/if}
										{$t('Test connection')}
									</button>
									{@render testResultLine(inPlainWords(webdavTestResult), $t('Connected'))}
								</div>
							</div>
						{:else if syncMethod === 'local-fs'}
							<!-- Local Filesystem Configuration -->
							<div class="set-block">
								<div>
									<div class="set-row-label">{$t('Local folder')}</div>
									<p class="set-row-help">
										{$t('Sync to a folder on this computer. Put it inside Dropbox, iCloud, OneDrive, or Syncthing: Kurumi writes the files, your cloud client handles the rest. Chrome and Edge only.')}
									</p>
								</div>
								{#if !localFSAvailable}
									<p class="flex items-start gap-1.5 text-sm text-[var(--color-danger)]">
										<AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />
										{$t("The File System Access API isn't available in this browser. Use Chrome or Edge.")}
									</p>
								{:else if localFSConfigured}
									{#if localFSFolder}
										<div class="text-sm" data-testid="local-folder">
											<div>
												{$t('Selected folder:')}
												<strong data-testid="local-folder-name">{localFSFolder.name}</strong>
											</div>
											{#if localFSFolder.granted}
												<div class="text-xs text-[var(--color-text-faint)]">
													{localFSFolder.lastWrittenAt
														? $t('Kurumi last wrote here {when}', { when: formatTimestamp(localFSFolder.lastWrittenAt).toLowerCase() })
														: $t('Kurumi has not written here yet')}
												</div>
												<div class="text-xs text-[var(--color-text-faint)]" data-testid="local-folder-entries">
													{localFSFolder.entries.length
														? localFSFolder.entries.length > 8
															? $t('Contains {items} and {n} more', { items: localFSFolder.entries.slice(0, 8).join(', '), n: localFSFolder.entries.length - 8 })
															: $t('Contains {items}', { items: localFSFolder.entries.slice(0, 8).join(', ') })
														: $t('Empty')}
												</div>
											{/if}
											<div class="text-xs text-[var(--color-text-faint)]">
												{$t("Browsers show Kurumi a folder's name but never where it is, so its full path can't be displayed. The details above tell it apart from another folder with the same name.")}
											</div>
										</div>
									{/if}
									<div class="set-actions">
										<span class="k-badge {localFSFolder?.granted ? 'k-badge-success' : ''}">
											{localFSFolder?.granted === false ? $t('Needs permission') : $t('Connected')}
										</span>
										<button onclick={handleLocalFSTest} disabled={localFSTesting} class="k-btn k-btn-sm">
											{#if localFSTesting}{@render spinner()}{/if}
											{$t('Test')}
										</button>
										<button onclick={handleClearFolder} class="k-btn k-btn-sm k-btn-ghost">{$t('Change folder')}</button>
									</div>
									{#if localFSFolder && !localFSFolder.granted}
										<p class="k-help">
											{@html $t.html('The browser needs your permission for this folder again. Press <em>Sync now</em> and allow it.')}
										</p>
									{/if}
									{#if localFSTestResult}
										<div>
											{@render testResultLine(
												localFSTestResult,
												localFSTestResult.folder ? $t('Writable · {folder}', { folder: localFSTestResult.folder }) : $t('Writable')
											)}
										</div>
									{/if}
									<label class="flex items-start justify-between gap-4">
										<span>
											<span class="set-row-label">{$t('Write all vaults')}</span>
											<span class="set-row-help block">
												{@html $t.html('Every vault in its own subfolder instead of only the current one at the top level. Use this when the folder is a git repo synced by the <code>kurumi-agent</code>.')}
											</span>
										</span>
										<input
											type="checkbox"
											class="k-switch"
											checked={localFSAllVaults}
											onchange={(e) => {
												localFSAllVaults = (e.target as HTMLInputElement).checked;
												setLocalFSAllVaults(localFSAllVaults);
											}}
										/>
									</label>
									<div class="set-actions">
										<button onclick={handleSync} disabled={$syncState.status === 'syncing'} class="k-btn k-btn-primary">
											<RefreshCw class="h-4 w-4 {$syncState.status === 'syncing' ? 'animate-spin' : ''}" />
											{$t('Sync now')}
										</button>
										{#if $syncState.status === 'error'}
											<span class="text-xs text-[var(--color-danger)]">{$syncState.error ? $t($syncState.error) : $t('Sync failed')}</span>
										{:else if $syncState.lastSyncedAt}
											<span class="text-xs text-[var(--color-text-faint)]">{$t('Last synced {when}', { when: formatTimestamp($syncState.lastSyncedAt).toLowerCase() })}</span>
										{/if}
									</div>
									<p class="k-help">
										{@html $t.html("Notes are written as readable <code>.md</code> files (mirroring your folders), plus a <code>kurumi-sync.bin</code> used to merge across devices. On the next sync, edits to a note's text are read back, and markdown files and folders you add become notes and folders (Kurumi then renames them to its own file names). Renaming or deleting notes still happens in Kurumi. To back the folder with a GitHub repo without giving the browser any credentials, run the local agent (<code>agent/README.md</code>) on it.")}
									</p>
								{:else}
									<div>
										<button onclick={handlePickFolder} class="k-btn k-btn-primary">
											<HardDrive class="h-4 w-4" />
											{$t('Pick folder')}
										</button>
									</div>
								{/if}
							</div>
						{:else if syncMethod === 'azure-blob'}
							<!-- Azure Blob Configuration -->
							<div class="set-block">
								<div>
									<div class="set-row-label">{$t('Azure Blob Storage')}</div>
									<p class="set-row-help">
										{$t('Uses a SAS token. Generate one in the Azure Portal with Read, Write and Create permissions.')}
									</p>
								</div>
								<div>
									<label for="azureUrl" class="k-label">{$t('Account URL')}</label>
									<input id="azureUrl" type="text" bind:value={azureAccountUrl} placeholder="https://myaccount.blob.core.windows.net" class="k-input" />
								</div>
								<div>
									<label for="azureContainer" class="k-label">{$t('Container')}</label>
									<input id="azureContainer" type="text" bind:value={azureContainer} placeholder="kurumi" class="k-input" />
								</div>
								<div>
									<label for="azureSas" class="k-label">{$t('SAS token')}</label>
									<input id="azureSas" type="password" bind:value={azureSasToken} placeholder="?sv=2023-11-03&ss=b&srt=sco&..." class="k-input font-mono !text-xs" />
								</div>
								<div class="set-actions">
									<button onclick={saveAzureBlobSettings} class="k-btn k-btn-primary">
										{#if showSaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
									</button>
									<button onclick={handleAzureTest} disabled={azureTesting} class="k-btn">
										{#if azureTesting}{@render spinner()}{:else}<Wifi class="h-4 w-4" />{/if}
										{$t('Test connection')}
									</button>
									{@render testResultLine(inPlainWords(azureTestResult), $t('Connected'))}
								</div>
							</div>
						{:else if syncMethod === 's3'}
							<!-- S3 Sync Configuration -->
							<div class="set-block">
								<div>
									<div class="set-row-label">{$t('S3-compatible storage')}</div>
									<p class="set-row-help">
										{$t('AWS S3, MinIO, Backblaze B2, DigitalOcean Spaces, Wasabi, or Cloudflare R2 (S3 API). CORS must be configured on the bucket.')}
									</p>
								</div>
								<div>
									<label for="s3Endpoint" class="k-label">{$t('Endpoint URL')}</label>
									<input id="s3Endpoint" type="text" bind:value={s3Endpoint} placeholder="https://s3.us-east-1.amazonaws.com" class="k-input" />
								</div>
								<div class="grid gap-3 sm:grid-cols-2">
									<div>
										<label for="s3Bucket" class="k-label">{$t('Bucket')}</label>
										<input id="s3Bucket" type="text" bind:value={s3Bucket} placeholder="my-kurumi-bucket" class="k-input" />
									</div>
									<div>
										<label for="s3Region" class="k-label">{$t('Region')}</label>
										<input id="s3Region" type="text" bind:value={s3Region} placeholder="us-east-1" class="k-input" />
									</div>
								</div>
								<div>
									<label for="s3Access" class="k-label">{$t('Access key ID')}</label>
									<input id="s3Access" type="text" bind:value={s3AccessKey} placeholder="AKIAIOSFODNN7EXAMPLE" class="k-input font-mono" />
								</div>
								<div>
									<label for="s3Secret" class="k-label">{$t('Secret access key')}</label>
									<input id="s3Secret" type="password" bind:value={s3SecretKey} placeholder="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" class="k-input font-mono" />
								</div>
								<div class="set-actions">
									<button onclick={saveS3Settings} class="k-btn k-btn-primary">
										{#if showSaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
									</button>
									<button onclick={handleS3Test} disabled={s3Testing} class="k-btn">
										{#if s3Testing}{@render spinner()}{:else}<Wifi class="h-4 w-4" />{/if}
										{$t('Test connection')}
									</button>
									{@render testResultLine(inPlainWords(s3TestResult), $t('Connected'))}
								</div>
							</div>
						{:else if syncMethod === 'git'}
							<!-- Git Sync Configuration -->
							<div class="set-block">
								<div>
									<div class="set-row-label">{$t('Git repository')}</div>
									<p class="set-row-help">
										{$t('Notes are stored as Markdown files. Works with GitHub, GitLab, and Codeberg.')}
									</p>
								</div>
								<div>
									<span class="k-label" id="git-provider-label">{$t('Provider')}</span>
									<div class="k-segmented" role="group" aria-labelledby="git-provider-label">
										{#each Object.values(GIT_PROVIDERS) as provider}
											<button aria-pressed={gitProvider === provider.id} onclick={() => (gitProvider = provider.id)}>
												{provider.name}
											</button>
										{/each}
									</div>
								</div>
								<div class="grid gap-3 sm:grid-cols-[1fr_10rem]">
									<div>
										<label for="gitRepoUrl" class="k-label">{$t('Repository URL')}</label>
										<input id="gitRepoUrl" type="url" bind:value={gitRepoUrl} placeholder={currentGitProvider.exampleUrl} class="k-input" />
									</div>
									<div>
										<label for="gitBranch" class="k-label">{$t('Branch')}</label>
										<input id="gitBranch" type="text" bind:value={gitBranch} placeholder="main" class="k-input" />
									</div>
								</div>
								<div>
									<label for="gitToken" class="k-label">{$t('Personal access token')}</label>
									<input id="gitToken" type="password" bind:value={gitToken} placeholder="ghp_xxxx..." class="k-input" />
									<p class="k-help">
										<a href={currentGitProvider.tokenUrl} target="_blank" rel="noopener" class="text-[var(--color-accent)] hover:underline">{$t('Create a token')}</a>
										· {$t(currentGitProvider.tokenHelp)}
									</p>
								</div>
								<div class="set-actions">
									<button onclick={saveGitSettings} class="k-btn k-btn-primary">
										{#if showGitSaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
									</button>
									<button onclick={handleTestGitConnection} disabled={isTestingGit || !gitRepoUrl || !gitToken} class="k-btn">
										{#if isTestingGit}{@render spinner()}{:else}<Wifi class="h-4 w-4" />{/if}
										{$t('Test connection')}
									</button>
									{@render testResultLine(inPlainWords(gitTestResult), $t('Connected'))}
								</div>
							</div>

							{#if isGitSyncConfigured()}
								{@const gitBusy = ['cloning', 'pulling', 'pushing', 'syncing'].includes($gitSyncState.status)}
								<div class="set-row">
									<div class="set-row-text">
										<div class="set-row-label flex flex-wrap items-center gap-2">
											{$t('Status')}
											{#if gitBusy}
												<span class="k-badge k-badge-accent">
													{@render spinner()}
													{$gitSyncState.status === 'cloning' ? $t('Cloning…') : $gitSyncState.status === 'pulling' ? $t('Pulling…') : $gitSyncState.status === 'pushing' ? $t('Pushing…') : $t('Syncing…')}
												</span>
											{:else if $gitSyncState.status === 'conflict'}
												<span class="k-badge k-badge-warn">
													{$t.n($gitSyncState.conflicts.length, '{n} conflict', '{n} conflicts')}
												</span>
											{:else if $gitSyncState.status === 'success'}
												<span class="k-badge k-badge-success">{$t('Synced')}</span>
											{:else if $gitSyncState.status === 'error'}
												<span class="k-badge k-badge-danger">{$t('Error')}</span>
											{:else}
												<span class="k-badge">{$t('Ready')}</span>
											{/if}
										</div>
										{#if $gitSyncState.status === 'error'}
											<p class="set-row-help !text-[var(--color-danger)]">{$gitSyncState.error ? $t($gitSyncState.error) : $t('Sync failed')}</p>
										{:else if $gitSyncState.lastSyncedAt}
											<p class="set-row-help">{$t('Last synced {when}', { when: formatTimestamp($gitSyncState.lastSyncedAt).toLowerCase() })}</p>
										{/if}
									</div>
									{#if $gitSyncState.status === 'conflict'}
										<button onclick={() => (showConflictModal = true)} class="k-btn k-btn-primary">{$t('Resolve conflicts')}</button>
									{:else}
										<button onclick={handleSync} disabled={gitBusy} class="k-btn">
											<RefreshCw class="h-4 w-4 {gitBusy ? 'animate-spin' : ''}" />
											{$t('Sync now')}
										</button>
									{/if}
								</div>
							{/if}
						{/if}

						{#if SEALABLE.includes(syncMethod)}
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label flex items-center gap-2">
										{$t('End-to-end encryption')}
										{#if encOn}<span class="k-badge k-badge-success"><Shield class="h-3 w-3" />{$t('On')}</span>{/if}
									</div>
									<p class="set-row-help">
										{#if syncLocked}
											{$t('The synced copy is encrypted. Enter its passphrase to read it on this device.')}
										{:else if encOn}
											{$t('Notes and files are encrypted on this device before upload; the storage only holds ciphertext. Every device needs the same passphrase.')}
										{:else}
											{$t("Encrypt notes and files before they leave this device, with a passphrase only your devices know. If the passphrase is lost, the synced copy can't be read (notes on your devices are unaffected). Mirrors to the local folder and git stay readable.")}
										{/if}
									</p>
									{#if !encOn || syncLocked}
										<form
											class="mt-2 flex flex-wrap gap-1.5"
											onsubmit={(e) => {
												e.preventDefault();
												if (syncLocked && encOn) runEncryption(() => unlockSync(passphrase), $t('Unlocked. This device can read the synced copy.'));
												else if (syncLocked) runEncryption(() => enableEncryption(passphrase), $t('Unlocked and encrypted.'));
												else runEncryption(() => enableEncryption(passphrase), $t('Encrypted. Use the same passphrase on your other devices.'));
											}}
										>
											<input
												type="password"
												class="k-input !h-8 sm:!w-64"
												bind:value={passphrase}
												placeholder={syncLocked ? $t('Passphrase') : $t('New passphrase (8+ characters)')}
												aria-label={$t('Sync passphrase')}
												autocomplete="new-password"
											/>
											<button class="k-btn k-btn-sm k-btn-primary" disabled={encBusy || passphrase.length < 8}>
												{#if encBusy}{@render spinner()}{/if}
												{syncLocked ? $t('Unlock') : $t('Turn on')}
											</button>
										</form>
									{/if}
									{#if encNote}<p class="mt-1.5 text-xs text-[var(--color-text-muted)]" role="status">{encNote}</p>{/if}
									{#if encError}<p class="mt-1.5 text-xs text-[var(--color-danger)]" role="alert">{encError}</p>{/if}
								</div>
								{#if encOn && !syncLocked}
									<button class="k-btn k-btn-sm" disabled={encBusy} onclick={() => runEncryption(disableEncryption, $t('Off. The synced copy is readable again.'))}>{$t('Turn off')}</button>
								{/if}
							</div>
						{/if}
					</div>
				</section>
				{/if}

				<!-- Local AI -->
				{#if current === 'local-ai'}
				<section id="local-ai" class="set-section" aria-labelledby="local-ai-title">
					<h2 id="local-ai-title" class="set-section-title">
						{$t('Local AI')}
						{#if $localInferenceSettings.enabled}
							<span class="k-badge k-badge-success">{$t('On')}</span>
						{/if}
					</h2>
					<p class="set-section-desc">
						{$t('AI that runs on this device: it turns recordings into text, finds notes by meaning and, if you turn it on, answers your questions. Each model is downloaded once, then works offline. Nothing is sent to a server.')}
					</p>
					<div class="set-rows">
						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Use AI on this device')}</div>
								<p class="set-row-help">{$t('When off, recordings are turned into text by an AI service instead, if you have connected one.')}</p>
							</div>
							<input
								type="checkbox"
								class="k-switch"
								checked={$localInferenceSettings.enabled}
								onchange={(e) => updateLocalInferenceSettings({ enabled: (e.target as HTMLInputElement).checked })}
							/>
						</label>


						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Suggestions while writing')}</div>
								<p class="set-row-help">
									{$t("Underlines other notes' titles you mention without a link (click to link), and points out a note that looks like a duplicate of the one you're writing (with Find notes by meaning on).")}
								</p>
							</div>
							<input
								type="checkbox"
								class="k-switch"
								checked={writingSuggestionsOn}
								onchange={(e) => {
									writingSuggestionsOn = (e.target as HTMLInputElement).checked;
									setLinkSuggestionsEnabled(writingSuggestionsOn);
								}}
							/>
						</label>

						<div class="set-row">
							<div class="set-row-text">
								<label for="whisper-model" class="set-row-label">{$t('Speech to text')}</label>
								<p class="set-row-help">{$t('Turns voice memos and meetings into text.')}</p>
								{@render modelStatusLine(whisperStatus, () => preloadPipeline('transcribe', currentWhisperModelId, { dtype: 'fp32' }), () => void retryPipeline('transcribe', currentWhisperModelId, { dtype: 'fp32' }).catch(() => {}))}
							</div>
							<select
								id="whisper-model"
								value={$localInferenceSettings.whisperModel}
								onchange={(e) => updateLocalInferenceSettings({ whisperModel: (e.target as HTMLSelectElement).value as WhisperModelSize })}
								class="k-input set-select"
							>
								<option value="tiny">{whisperModelLabel('tiny')}</option>
								<option value="base">{whisperModelLabel('base')}</option>
								<option value="small">{whisperModelLabel('small')}</option>
							</select>
						</div>

						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Summaries and answers on this device')}</div>
								<p class="set-row-help">{$t('Titles, summaries, and answers in Ask Kurumi, without an AI service. A larger download (360 MB or more).')}</p>
							</div>
							<input
								type="checkbox"
								class="k-switch"
								checked={$localInferenceSettings.textModelEnabled}
								onchange={(e) => updateLocalInferenceSettings({ textModelEnabled: (e.target as HTMLInputElement).checked })}
							/>
						</label>

						{#if $localInferenceSettings.textModelEnabled}
							<div class="set-row set-row-nested">
								<div class="set-row-text">
									<label for="text-model" class="set-row-label">{$t('Model')}</label>
									{@render modelStatusLine(textStatus, () => preloadPipeline('text-generation', currentTextModelId), () => void retryPipeline('text-generation', currentTextModelId).catch(() => {}))}
								</div>
								<select
									id="text-model"
									value={$localInferenceSettings.textModel}
									onchange={(e) => updateLocalInferenceSettings({ textModel: (e.target as HTMLSelectElement).value as TextModelChoice })}
									class="k-input set-select"
								>
									<option value="smollm2-360m">{textModelLabel('smollm2-360m')}</option>
									<option value="qwen2-0_5b">{textModelLabel('qwen2-0_5b')}</option>
									<option value="llama-3_2-1b">{textModelLabel('llama-3_2-1b')}</option>
									<option value="llama-3_2-3b">{textModelLabel('llama-3_2-3b')}</option>
									<option value="qwen2_5-3b">{textModelLabel('qwen2_5-3b')}</option>
								</select>
							</div>
						{/if}

						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Find notes by meaning')}</div>
								<p class="set-row-help">
									{$t('Search and Ask Kurumi also find notes about the same thing in other words. A small download (about 25 MB).')}
								</p>
							</div>
							<input
								type="checkbox"
								class="k-switch"
								checked={$localInferenceSettings.embedModelEnabled}
								onchange={(e) =>
									updateLocalInferenceSettings({
										embedModelEnabled: (e.target as HTMLInputElement).checked
									})}
							/>
						</label>

						{#if $localInferenceSettings.embedModelEnabled}
							<div class="set-row set-row-nested">
								<div class="set-row-text">
									<label for="embed-model" class="set-row-label">{$t('Model')}</label>
									{@render modelStatusLine(embedStatus, () => preloadPipeline('embed', currentEmbedModelId), () => void retryPipeline('embed', currentEmbedModelId).catch(() => {}))}
								</div>
								<select
									id="embed-model"
									value={$localInferenceSettings.embedModel}
									onchange={(e) =>
										updateLocalInferenceSettings({
											embedModel: (e.target as HTMLSelectElement).value as EmbedModelChoice
										})}
									class="k-input set-select"
								>
									<option value="mini-lm-l6">{embedModelLabel('mini-lm-l6')}</option>
									<option value="multilingual-e5-small">
										{embedModelLabel('multilingual-e5-small')}
									</option>
								</select>
							</div>
						{/if}

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Use offline')}</div>
								<p class="set-row-help">
									{$t('Download every model turned on above (and on-device speech), so transcription, search and voice answers work without a connection.')}
								</p>
							</div>
							{#if allModelsReady}
								<span class="k-badge k-badge-success"><Check class="h-3 w-3" />{$t('All downloaded')}</span>
							{:else}
								<button type="button" class="k-btn" onclick={downloadAllModels} disabled={modelsLoading}>
									<Download class="h-3.5 w-3.5" />
									{modelsLoading ? $t('Downloading…') : $t('Download all')}
								</button>
							{/if}
						</div>

						<details class="set-disclosure">
							<summary>
								<span class="flex-1">{$t('Advanced')}</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
							<div class="set-rows pb-2">
								<label class="set-row">
									<div class="set-row-text">
										<div class="set-row-label">{$t('Load the models when Kurumi starts')}</div>
										<p class="set-row-help">{$t('So recording and search are ready at once, at the cost of a slower start.')}</p>
									</div>
									<input
										type="checkbox"
										class="k-switch"
										checked={$localInferenceSettings.preloadOnStartup}
										onchange={(e) => updateLocalInferenceSettings({ preloadOnStartup: (e.target as HTMLInputElement).checked })}
									/>
								</label>
								<div class="set-row">
									<div class="set-row-text">
										<div class="set-row-label">{$t('Downloaded models')}</div>
										<p class="set-row-help">{$t('Stuck on a broken download? Clear them and download speech to text again.')}</p>
									</div>
									<button
										type="button"
										onclick={async () => {
											await clearLocalModelCache();
											// Re-trigger preload with the current settings
											preloadPipeline('transcribe', currentWhisperModelId, { dtype: 'fp32' });
										}}
										class="k-btn"
									>
										{$t('Clear cache')}
									</button>
								</div>
								<p class="set-row-help">{$t('Models run with WebGPU where the browser has it, otherwise WebAssembly.')}</p>
							</div>
						</details>
					</div>
				</section>
				{/if}

				<!-- AI Assistant -->
				{#if current === 'ai'}
				<section id="ai" class="set-section" aria-labelledby="ai-title">
					<h2 id="ai-title" class="set-section-title">
						{$t('AI assistant')}
						{#if isAIConfigured()}
							<span class="k-badge k-badge-success">{$t('Configured')}</span>
						{/if}
					</h2>
					<p class="set-section-desc">
						{$t('Connect an AI service with a key from your own account, for Ask Kurumi and the writing tools (improve, expand, summarize, translate). Prefer to keep everything on this device? Local AI can answer too.')}
					</p>
					<div class="set-rows">
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="ai-provider-label">{$t('Service')}</div>
								<p class="set-row-help">{$t('The AI service Kurumi asks first.')}</p>
							</div>
							<div class="k-segmented" role="group" aria-labelledby="ai-provider-label">
								<button aria-pressed={aiProvider === 'openai'} onclick={() => handleProviderChange('openai')} class="inline-flex items-center gap-1.5">
									<!-- OpenAI Logo -->
									<svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
										<path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"/>
									</svg>
									OpenAI
								</button>
								<button aria-pressed={aiProvider === 'anthropic'} onclick={() => handleProviderChange('anthropic')} class="inline-flex items-center gap-1.5">
									<!-- Anthropic Logo -->
									<svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
										<path d="M13.827 3.52h3.603L24 20.48h-3.603l-6.57-16.96zm-7.258 0h3.767L16.906 20.48h-3.674l-1.343-3.461H5.017l-1.344 3.46H0L6.57 3.522zm1.04 3.781L5.246 14.14h4.726L7.609 7.301z"/>
									</svg>
									Anthropic
								</button>
							</div>
						</div>

						<div class="set-block">
							<div class="grid gap-3 sm:grid-cols-2">
								<div>
									<label for="aiApiKey" class="k-label">{$t('{provider} API key', { provider: aiProvider === 'openai' ? 'OpenAI' : 'Anthropic' })}</label>
									{#if aiProvider === 'openai'}
										<input id="aiApiKey" type="password" bind:value={openaiKey} placeholder="sk-..." class="k-input font-mono" />
									{:else}
										<input id="aiApiKey" type="password" bind:value={anthropicKey} placeholder="sk-ant-..." class="k-input font-mono" />
									{/if}
									<p class="k-help">
										{#if aiProvider === 'openai'}
											{@html $t.html('Get a key from the <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener" class="text-[var(--color-accent)] hover:underline">OpenAI dashboard</a>')}
										{:else}
											{@html $t.html('Get a key from the <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener" class="text-[var(--color-accent)] hover:underline">Anthropic console</a>')}
										{/if}
									</p>
								</div>
								<div>
									<label for="aiModel" class="k-label">{$t('Model')}</label>
									<select id="aiModel" bind:value={aiModel} class="k-input">
										{#each availableModels as model}
											<option value={model.id}>{model.name}</option>
										{/each}
									</select>
								</div>
							</div>
							<div class="set-actions">
								<button onclick={handleSaveAISettings} class="k-btn k-btn-primary">
									{#if showAISaved}<Check class="h-4 w-4" />{$t('Saved')}{:else}{$t('Save')}{/if}
								</button>
								<button onclick={handleTestAI} disabled={isTestingAI || !currentApiKey} class="k-btn">
									{#if isTestingAI}{@render spinner()}{:else}<Sparkles class="h-4 w-4" />{/if}
									{$t('Test connection')}
								</button>
								{@render testResultLine(aiTestResult, $t('Connected'))}
							</div>
						</div>

						<details class="set-disclosure">
							<summary>
								<span class="flex-1">{$t('More services')}</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
								<div class="set-block">
									<div>
																				<p class="set-row-help">
											{$t("Tried in order when the first one fails or isn't set up. Each needs a key from its own account (an OpenAI-compatible API). Keys save when you leave the field.")}
										</p>
									</div>
									<div class="space-y-2">
										{#each PROVIDER_CONFIGS as config (config.id)}
											<div class="flex items-center gap-3">
												<label for="provider-key-{config.id}" class="w-40 shrink-0 text-sm leading-tight text-[var(--color-text)]">{config.name}</label>
												<input
													id="provider-key-{config.id}"
													type="password"
													value={extraProviderKeys[config.apiKeyStorageKey] || ''}
													oninput={(e) => {
														extraProviderKeys[config.apiKeyStorageKey] = (e.target as HTMLInputElement).value;
													}}
													onblur={() => saveExtraProviderKey(config.apiKeyStorageKey, extraProviderKeys[config.apiKeyStorageKey] || '')}
													placeholder={config.id === 'azure-openai' ? $t('API key (set endpoint below)') : $t('API key')}
													class="k-input !h-8 min-w-0 flex-1 font-mono !text-xs"
												/>
												<span class="w-10 shrink-0">
													{#if extraProviderKeys[config.apiKeyStorageKey]}
														<span class="k-badge k-badge-success" title={$t('Key set')}>{$t('Set')}</span>
													{/if}
												</span>
											</div>
										{/each}
									</div>
								</div>
						</details>
					</div>
				</section>
				{/if}

				<!-- Notifications -->
				{#if current === 'notifications'}
				<section id="notifications" class="set-section" aria-labelledby="notifications-title">
					<h2 id="notifications-title" class="set-section-title">
						{$t('Notifications')}
						{#if notifEnabled}
							<span class="k-badge k-badge-success">{$t('On')}</span>
						{/if}
					</h2>
					<p class="set-section-desc">{$t('Browser alerts when to-dos come due.')}</p>
					<div class="set-rows">
						{#if !notifSupported}
							<p class="set-row text-sm text-[var(--color-text-muted)]">{$t("Your browser doesn't support notifications.")}</p>
						{:else if notifPermission === 'denied'}
							<p class="set-row text-sm text-[var(--color-text-muted)]">
								{$t("Notifications are blocked by the browser. Re-enable them in your browser's site settings and reload the page.")}
							</p>
						{:else}
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label" id="notif-label">{$t('While the app is open')}</div>
									<p class="set-row-help">
										{$t('Checks every minute while a tab is open and notifies you of each due to-do. Clicking a notification opens To-dos.')}
									</p>
								</div>
								<button
									role="switch"
									aria-checked={notifEnabled}
									aria-labelledby="notif-label"
									onclick={handleNotifToggle}
									class="k-switch"
								></button>
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label flex items-center gap-2" id="bg-notif-label">
										{$t('When the app is closed')}
										<span class="k-badge">{$t('Experimental')}</span>
									</div>
									<p class="set-row-help">
										{#if bgNotifSupported}
											{$t('Uses Periodic Background Sync so notifications can fire with no Kurumi tab open. The browser decides the real interval, typically every few hours.')}
										{:else}
											{$t('Needs Kurumi installed as a PWA in a browser with Periodic Background Sync (currently Chrome or Edge).')}
										{/if}
									</p>
									{#if bgNotifError}
										<p class="mt-1 text-xs text-[var(--color-danger)]" role="alert">{bgNotifError}</p>
									{/if}
								</div>
								<button
									role="switch"
									aria-checked={bgNotifEnabled}
									aria-labelledby="bg-notif-label"
									onclick={handleBackgroundNotifToggle}
									disabled={!bgNotifSupported}
									class="k-switch"
								></button>
							</div>
						{/if}
					</div>
				</section>
				{/if}

				<!-- Keyboard shortcuts -->
				{#if current === 'shortcuts'}
				<section id="shortcuts" class="set-section" aria-labelledby="shortcuts-title">
					<h2 id="shortcuts-title" class="set-section-title">{$t('Keyboard shortcuts')}</h2>
					<p class="set-section-desc">
						{$t('Click Change and press the new keys. Backspace removes a shortcut. Saved on this device.')}
					</p>
					<div class="set-rows">
						<ShortcutSettings />
						<div class="set-row desktop-only">
							<div class="set-row-text">
								<div class="set-row-label" id="vim-label">{$t('Vim keys in the editor')}</div>
								<p class="set-row-help">
									{@html $t.html('For people who know the Vim editor: Normal, Insert and Visual modes, motions, operators, counts, <code>dd</code>, <code>yy</code>, <code>p</code>, <code>u</code>. On this device.')}
								</p>
							</div>
							<button
								role="switch"
								aria-checked={$vimEnabled}
								aria-labelledby="vim-label"
								onclick={() => setVimEnabled(!$vimEnabled)}
								class="k-switch"
							></button>
						</div>
					</div>
				</section>
				{/if}

				<!-- Data -->
				{#if current === 'data'}
				<section id="data" class="set-section" aria-labelledby="data-title">
					<h2 id="data-title" class="set-section-title">{$t('Data')}</h2>
					<p class="set-section-desc">
						{$t('Back up, export, or bring in notes from other apps.')}
						{$t.n($vaults.length, '{n} vault', '{n} vaults')} · {$t.n($folders.length, '{n} folder', '{n} folders')} · {$t.n($memoryObjects.length, '{n} note', '{n} notes')}.
					</p>
					<div class="set-rows">
						<SnapshotSettings />

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('JSON backup')}</div>
								<p class="set-row-help">{$t('A full backup of all vaults, for restoring or moving to another device.')}</p>
								{#if importError && !showImportModal}
									<p class="mt-2 flex items-start gap-1.5 text-xs text-[var(--color-danger)]" role="alert">
										<AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" />
										{importError}
									</p>
								{/if}
								{#if importSuccess}
									{@render importResultLine(
										{ success: true },
										$t('Imported {vaults}, {folders}, {notes}', {
											vaults: $t.n(importSuccess.vaults, '{n} vault', '{n} vaults'),
											folders: $t.n(importSuccess.folders, '{n} folder', '{n} folders'),
											notes: $t.n(importSuccess.memoryObjects, '{n} note', '{n} notes')
										})
									)}
								{/if}
							</div>
							<div class="set-actions">
								<input type="file" accept=".json,application/json" class="hidden" bind:this={fileInputRef} onchange={handleFileSelect} />
								<button onclick={triggerFileInput} class="k-btn">
									<Upload class="h-4 w-4" />
									{$t('Import')}
								</button>
								<button onclick={handleExport} class="k-btn">
									<Download class="h-4 w-4" />
									{$t('Export')}
								</button>
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label" id="md-export-label">{$t('Export as Markdown')}</div>
								<p class="set-row-help">
									{$t('A ZIP of markdown files with the folder structure. All vaults puts each vault in its own top-level folder.')}
								</p>
							</div>
							<div class="flex flex-wrap items-center gap-2">
								<div class="k-segmented" role="group" aria-label={$t('Export scope')}>
									<button aria-pressed={markdownExportScope === 'vault'} onclick={() => (markdownExportScope = 'vault')}>
										{$t('This vault')}
									</button>
									<button aria-pressed={markdownExportScope === 'all'} onclick={() => (markdownExportScope = 'all')}>
										{$t('All vaults')}
									</button>
								</div>
								<div class="set-actions" role="group" aria-labelledby="md-export-label">
									{#each [
										{ id: 'vanilla', label: 'Markdown' },
										{ id: 'hugo', label: 'Hugo' },
										{ id: 'zola', label: 'Zola' }
									] as fmt (fmt.id)}
										<button
											onclick={() => handleMarkdownExport(fmt.id as MarkdownExportFormat)}
											disabled={isExportingMarkdown}
											class="k-btn"
										>
											{#if isExportingMarkdown && markdownExportFormat === fmt.id}{@render spinner()}{:else}<Download class="h-4 w-4" />{/if}
											{fmt.label}
										</button>
									{/each}
								</div>
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Import a markdown folder')}</div>
								<p class="set-row-help">
									{@html $t.html('Any folder of <code>.md</code> files: Obsidian, Logseq, Bear, Notion export, or Foam. Subfolders become nested folders.')}
								</p>
								{#if obsidianImportResult}
									{@render importResultLine(
										obsidianImportResult,
										$t('Imported {folders} and {notes}', {
											folders: $t.n(obsidianImportResult.foldersCreated, '{n} folder', '{n} folders'),
											notes: $t.n(obsidianImportResult.notesCreated, '{n} note', '{n} notes')
										}),
										obsidianImportResult.skipped.length > 0 ? $t('skipped {n} items (hidden files, non-markdown, etc.)', { n: obsidianImportResult.skipped.length }) : undefined
									)}
								{/if}
							</div>
							<button onclick={handleObsidianImport} disabled={isImportingObsidian} class="k-btn">
								{#if isImportingObsidian}{@render spinner()}{$t('Importing…')}{:else}<Upload class="h-4 w-4" />{$t('Select folder')}{/if}
							</button>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Import from Roam Research')}</div>
								<p class="set-row-help">
									{@html $t.html('A Roam JSON export. Each page becomes a note with its outline as nested bullets; <code>{{TODO}}</code>/<code>{{DONE}}</code> become checklist items.')}
								</p>
								{#if roamImportResult}
									{@render importResultLine(
										roamImportResult,
										$t('Imported {pages} ({blocks} blocks)', { pages: $t.n(roamImportResult.pagesCreated, '{n} page', '{n} pages'), blocks: roamImportResult.blockCount }),
										roamImportResult.skipped.length > 0 ? $t('skipped {n} items', { n: roamImportResult.skipped.length }) : undefined
									)}
								{/if}
							</div>
							<input bind:this={roamFileInputRef} type="file" accept=".json,application/json" onchange={handleRoamFileSelect} class="hidden" />
							<button onclick={triggerRoamImport} disabled={isImportingRoam} class="k-btn">
								{#if isImportingRoam}{@render spinner()}{$t('Importing…')}{:else}<Upload class="h-4 w-4" />{$t('Select file')}{/if}
							</button>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Import from Notion')}</div>
								<p class="set-row-help">
									{@html $t.html("In Notion: Settings → Export all workspace content (or a page's ⋯ → Export), format <strong>Markdown &amp; CSV</strong>, with subpages. Pick the downloaded <code>.zip</code>. Pages keep their nesting as folders, links become [[wikilinks]], images and files come along, and databases become Kurumi databases with their properties.")}
								</p>
								{#if notionImportResult}
									{@render importResultLine(
										notionImportResult,
										$t('Imported {pages}{databases}{files}', {
											pages: $t.n(notionImportResult.notesCreated, '{n} page', '{n} pages'),
											databases: notionImportResult.databasesCreated ? $t(', {databases}', { databases: $t.n(notionImportResult.databasesCreated, '{n} database', '{n} databases') }) : '',
											files: notionImportResult.filesStored ? $t(' and {files}', { files: $t.n(notionImportResult.filesStored, '{n} file', '{n} files') }) : ''
										})
									)}
								{/if}
							</div>
							<input bind:this={notionFileInputRef} type="file" accept=".zip,application/zip" onchange={handleNotionFileSelect} class="hidden" aria-label={$t('Notion export')} />
							<button onclick={() => notionFileInputRef?.click()} disabled={isImportingNotion} class="k-btn">
								{#if isImportingNotion}{@render spinner()}{$t('Importing…')}{:else}<Upload class="h-4 w-4" />{$t('Select file')}{/if}
							</button>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Import from Evernote')}</div>
								<p class="set-row-help">{@html $t.html('An <code>.enex</code> export. Notes become markdown with tags kept as #hashtags.')}</p>
								{#if evernoteImportResult}
									{@render importResultLine(
										evernoteImportResult,
										$t.n(evernoteImportResult.notesCreated, 'Imported {n} note', 'Imported {n} notes')
									)}
								{/if}
							</div>
							<input bind:this={evernoteFileInputRef} type="file" accept=".enex,application/xml,text/xml" onchange={handleEvernoteFileSelect} class="hidden" />
							<button onclick={triggerEvernoteImport} disabled={isImportingEvernote} class="k-btn">
								{#if isImportingEvernote}{@render spinner()}{$t('Importing…')}{:else}<Upload class="h-4 w-4" />{$t('Select file')}{/if}
							</button>
						</div>

						<div class="set-row desktop-only">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Web clipper')}</div>
								<p class="set-row-help">
									{$t('Drag the button to your bookmarks bar. Click it on any page to save its title, URL and selected text as a new note.')}
								</p>
							</div>
							{#if bookmarkletUrl}
								<a
									href={bookmarkletUrl}
									class="k-btn cursor-grab no-underline"
									title={$t('Drag to your bookmarks bar')}
									onclick={(e) => { e.preventDefault(); alert($t("Drag this link to your bookmarks bar — don't click it here!")); }}
								>
									<BookOpen class="h-4 w-4" />
									{$t('Clip to Kurumi')}
								</a>
							{/if}
						</div>
					</div>
				</section>
				{/if}

				<!-- Labs -->
				{#if current === 'plugins'}
					<PluginSettings />
				{/if}

				{#if current === 'labs'}
				<section id="labs" class="set-section" aria-labelledby="labs-title">
					<h2 id="labs-title" class="set-section-title">{$t('Labs')}</h2>
					<p class="set-section-desc">
						{$t("Features that work but are still rough. They're hidden by default to keep the app calm.")}
					</p>
					<div class="set-rows">
						<label class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Show Labs features')}</div>
								<p class="set-row-help">
									{$t('Adds a Labs section to the sidebar and command palette: {pages}.', { pages: LAB_PAGES.map((p) => $t(p.label)).join(', ') })}
								</p>
							</div>
							<input type="checkbox" class="k-switch" bind:checked={$labsEnabled} />
						</label>
					</div>
				</section>
				{/if}

				<!-- Offline & storage -->
				{#if current === 'offline'}
				<section id="offline" class="set-section" aria-labelledby="offline-title">
					<h2 id="offline-title" class="set-section-title">
						{$t('Offline & storage')}
						{#if !$online}<span class="k-badge k-badge-warn">{$t('Offline now')}</span>{/if}
					</h2>
					<p class="set-section-desc">{$t('Kurumi keeps everything on this device and works without a connection.')}</p>
					<div class="set-rows">
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Works offline')}</div>
								<p class="set-row-help">
									{#if offline?.ready}
										{#if offline.cachedFiles}
											{$t('The app is saved on this device ({n} files) and starts without a connection.', { n: String(offline.cachedFiles) })}
										{:else}
											{$t('The app is saved on this device and starts without a connection.')}
										{/if}
									{:else if import.meta.env.DEV}
										{$t('Not in the development server; the offline copy only exists in built versions.')}
									{:else}
										{$t('Not yet. Reload once while online and Kurumi saves itself for offline use.')}
									{/if}
								</p>
							</div>
							{#if offline?.ready}
								<span class="k-badge k-badge-success"><Check class="h-3 w-3" />{$t('Ready')}</span>
							{:else if offline && !import.meta.env.DEV}
								<span class="k-badge">{$t('Not yet')}</span>
							{/if}
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Keep my data')}</div>
								<p class="set-row-help">
									{#if storage?.persisted}
										{$t("The browser won't clear Kurumi's data to free up space.")}
									{:else if storage?.persisted === false}
										{$t("The browser may clear Kurumi's data when the disk runs low.")}
										{persistAsked ? $t('It declined for now; installing Kurumi as an app usually changes that.') : $t('Ask it to keep it.')}
									{:else}
										{$t("This browser doesn't say whether it keeps Kurumi's data.")}
									{/if}
								</p>
							</div>
							{#if storage?.persisted}
								<span class="k-badge k-badge-success"><Shield class="h-3 w-3" />{$t('Kept')}</span>
							{:else if storage?.persisted === false}
								<button type="button" class="k-btn" onclick={keepData}><Shield class="h-3.5 w-3.5" />{$t('Keep data')}</button>
							{/if}
						</div>

						{#if storage?.usage != null}
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Space used')}</div>
									<p class="set-row-help">
										{offline?.modelFiles ? $t('Notes, images, recordings, downloaded AI models and the offline copy of the app.') : $t('Notes, images, recordings and the offline copy of the app.')}
									</p>
								</div>
								<span class="text-sm tabular-nums text-[var(--color-text-muted)]">
									{#if storage.quota}{$t('{used} of {quota}', { used: formatBytes(storage.usage), quota: formatBytes(storage.quota) })}{:else}{formatBytes(storage.usage)}{/if}
								</span>
							</div>
						{/if}

						{#if loadStats}
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Startup')}</div>
									<p class="set-row-help">
										{$t.n(
											sizeStats.notes,
											'The database loaded in {time}: {n} note with {chars} characters of text, {stored} stored.',
											'The database loaded in {time}: {n} notes with {chars} characters of text, {stored} stored.',
											{
												time: loadStats.loadMs < 1000 ? `${loadStats.loadMs} ms` : `${(loadStats.loadMs / 1000).toFixed(1)} s`,
												chars: sizeStats.textChars >= 1e6 ? $t('{n} million', { n: (sizeStats.textChars / 1e6).toFixed(1) }) : sizeStats.textChars.toLocaleString(),
												stored: formatBytes(loadStats.storedBytes)
											}
										)}
									</p>
								</div>
							</div>
						{/if}

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label flex items-center gap-2">
									{$t('Optimize vault')}
									{#if optimized}<span class="k-badge k-badge-success"><Check class="h-3 w-3" />{$t('Optimized')}</span>{/if}
								</div>
								<p class="set-row-help">
									{#if optimized}
										{$t('Long text is stored in the fast format, so starts stay quick as the vault grows.')}
									{:else}
										{@html $t.html('Stores long text (note bodies, transcripts) in a format that loads many times faster: seconds become a fraction of a second for large vaults. Edit history from before optimizing is dropped, and if two devices edit the same note at the same moment the later save wins. <strong>Update Kurumi on all your devices first</strong> (compare the version below): they switch on their next sync. You can undo it on this device.')}
									{/if}
								</p>
								{#if optimizeNote}<p class="mt-1.5 text-xs text-[var(--color-text-muted)]" role="status">{optimizeNote}</p>{/if}
								{#if optimizeError}<p class="mt-1.5 text-xs text-[var(--color-danger)]" role="alert">{optimizeError}</p>{/if}
							</div>
							<div class="flex gap-1.5">
								{#if !optimized}
									<button class="k-btn k-btn-primary" onclick={handleOptimize} disabled={optimizing}>
										{#if optimizing}{@render spinner()}{/if}
										{$t('Optimize')}
									</button>
								{:else if canUndoOptimize}
									<button class="k-btn" onclick={handleUndoOptimize} disabled={optimizing}>
										{#if optimizing}{@render spinner()}{/if}
										{$t('Undo')}
									</button>
								{/if}
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('On this device')}</div>
								<p class="set-row-help">
									{#if platform === 'ios'}
										{$t("iPhone and iPad: notes, search and offline work fully once Kurumi is on the home screen. Apple doesn't let web apps receive shares from other apps, open files, or check for due to-dos in the background, so those three need Kurumi open.")}
									{:else if platform === 'safari'}
										{$t('Safari on the Mac: everything works in the open tab. Sharing into Kurumi, opening files with it and background reminders need Chrome or Edge with Kurumi installed.')}
									{:else if platform === 'firefox'}
										{$t('Firefox: everything works in the open tab. Installing as an app, sharing into Kurumi, opening files with it and background reminders need Chrome or Edge.')}
									{:else}
										{@html $t.html('Chrome or Edge: everything works, including sharing into Kurumi (Android), opening <code>.md</code> files with it and background reminders once installed.')}
									{/if}
								</p>
							</div>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Version')}</div>
								<p class="set-row-help">{$t("New versions show a Reload prompt when they're ready.")}</p>
							</div>
							<code class="text-xs text-[var(--color-text-muted)]">{appVersion}</code>
							<a class="text-xs" href={releaseNotesUrl(__KURUMI_SEMVER__)} target="_blank" rel="noopener noreferrer">{$t('What\'s new')}</a>
						</div>

						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Reset offline copy')}</div>
								<p class="set-row-help">
									{$t('If the app looks stuck on an old version: drops the saved copy and reloads. Your notes and downloaded models stay.')}
								</p>
							</div>
							<button type="button" class="k-btn" onclick={resetOfflineCache} disabled={!$online}>
								<RefreshCw class="h-3.5 w-3.5" />
								{$t('Reset')}
							</button>
						</div>
					</div>
				</section>
				{/if}

				<!-- Desktop app -->
				{#if current === 'desktop'}
				<section id="desktop" class="set-section" aria-labelledby="desktop-title">
					<h2 id="desktop-title" class="set-section-title">{$t('Desktop app')}</h2>
					{#if inDesktopApp}
						<p class="set-section-desc">
							{$t("You're in the Kurumi desktop app. It runs the same app as the web, with its own window and folder sync built in.")}
						</p>
						<div class="set-rows">
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label flex items-center gap-2">
										{$t('Updates')}
										{#if desktopCheck === 'done' && !desktopUpdate}<span class="k-badge k-badge-success"><Check class="h-3 w-3" />{$t('Up to date')}</span>{/if}
									</div>
									<p class="set-row-help">
										{#if desktopCheck === 'checking'}
											{$t('Looking for a newer version…')}
										{:else if desktopUpdate && desktopRelease}
											{$t('Kurumi {version} is out (this is {current}). Download and install it over this one; your notes stay.', { version: desktopRelease.version, current: appSemver })}
										{:else if desktopCheck === 'failed'}
											{$t("Couldn't reach GitHub to check. You have {current}.", { current: appSemver })}
										{:else}
											{$t("You have {current}, the latest. The app doesn't update itself yet: new versions are downloaded and installed over it.", { current: appSemver })}
										{/if}
									</p>
								</div>
								{#if desktopUpdate && desktopRelease}
									<a href={ownDownload?.url ?? desktopRelease.url} target="_blank" rel="noopener" class="k-btn k-btn-primary no-underline">
										<Download class="h-3.5 w-3.5" />{$t('Download {version}', { version: desktopRelease.version })}
									</a>
								{:else}
									<button type="button" class="k-btn" onclick={checkDesktopRelease} disabled={desktopCheck === 'checking'}>
										{#if desktopCheck === 'checking'}{@render spinner()}{:else}<RefreshCw class="h-3.5 w-3.5" />{/if}
										{$t('Check again')}
									</button>
								{/if}
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Your notes')}</div>
									<p class="set-row-help">
										{$t("The desktop app keeps its own notes, separate from any browser's. To bring notes over, set up the same sync on both, or make a backup in the browser and restore it here.")}
									</p>
								</div>
								<div class="flex gap-1.5">
									<a href="/settings/sync" class="k-btn no-underline">{$t('Sync')}</a>
									<a href="/settings/data" class="k-btn no-underline">{$t('Backup')}</a>
								</div>
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Local folder')}</div>
									<p class="set-row-help">
										{$t('Sync → Local writes your notes as markdown files to a folder you pick, on every system (browsers only offer this in Chrome and Edge). The app can only reach folders you picked.')}
									</p>
								</div>
								<a href="/settings/sync" class="k-btn no-underline">{$t('Set up')}</a>
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('How it differs from the web')}</div>
									<p class="set-row-help">
										{#if thisOS === 'windows'}
											{$t('Microsoft Edge WebView2, the engine of Edge, which Windows keeps up to date.')}
										{:else}
											{#if thisOS === 'linux'}{$t('WebKit, the engine of Safari (WebKitGTK): what works in Safari works here.')}{:else}{$t('WebKit, the engine of Safari: what works in Safari works here.')}{/if}
										{/if}
										{@html $t.html('Not in the desktop app yet: Mark done / Snooze on notifications and opening <code>.md</code> files with Kurumi.')}
									</p>
								</div>
							</div>
						</div>
					{:else}
						<p class="set-section-desc">
							{$t('Kurumi as an app for your computer: its own window and Dock or taskbar icon, and folder sync in every system. Free, like the web version.')}
						</p>

						<div class="desktop-downloads">
							{#each desktopDownloads as d (d.os)}
								<a
									href={d.url}
									target="_blank"
									rel="noopener"
									class="desktop-download no-underline"
									class:recommended={d.os === thisOS}
								>
									<span class="desktop-download-label">
										{d.label}
										{#if d.os === thisOS}<span class="k-badge">{$t('This computer')}</span>{/if}
									</span>
									<span class="desktop-download-note">{d.size ? `${$t(d.note)} · ${formatSize(d.size)}` : $t(d.note)}</span>
									<span class="desktop-download-action">
										<Download class="h-3.5 w-3.5" />
										{desktopRelease ? $t('Download {version}', { version: desktopRelease.version }) : $t('Download')}
									</span>
								</a>
							{/each}
						</div>
						<p class="mt-2 text-xs text-[var(--color-text-faint)]">
							{#if desktopCheck === 'checking'}
								{$t('Looking up the latest version…')}
							{:else if desktopCheck === 'failed'}
								{$t("Couldn't reach GitHub; the buttons open the download page.")}
							{/if}
							<a href={LATEST_RELEASE_URL} target="_blank" rel="noopener" class="inline-flex items-center gap-1">{$t('All downloads and release notes')} <ExternalLink class="h-3 w-3" /></a>
						</p>

						<div class="set-rows mt-6">
							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Opening it the first time')}</div>
									<p class="set-row-help">
										{@html $t.html("The app isn't signed by Apple or Microsoft yet, so the system asks first. <strong>Mac:</strong> drag Kurumi to Applications and open it; when macOS refuses, go to System Settings → Privacy &amp; Security and click <em>Open Anyway</em>. <strong>Windows:</strong> when SmartScreen warns, click <em>More info</em> → <em>Run anyway</em>. <strong>Linux:</strong> make the AppImage executable and run it.")}
									</p>
								</div>
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Bringing your notes')}</div>
									<p class="set-row-help">
										{$t("The app starts empty: it keeps its own notes, apart from this browser's. Set up the same sync in both, or make a backup here and restore it in the app.")}
									</p>
								</div>
								<div class="flex gap-1.5">
									<a href="/settings/sync" class="k-btn no-underline">{$t('Sync')}</a>
									<a href="/settings/data" class="k-btn no-underline">{$t('Backup')}</a>
								</div>
							</div>

							<div class="set-row">
								<div class="set-row-text">
									<div class="set-row-label">{$t('Or install from the browser')}</div>
									<p class="set-row-help">
										{#if platform === 'chromium'}
											{$t("Chrome and Edge can install Kurumi as an app too (the install icon in the address bar), which also keeps this browser's notes. The desktop app is the way on Safari and Firefox.")}
										{:else}
											{$t('Chrome and Edge can install Kurumi as an app from the address bar. In this browser, the desktop app is the way to get a Kurumi window.')}
										{/if}
									</p>
								</div>
							</div>
						</div>
					{/if}
				</section>
				{/if}

				<!-- About & Documentation -->
				{#if current === 'about'}
				<section id="about" class="set-section" aria-labelledby="about-title">
					<h2 id="about-title" class="sr-only">{$t('About Kurumi')}</h2>
					<AboutKurumi />

					<div class="set-rows mt-6">
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Something not working?')}</div>
								<p class="set-row-help">
									{$t('Describe it in a few words. Kurumi adds its version, your browser and the last errors, so the answer doesn’t start with questions. No notes are included.')}
								</p>
							</div>
							<button class="k-btn" onclick={() => reportDialog.set(true)}>{$t('Report a problem')}</button>
						</div>
					</div>

					<h4 class="mb-1 mt-8 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-faint)]">{$t('Guides')}</h4>
					<div class="set-rows">
						<!-- Sync Setup -->
						<details class="set-disclosure" bind:open={showSyncDocs}>
							<summary>
								<Cloud class="h-4 w-4 text-[var(--color-text-faint)]" />
								<span class="flex-1">{$t('Sync setup (your own Kurumi server)')}</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
							<div class="docs-content pb-4 pl-6 text-sm">
								<p>{$t('A small server on your free Cloudflare account keeps your devices in sync. No command line needed.')}</p>
								<ol>
									<li>
										{@html $t.html('<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/raskell-io/kurumi/tree/main/worker" target="_blank" rel="noopener">Deploy to Cloudflare</a>: sign in or create a free account and keep the suggested names.')}
									</li>
									<li>{@html $t.html("Open the server's address shown at the end (<code>https://kurumi-sync.&lt;you&gt;.workers.dev</code>) and click <strong>Connect Kurumi</strong>. Do this right away: the first to connect owns the server.")}</li>
									<li>{@html $t.html('On each other device: <a href="/settings/sync"><strong>Settings → Sync → Add a device</strong></a> on a device that already syncs, then open the link on the new one.')}</li>
									<li>{@html $t.html('Optional: turn on <strong>End-to-end encryption</strong> in Sync settings so the server only stores ciphertext.')}</li>
								</ol>
								<p>{@html $t.html('Prefer the command line? <code>cd worker &amp;&amp; mise run setup</code>, then enter the address and token by hand in Sync settings.')}</p>

								<h4>{$t('Cost')}</h4>
								<p>{$t("Cloudflare's free tier includes:")}</p>
								<ul>
									<li>{@html $t.html('<strong>Workers:</strong> 100,000 requests/day')}</li>
									<li>{@html $t.html('<strong>R2:</strong> 10 GB storage, 10M reads/month, 1M writes/month')}</li>
								</ul>
								<p>{$t("For personal use, you'll likely never exceed these limits.")}</p>
							</div>
						</details>

						<!-- Architecture -->
						<details class="set-disclosure" bind:open={showArchDocs}>
							<summary>
								<Shield class="h-4 w-4 text-[var(--color-text-faint)]" />
								<span class="flex-1">{$t('Architecture & privacy')}</span>
								<ChevronDown class="disclosure-chevron h-4 w-4 text-[var(--color-text-faint)]" />
							</summary>
							<div class="docs-content pb-4 pl-6 text-sm">
								<h4>{$t('Local-first architecture')}</h4>
								<p>{$t('Your data lives on your device first, with optional sync to other devices you control.')}</p>
								<ul>
									<li>{@html $t.html('<strong>IndexedDB</strong> - all notes stored locally in your browser')}</li>
									<li>{@html $t.html('<strong>Automerge CRDT</strong> - conflict-free sync between devices')}</li>
								</ul>

								<h4>{$t('Security')}</h4>
								<ul>
									<li>{@html $t.html('<strong>HTTPS/TLS encrypted</strong> - All sync traffic is encrypted')}</li>
									<li>{@html $t.html('<strong>Bearer token auth</strong> - Only requests with your token can access your data')}</li>
									<li>{@html $t.html('<strong>Optional end-to-end encryption</strong> - With a sync passphrase, notes and files are encrypted (AES-256-GCM) before they leave your device')}</li>
									<li>{@html $t.html('<strong>Encrypted storage</strong> - R2 data is encrypted by Cloudflare')}</li>
								</ul>

								<h4>{$t('Privacy')}</h4>
								<p>{@html $t.html('<strong>What we see: nothing.</strong> No servers, no analytics, no telemetry. Kurumi is a static web app.')}</p>

								<h4>{$t('Recommendations')}</h4>
								<ul>
									<li>{@html $t.html('Use a strong sync token: <code>openssl rand -base64 32</code>')}</li>
									<li>{$t('Enable 2FA on your Cloudflare account')}</li>
									<li>{$t('Regularly export backups to JSON')}</li>
								</ul>
							</div>
						</details>
					</div>

					<div class="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-4">
						<p class="text-xs text-[var(--color-text-faint)]">
							Kurumi <a href="/settings/offline" title={$t('Version · commit · build date')}>{appVersion}</a> · {$t('Built with SvelteKit, Automerge and transformers.js')} ·
							<a href="https://github.com/raskell-io/kurumi" target="_blank" rel="noopener">{$t('Source on GitHub')}</a>
						</p>
								<a href="https://ko-fi.com/raskell" target="_blank" rel="noopener" class="k-btn no-underline">
									<svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
										<path d="M23.881 8.948c-.773-4.085-4.859-4.593-4.859-4.593H.723c-.604 0-.679.798-.679.798s-.082 7.324-.022 11.822c.164 2.424 2.586 2.672 2.586 2.672s8.267-.023 11.966-.049c2.438-.426 2.683-2.566 2.658-3.734 4.352.24 7.422-2.831 6.649-6.916zm-11.062 3.511c-1.246 1.453-4.011 3.976-4.011 3.976s-.121.119-.31.023c-.076-.057-.108-.09-.108-.09-.443-.441-3.368-3.049-4.034-3.954-.709-.965-1.041-2.7-.091-3.71.951-1.01 3.005-1.086 4.363.407 0 0 1.565-1.782 3.468-.963 1.904.82 1.832 3.011.723 4.311z"/>
									</svg>
									{$t('Support on Ko-fi')}
								</a>
					</div>
				</section>
				{/if}

				<!-- Danger Zone -->
				{#if current === 'danger'}
				<section id="danger" class="set-section" aria-labelledby="danger-title">
					<h2 id="danger-title" class="set-section-title !text-[var(--color-danger)]">{$t('Danger zone')}</h2>
					<p class="set-section-desc">{$t('Irreversible actions. Export a backup first.')}</p>
					<div class="set-rows">
						<div class="set-row">
							<div class="set-row-text">
								<div class="set-row-label">{$t('Clear all data')}</div>
								<p class="set-row-help">{$t('Permanently delete every vault, folder and note on this device, and reset preferences.')}</p>
							</div>
							<button onclick={startClearData} class="k-btn k-btn-danger">
								<Trash2 class="h-4 w-4" />
								{$t('Clear data…')}
							</button>
						</div>
					</div>
				</section>
				{/if}

				<!-- Bottom safe area spacer -->
				<div class="h-8 safe-bottom md:h-0"></div>
			</div>
		</div>
	</div>
</div>

<!-- Import Modal -->
{#if showImportModal && importAnalysis}
	<!-- svelte-ignore a11y_click_events_have_key_events (Escape and the keyboard: use:dialog on the panel) -->
	<div
		class="k-dialog-backdrop" out:fadeOut|global
		onclick={closeImportModal}
		role="dialog"
		aria-modal="true"
		aria-labelledby="import-title"
		tabindex="-1"
	>
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="k-dialog p-5" use:dialog={{ onClose: closeImportModal }} onclick={(e) => e.stopPropagation()} role="document">
			<div class="mb-3 flex items-center justify-between">
				<h2 id="import-title" class="text-base font-semibold text-[var(--color-text)]">{$t('Import backup')}</h2>
				<button onclick={closeImportModal} class="k-icon-btn" aria-label={$t('Close')}>
					<X class="h-4 w-4" />
				</button>
			</div>

			<!-- Import summary -->
			<p class="text-sm text-[var(--color-text-muted)]">
				{@html $t.html('<strong class="font-medium text-[var(--color-text)]">{n}</strong> vaults ·', { n: importAnalysis.newVaults.length + importAnalysis.vaultConflicts.length })}
				{@html $t.html('<strong class="font-medium text-[var(--color-text)]">{n}</strong> folders ·', { n: importAnalysis.totalFolders })}
				{@html $t.html('<strong class="font-medium text-[var(--color-text)]">{n}</strong> notes', { n: importAnalysis.totalMemoryObjects })}
			</p>

			{#if importAnalysis.hasConflicts}
				<!-- Conflict warning -->
				<div class="mt-4 text-sm">
					<p class="flex items-center gap-2 font-medium text-[var(--color-text)]">
						<span class="k-badge k-badge-warn">{$t('Conflict')}</span>
						{$t.n(importAnalysis.vaultConflicts.length, '{n} vault already exists', '{n} vaults already exist')}
					</p>
					<ul class="mt-2 space-y-0.5 pl-1 text-[var(--color-text-muted)]">
						{#each importAnalysis.vaultConflicts as conflict}
							<li>• {conflict.existingVault.name}</li>
						{/each}
					</ul>
				</div>

				<p class="mb-2 mt-4 text-sm text-[var(--color-text-muted)]">{$t('How should conflicting vaults be handled?')}</p>

				<div class="space-y-1.5">
					<button onclick={() => handleImport('overwrite')} disabled={isImporting} class="k-btn w-full !justify-start">
						{#if isImporting}{@render spinner()}{/if}
						{$t('Overwrite existing vaults')}
					</button>
					<button onclick={() => handleImport('duplicate')} disabled={isImporting} class="k-btn w-full !justify-start">
						{#if isImporting}{@render spinner()}{/if}
						{$t('Create duplicates with new IDs')}
					</button>
					<button onclick={() => handleImport('skip')} disabled={isImporting} class="k-btn k-btn-ghost w-full !justify-start">
						{#if isImporting}{@render spinner()}{/if}
						{$t('Skip conflicting vaults')}
					</button>
				</div>
			{:else}
				<!-- No conflicts -->
				<p class="mt-2 text-sm text-[var(--color-text-muted)]">{$t('No conflicts detected. Ready to import.')}</p>

				<div class="mt-5 flex justify-end gap-2">
					<button onclick={closeImportModal} class="k-btn k-btn-ghost">{$t('Cancel')}</button>
					<button onclick={() => handleImport('skip')} disabled={isImporting} class="k-btn k-btn-primary">
						{#if isImporting}{@render spinner()}{/if}
						{$t('Import')}
					</button>
				</div>
			{/if}

			{#if importError}
				<p class="mt-4 flex items-start gap-1.5 text-xs text-[var(--color-danger)]" role="alert">
					<AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" />
					{importError}
				</p>
			{/if}
		</div>
	</div>
{/if}

<!-- Clear Data Confirmation Step 1 -->
{#if showClearConfirm1}
	<!-- svelte-ignore a11y_click_events_have_key_events (Escape and the keyboard: use:dialog on the panel) -->
	<div
		class="k-dialog-backdrop" out:fadeOut|global
		onclick={cancelClear}
		role="dialog"
		aria-modal="true"
		aria-labelledby="clear1-title"
		tabindex="-1"
	>
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="k-dialog p-5" use:dialog={{ onClose: cancelClear }} onclick={(e) => e.stopPropagation()} role="document">
			<h2 id="clear1-title" class="text-base font-semibold text-[var(--color-text)]">{$t('Clear all data?')}</h2>
			<p class="mt-2 text-sm text-[var(--color-text-muted)]">{$t('This permanently deletes everything on this device:')}</p>
			<ul class="mt-3 space-y-1 text-sm text-[var(--color-text)]">
				<li class="flex items-center gap-2"><Trash2 class="h-3.5 w-3.5 text-[var(--color-danger)]" />{$t('All vaults ({n})', { n: $vaults.length })}</li>
				<li class="flex items-center gap-2"><Trash2 class="h-3.5 w-3.5 text-[var(--color-danger)]" />{$t('All folders ({n})', { n: $folders.length })}</li>
				<li class="flex items-center gap-2"><Trash2 class="h-3.5 w-3.5 text-[var(--color-danger)]" />{$t('All notes ({n})', { n: $memoryObjects.length })}</li>
			</ul>
			<div class="mt-5 flex justify-end gap-2">
				<button onclick={cancelClear} class="k-btn k-btn-ghost" use:autofocus>{$t('Cancel')}</button>
				<button onclick={proceedToClearStep2} class="k-btn k-btn-danger">{$t('Continue')}</button>
			</div>
		</div>
	</div>
{/if}

<!-- Clear Data Confirmation Step 2 -->
{#if showClearConfirm2}
	<!-- svelte-ignore a11y_click_events_have_key_events (Escape and the keyboard: use:dialog on the panel) -->
	<div
		class="k-dialog-backdrop" out:fadeOut|global
		onclick={cancelClear}
		role="dialog"
		aria-modal="true"
		aria-labelledby="clear2-title"
		tabindex="-1"
	>
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div class="k-dialog p-5" use:dialog={{ onClose: cancelClear }} onclick={(e) => e.stopPropagation()} role="document">
			<h2 id="clear2-title" class="text-base font-semibold text-[var(--color-text)]">{$t('Final confirmation')}</h2>
			<p class="mt-2 text-sm text-[var(--color-text-muted)]">
				{@html $t.html("This can't be undone. Type <strong class=\"font-medium text-[var(--color-danger)]\">DELETE ALL</strong> to confirm.")}
			</p>
			<input
				type="text"
				bind:value={clearConfirmText}
				placeholder="DELETE ALL"
				aria-label={$t('Type DELETE ALL to confirm')}
				class="k-input mt-3"
				use:autofocus
				autocomplete="off"
				onkeydown={(e) => e.key === 'Enter' && clearConfirmText === 'DELETE ALL' && confirmClearData()}
			/>
			<div class="mt-5 flex justify-end gap-2">
				<button onclick={cancelClear} class="k-btn k-btn-ghost">{$t('Cancel')}</button>
				<button onclick={confirmClearData} disabled={clearConfirmText !== 'DELETE ALL' || isClearing} class="k-btn k-btn-danger">
					{#if isClearing}{@render spinner()}{/if}
					{$t('Delete everything')}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if showConflictModal}
	<GitConflictModal onClose={() => (showConflictModal = false)} />
{/if}

<style>
	/* ---- Settings page layout ---- */
	.settings-layout {
		display: flex;
		gap: 3rem;
	}

	/* Narrow screens: /settings is the section list, each section its own
	   page with a back link. Wide screens: sidebar + section. */
	.settings-layout.show-index .settings-content {
		display: none;
	}

	.settings-layout.show-index .settings-nav {
		display: flex;
		flex: 1;
		flex-direction: column;
	}

	.settings-index-title {
		margin-bottom: 0.75rem;
		font-size: 1.5rem;
		font-weight: 700;
		color: var(--color-text);
	}

	.settings-layout.show-index .settings-nav-link {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0.75rem 0.25rem;
		border-bottom: 1px solid var(--color-border);
		border-radius: 0;
		font-size: 0.9375rem;
		color: var(--color-text);
	}

	/* The index list has no "current" item; nothing is open yet. */
	.settings-layout.show-index .settings-nav-link[aria-current='page'] {
		background: none;
		font-weight: inherit;
	}

	.settings-back {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		margin: -0.5rem 0 1rem -0.25rem;
		font-size: 0.875rem;
		color: var(--color-text-muted);
		text-decoration: none;
	}

	.settings-nav :global(.settings-nav-chevron) {
		display: none;
		color: var(--color-text-faint);
	}

	.settings-layout.show-index .settings-nav :global(.settings-nav-chevron) {
		display: block;
	}

	.settings-nav {
		display: none;
	}

	/* Sticky section nav only when there's room beside the content column */
	@media (min-width: 1024px) {
		.settings-page {
			max-width: max(62rem, calc(var(--note-width) + 12rem));
		}

		.settings-nav,
		.settings-layout.show-index .settings-nav {
			position: sticky;
			top: 3rem;
			display: flex;
			flex: none;
			flex-direction: column;
			gap: 0.0625rem;
			width: 10rem;
			flex-shrink: 0;
			align-self: flex-start;
			padding-top: 0.25rem;
		}

		.settings-layout.show-index .settings-content {
			display: block;
		}

		.settings-layout.show-index .settings-nav-link {
			display: block;
			padding: 0.3125rem 0.625rem;
			border-bottom: none;
			border-radius: var(--radius-sm);
			font-size: 0.8125rem;
			color: var(--color-text-muted);
		}

		/* Wide screens show the first section, so it is current. */
		.settings-layout.show-index .settings-nav-link[aria-current='page'] {
			background: var(--color-active);
			color: var(--color-text);
			font-weight: 500;
		}

		.settings-layout.show-index .settings-nav :global(.settings-nav-chevron),
		.settings-index-title,
		.settings-back {
			display: none;
		}
	}

	.settings-nav-link {
		padding: 0.3125rem 0.625rem;
		border-radius: var(--radius-sm);
		font-size: 0.8125rem;
		color: var(--color-text-muted);
		text-decoration: none;
	}

	.settings-nav-link:hover {
		background: var(--color-hover);
		color: var(--color-text);
	}

	.settings-nav-link[aria-current='page'] {
		position: relative;
		background: var(--color-active);
		color: var(--color-text);
		font-weight: 500;
	}

	/* The same mark as the sidebar's selected row (app.css .k-mark). */
	.settings-layout:not(.show-index) .settings-nav-link[aria-current='page']::before {
		content: '';
		position: absolute;
		top: 50%;
		left: -0.5rem;
		width: 3px;
		height: 1rem;
		border-radius: 999px;
		background: var(--color-accent);
		translate: 0 -50%;
		animation: fadeIn var(--motion-fast) var(--ease-enter);
	}

	.settings-nav-link.danger {
		margin-top: 0.75rem;
	}

	/* ---- Colour themes ---- */
	.palette-options {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.375rem;
	}

	.palette-option {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.25rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.palette-option[aria-checked='true'] {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px var(--color-accent-soft);
		color: var(--color-text);
	}

	.palette-preview {
		display: flex;
		overflow: hidden;
		border-radius: var(--radius-sm);
	}

	.palette-preview .half {
		flex: 1;
		padding: 0.25rem 0;
		font-family: var(--font-editor);
		font-size: 0.8125rem;
		font-weight: 600;
		text-align: center;
	}

	.palette-preview .light {
		background: var(--p-light-bg);
		color: var(--p-light-text);
		box-shadow: inset 0 -3px 0 var(--p-light-ref);
	}

	.palette-preview .dark {
		background: var(--p-dark-bg);
		color: var(--p-dark-text);
		box-shadow: inset 0 -3px 0 var(--p-dark-ref);
	}

	/* ---- Editor font ---- */
	.font-options {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.5rem;
	}

	@media (min-width: 640px) {
		.font-options {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.font-option {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.25rem;
		padding: 0.75rem 0.875rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		text-align: left;
	}

	.font-option:hover {
		background: var(--color-hover);
	}

	.font-option[aria-checked='true'] {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 1px var(--color-accent);
	}

	.font-option-name {
		font-size: 1.0625rem;
		line-height: 1.3;
		color: var(--color-text);
	}

	.font-option-blurb {
		font-size: 0.75rem;
		line-height: 1.45;
		color: var(--color-text-muted);
	}

	.css-snippet {
		height: auto;
		min-height: 8rem;
		font-family: var(--font-mono);
		font-size: 0.75rem;
		line-height: 1.5;
		white-space: pre;
		tab-size: 2;
	}

	/* ---- Desktop app downloads ---- */
	.desktop-downloads {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.625rem;
		margin-top: 1rem;
	}

	@media (min-width: 640px) {
		.desktop-downloads {
			grid-template-columns: repeat(3, 1fr);
		}
	}

	.desktop-download {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.875rem 1rem;
		border: 1px solid var(--color-border);
		border-radius: 10px;
		color: inherit;
		transition:
			border-color var(--motion-fast) var(--ease-enter),
			background var(--motion-fast) var(--ease-enter);
	}

	.desktop-download:hover {
		border-color: var(--color-accent);
		background: var(--color-bg-secondary);
	}

	.desktop-download.recommended {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 3px var(--color-accent-soft);
	}

	.desktop-download-label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.9375rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.desktop-download-note {
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.desktop-download-action {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		margin-top: 0.5rem;
		font-size: 0.8125rem;
		font-weight: 500;
		color: var(--color-accent);
	}

	/* ---- Sections + rows ---- */
	:global(.set-section) {
		scroll-margin-top: 1.5rem;
		padding-top: 2.75rem;
	}

	:global(.set-section:first-of-type) {
		padding-top: 0;
	}

	:global(.set-section-title) {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.9375rem;
		font-weight: 600;
		color: var(--color-text);
	}

	:global(.set-section-desc) {
		margin-top: 0.125rem;
		font-size: 0.8125rem;
		color: var(--color-text-muted);
	}

	:global(.set-rows) {
		margin-top: 0.75rem;
		border-top: 1px solid var(--color-border);
	}

	:global(.set-row) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.625rem 1.5rem;
		padding: 0.875rem 0;
		border-bottom: 1px solid var(--color-border);
	}

	/* Follow-up rows that belong to the toggle above them */
	:global(.set-row-nested) {
		padding-left: 1rem;
	}

	label.set-row {
		cursor: pointer;
	}

	:global(.set-row-text) {
		flex: 1 1 16rem;
		min-width: 0;
	}

	:global(.set-row-label) {
		display: block;
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text);
	}

	:global(.set-row-help) {
		margin-top: 0.125rem;
		font-size: 0.75rem;
		line-height: 1.45;
		color: var(--color-text-muted);
	}

	/* Full-width stacked form inside the row list (sync/AI credentials) */
	:global(.set-block) {
		display: flex;
		flex-direction: column;
		gap: 0.875rem;
		padding: 1rem 0;
		border-bottom: 1px solid var(--color-border);
	}

	:global(.set-actions) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}

	:global(.set-select) {
		width: auto;
		max-width: 100%;
		min-width: 12rem;
		height: 2rem;
		font-size: 0.8125rem;
	}

	:global(.set-section code) {
		font-family: var(--font-mono);
		font-size: 0.9em;
	}

	/* Switches: .k-switch in app.css */

	/* The recommended sync path, as numbered steps */
	.sync-steps {
		margin: 0.5rem 0 0;
		padding-left: 1.25rem;
		list-style: decimal;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: var(--color-text-muted);
	}

	.sync-steps li + li {
		margin-top: 0.25rem;
	}

	/* A disclosure inside a block (not a row of its own) */
	.set-disclosure.set-disclosure-inline {
		border-bottom: 0;
	}

	.set-disclosure.set-disclosure-inline > summary {
		padding: 0.25rem 0;
		font-size: 0.8125rem;
		font-weight: 400;
		color: var(--color-text-muted);
	}

	/* ---- Docs disclosures ---- */
	.set-disclosure {
		border-bottom: 1px solid var(--color-border);
	}

	.set-disclosure > summary {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.75rem 0;
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text);
		cursor: pointer;
		list-style: none;
	}

	.set-disclosure > summary::-webkit-details-marker {
		display: none;
	}

	.set-disclosure > summary:hover {
		color: var(--color-accent);
	}

	.set-disclosure :global(.disclosure-chevron) {
		transition: transform var(--motion-fast) var(--ease-enter);
	}

	.set-disclosure[open] :global(.disclosure-chevron) {
		transform: rotate(180deg);
	}

	.docs-content {
		color: var(--color-text);
		line-height: 1.6;
	}

	.docs-content h4 {
		font-weight: 600;
		margin-top: 1.25rem;
		margin-bottom: 0.5rem;
		color: var(--color-text);
	}

	.docs-content h4:first-child {
		margin-top: 0;
	}

	.docs-content p {
		margin-bottom: 0.75rem;
		color: var(--color-text-muted);
	}

	.docs-content ul,
	.docs-content ol {
		margin-bottom: 0.75rem;
		padding-left: 1.25rem;
		color: var(--color-text-muted);
	}

	.docs-content ul {
		list-style: disc;
	}

	.docs-content ol {
		list-style: decimal;
	}

	.docs-content li {
		margin-bottom: 0.375rem;
	}

	.docs-content :global(a) {
		color: var(--color-accent);
	}

	.docs-content :global(a:hover) {
		text-decoration: underline;
	}

	.docs-content :global(code) {
		background: var(--color-hover);
		padding: 0.125rem 0.375rem;
		border-radius: 0.25rem;
		font-size: 0.85em;
	}

	/* Accent colour picker: one dot per colour, in the current theme's shade */
	.accent-swatches {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}

	.accent-swatch {
		--swatch: var(--swatch-light);
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 9999px;
		background: var(--swatch);
		border: 2px solid var(--color-bg);
		box-shadow: 0 0 0 1px var(--color-border);
		cursor: pointer;
		transition: transform var(--motion-fast) var(--ease-enter), box-shadow var(--motion-fast) var(--ease-enter);
	}

	:global(:root.dark) .accent-swatch {
		--swatch: var(--swatch-dark);
	}

	@media (prefers-color-scheme: dark) {
		:global(:root:not(.light)) .accent-swatch {
			--swatch: var(--swatch-dark);
		}
	}

	.accent-swatch:hover {
		transform: scale(1.1);
	}

	.accent-swatch[aria-checked='true'] {
		box-shadow: 0 0 0 2px var(--swatch);
	}

	.accent-swatch:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 3px;
	}
</style>
