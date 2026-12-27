// ==UserScript==
// @name         TwitchAdSolutions (video-swap-new)
// @namespace    https://github.com/xBandaku/TwitchAdSolutions
// @version      1.112
// @updateURL    https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new.user.js
// @downloadURL  https://raw.githubusercontent.com/xBandaku/TwitchAdSolutions/master/video-swap-new/video-swap-new.user.js
// @description  Multiple solutions for blocking Twitch ads (video-swap-new)
// @author       pixeltris (original), ryanbr (fork)
// @match        https://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    // Skip injection in nested frames that aren't legitimate Twitch embed contexts.
    // Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics,
    // ad SDK, etc.) and userscript managers / uBO inject into all matching ones. Each
    // becomes a racing instance that fights for player control. Only the top frame
    // hosts the player on twitch.tv/CHANNEL; nested auxiliary frames are noise.
    // Allow-list for nested-frame injection: Twitch's three documented embed contexts
    // (https://dev.twitch.tv/docs/embed/video-and-clips/) — preserves Twitch streams
    // embedded on third-party sites where the script runs in an iframe whose parent
    // is on a different origin.
    // Use window.frameElement to detect nested frames — null on top frame, the iframe
    // element on a same-origin nested frame, throws on a cross-origin nested frame.
    // More reliable than 'window !== window.top' because Tampermonkey wraps window in a
    // proxy where the strict comparison can return true even on the top frame.
    let _isNested = false;
    try { _isNested = window.frameElement !== null; } catch (_e) { _isNested = true; }
    if (_isNested) {
        const _host = document.location.hostname;
        const _isEmbedContext = _host === 'player.twitch.tv' || _host === 'embed.twitch.tv' || document.location.pathname.startsWith('/embed/');
        if (!_isEmbedContext) {
            console.log('[AD DEBUG] video-swap-new skipped — nested frame on ' + _host + document.location.pathname + ' (not a Twitch embed). If you see this on twitch.tv/CHANNEL top frame, please report.');
            return;
        }
    }
    // Skip injection on the Twitch clip editor — clips.twitch.tv host or /<channel>/clip/<slug> path.
    // Our fetch/Worker hooks and buffer monitor are aimed at the live channel player; on the
    // clip editor's seekable preview they have no ads to act on and have caused the preview
    // to freeze when the user drags the trim range. (Sync'd with TTV-AB v6.4.9.)
    {
        const _clipHost = document.location.hostname;
        const _clipPath = document.location.pathname || '';
        if (_clipHost === 'clips.twitch.tv' || /^\/[^/]+\/clip\/[^/]+/.test(_clipPath)) {
            console.log('[AD DEBUG] video-swap-new skipped — clip editor page (' + _clipHost + _clipPath + ').');
            return;
        }
    }
    'use strict';
    const ourTwitchAdSolutionsVersion = 80;// Used to prevent conflicts with outdated versions of the scripts
    const TAS_INSTALL_METHOD = 'userscript';
    console.log('[AD DEBUG] TwitchAdSolutions video-swap-new v' + ourTwitchAdSolutionsVersion + ' loading');
    if (typeof window.twitchAdSolutionsVersion !== 'undefined') {
        console.log('[AD DEBUG] CONFLICT: video-swap-new v' + ourTwitchAdSolutionsVersion + ' skipped — another script already active (v' + window.twitchAdSolutionsVersion + '). Remove duplicate scripts.');
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        // Options / globals
        // 'embed' moved to end — field-observed Twitch returns GQL 'server error' for
        // streamPlaybackAccessToken on embed when requested from twitch.tv origin.
        scope.OPT_BACKUP_PLAYER_TYPES = [ 'popout', 'mobile_web', 'site', 'channel_home_live', 'dashboard', 'embed' ];
        scope.OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = 'popout';
        // 'twitch-stitched' catches the twitch-stitched-* DATERANGE class family
        // (-ad, -mid, -pod, etc.) without requiring an exact -ad suffix. Twitch-
        // prefixed so we don't re-introduce the PR #120 false-positive from bare
        // 'stitched' substring match.
        scope.AD_SIGNIFIERS = ['stitched-ad', 'EXT-X-CUE-OUT', 'twitch-stitched'];
        // Confirmed session/source metadata, never ad markers — filter from candidate log.
        // These metadata classes appear on clean playlists; excluding them avoids a false
        // positive if Twitch reorders CLASS before ID.
        scope.KNOWN_NON_AD_SIGNIFIERS = ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'];
        scope.AD_SEGMENT_URL_PATTERNS = ['/adsquared/', '/_404/', '/processing'];
        // Precompiled regexes shared across the stripAdSegments hot path. Declared
        // here (serialized into the worker blob with declareOptions) so literals
        // inside the per-line strip loop don't recompile on every iteration.
        scope.TWITCH_AD_URL_REWRITE_REGEX = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.URI_ATTRIBUTE_REGEX = /URI="([^"]+)"/;
        scope.LIVE_SIGNIFIER = ',live';
        scope.CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        // These are only really for Worker scope...
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        scope.ActiveStreamInfo = null;
        scope.MasterRequestSequence = 0;
        scope.StreamSessionSequence = 0;
        // Need this in both scopes. Window scope needs to update this to worker scope.
        scope.gql_device_id = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.ReloadCooldownSeconds = 30;// Minimum seconds between reloads — breaks CSAI cascades triggered by reload
        scope.EarlyReloadPollThreshold = 5;// All-stripped polls before early reload (~2s each, so 5 = ~10s; 0 = disable)
        scope.PinBackupPlayerType = false;// If true, remember which backup player type worked and try it first on next ad break
        scope.StreamInfoMaxAgeMs = 30 * 60 * 1000;
    }
    function createStreamInfo(channelName, usherParams) {
        return {
            ChannelName: channelName,
            SessionId: ++StreamSessionSequence,
            PlaylistRequestSequence: 0,
            LastPlaylistRequest: new Map(),
            LastProcessedPlaylist: new Map(),
            ProcessingQueue: Promise.resolve(),
            LastSeenAt: Date.now(),
            UsherParams: usherParams,
            Urls: new Map(),
            RequestedAds: new Set(),
            Encodings: null,
            BackupQuality: 'unknown',
            BackupEncodings: null,
            BackupVariantUrls: new Set(),
            BackupEncodingsStatus: new Map(),
            BackupEncodingsPlayerTypeIndex: -1,
            BackupSearchStartedAt: 0,
            PinnedBackupPlayerType: null,
            HasCheckedUnknownTags: false,
            HasConfirmedAdAttrs: false,
            HasLoggedAdAttributes: false,
            HasLoggedUnknownSignifiers: false,
            IsMovingOffBackupEncodings: false,
            IsMidroll: false,
            IsStrippingAdSegments: false,
            NumStrippedAdSegments: 0,
            RecoverySegments: [],
            RecoveryM3U8: null,
            RecoveryStartSeq: undefined,
            RecoverySegmentsAt: 0,// When RecoverySegments was last filled; a cache older than 30s is not replayed
            CleanPlaylistCount: 0,
            LastCandidateCleanAt: 0,
            LastCleanSequence: null,
            LastCleanSignature: null,
            HasAdvancedCleanPlaylist: false,
            PendingAdEndAt: 0,// Timestamp of first clean backup-poll seen this break — drives the bounce-tolerant max-wait escalation gate (TTV-AB v6.6.7 #1/#4)
            AdEndBounceCount: 0,// Count of ad-marker bounces while PendingAdEndAt is alive — telemetry only
            ConsecutiveZeroStripBreaks: 0,
            UseFallbackStream: false,
            LastCleanNativeM3U8: null,
            LastCleanNativePlaylistAt: 0,
            // Early reload + cooldown
            ConsecutiveAllStrippedPolls: 0,
            EarlyReloadTriggered: false,
            LastPlayerReload: 0,
            ReloadTimestamps: [],
            // Detection diagnostics
            LoggedOfflineTransition: false,
            ConsecutiveTokenFetchFailures: 0,
            LoggedTokenFailureStreak: false,
        };
    }
    function maskAsNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
    }
    function pruneStreamInfos() {
        const now = Date.now();
        // A paused player can resume its existing variant without fetching a master.
        // Keep the most recently seen stream even when idle; older channels still expire.
        let newestStream = null;
        for (const channelName in StreamInfos) {
            const candidate = StreamInfos[channelName];
            if (candidate && candidate.LastSeenAt && (!newestStream || candidate.LastSeenAt >= newestStream.LastSeenAt)) {
                newestStream = candidate;
            }
        }
        for (const channelName in StreamInfos) {
            const streamInfo = StreamInfos[channelName];
            if (!streamInfo || !streamInfo.LastSeenAt || (streamInfo !== newestStream && (now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs)) {
                if (streamInfo && streamInfo.Urls) {
                    streamInfo.Urls.forEach((_, url) => { delete StreamInfosByUrl[url]; });
                }
                // setStreamInfoUrls also indexes backup and audio-only URLs that never enter Urls.
                for (const url in StreamInfosByUrl) {
                    if (StreamInfosByUrl[url] === streamInfo) delete StreamInfosByUrl[url];
                }
                delete StreamInfos[channelName];
            }
        }
    }
    const loggedCsaiTypes = new Set();
    let twitchPlayerAndState = null;
    let localStorageHookFailed = false;
    let lastReloadTimestamp = 0;
    let reloadTimestamps = [];
    let EscalatedFromCooldown = null;// tracks pre-escalation value so we can revert when the burst subsides
    const twitchWorkers = [];
    const workerStringConflicts = [
        'twitch',
        'isVariantA'// TwitchNoSub
    ];
    const workerStringAllow = [];
    const workerStringReinsert = [
        'isVariantA',// TwitchNoSub (prior to (0.9))
        'besuper/',// TwitchNoSub (0.9)
        '${patch_url}'// TwitchNoSub (0.9.1)
    ];
    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringConflicts.some((x) => workerString.includes(x)) && !workerStringAllow.some((x) => workerString.includes(x))) {
                if (parent !== null) {
                    // Foreign extension may have frozen Worker.prototype; per-link try-catch.
                    try { Object.setPrototypeOf(parent, Object.getPrototypeOf(proto)); } catch {}
                }
            } else {
                if (root === null) {
                    root = proto;
                }
                parent = proto;
            }
            proto = Object.getPrototypeOf(proto);
        }
        return root;
    }
    function getWorkersForReinsert(worker) {
        const result = [];
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringReinsert.some((x) => workerString.includes(x))) {
                result.push(proto);
            } else {
            }
            proto = Object.getPrototypeOf(proto);
        }
        return result;
    }
    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            // Per-link try-catch: foreign-frozen entry shouldn't abort the chain.
            try { Object.setPrototypeOf(reinsert[i], parent); } catch {}
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        const workerString = worker.toString();
        const hasConflict = workerStringConflicts.some((x) => workerString.includes(x));
        const hasAllow = workerStringAllow.some((x) => workerString.includes(x));
        const hasReinsert = workerStringReinsert.some((x) => workerString.includes(x));
        if (hasConflict && !hasAllow && !hasReinsert) {
            console.log('[AD DEBUG] Worker rejected — conflict string found: ' + workerStringConflicts.filter((x) => workerString.includes(x)).join(', '));
        }
        return !hasConflict || hasAllow || hasReinsert;
    }
    let injectedBlobUrl = null;
    let originalRevokeObjectURL = null;
    function hookWindowWorker() {
        hookWindowWorker.workers ||= new WeakMap();
        // Prevent Twitch from revoking our injected worker blob URL
        if (!URL.revokeObjectURL.__tasMasked) {
            originalRevokeObjectURL = URL.revokeObjectURL;
            URL.revokeObjectURL = maskAsNative(function(url) {
                if (url === injectedBlobUrl) return;
                if (getWasmWorkerJs.cache) delete getWasmWorkerJs.cache[url];
                return originalRevokeObjectURL.call(this, url);
            }, 'revokeObjectURL');
            URL.revokeObjectURL.__tasMasked = true;
        }
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends (getCleanWorker(window.Worker) || window.Worker) {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Non-Twitch worker skipped: ' + twitchBlobUrl);
                    return;
                }
                // Pre-check: verify we can fetch the worker JS before injecting
                let prefetchedWorkerJs = null;
                try { prefetchedWorkerJs = getWasmWorkerJs(twitchBlobUrl); } catch {}
                if (!prefetchedWorkerJs) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Failed to fetch worker JS — falling back to unmodified worker');
                    return;
                }
                // Blob already carries our hooks: re-injecting would install
                // hookWorkerFetch twice and double-process every m3u8 response.
                // Reuse it as-is, but still register below so its messages are heard.
                const alreadyHooked = prefetchedWorkerJs.includes('hookWorkerFetch');
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${hasAdTags.toString()}
                    ${getMatchedAdSignifiers.toString()}
                    ${getLiveResumeMs.toString()}
                    ${getLiveMarkerAdOver.toString()}
                    ${hasOnlyLeftoverAdMarkers.toString()}
                    ${backupHasAds.toString()}
                    ${videoCodecFamily.toString()}
                    ${stripAdSegments.toString()}
                    ${hlsByteRange.toString()}
                    ${getHlsSegments.toString()}
                    ${adSegmentKey.toString()}
                    ${hasCachedAdSegment.toString()}
                    ${getInlineAdSegmentKey.toString()}
                    ${resolvePlaylistUrls.toString()}
                    ${processM3U8.toString()}
                    ${processStreamPlaylist.toString()}
                    ${postStreamMessage.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${reportTASRequest.toString()}
                    ${observeTASFetch.toString()}
                    ${readTASPlaylist.toString()}
                    ${fetchOptionalPlaylist.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${setStreamInfoUrls.toString()}
                    ${onFoundAd.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${updateAdblockBannerForStream.toString()}
                    ${pruneStreamInfos.toString()}
                    ${createStreamInfo.toString()}
                    const workerString = getWasmWorkerJs(${JSON.stringify(String(twitchBlobUrl))});
                    declareOptions(self);
                    if (!self.__tasPruneInterval) {
                        self.__tasPruneInterval = setInterval(pruneStreamInfos, 5 * 60 * 1000);
                    }
                    ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};
                    ReloadCooldownSeconds = ${ReloadCooldownSeconds};
                    EarlyReloadPollThreshold = ${EarlyReloadPollThreshold};
                    PinBackupPlayerType = ${PinBackupPlayerType};
                    OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = ${JSON.stringify(OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE)};
                    gql_device_id = ${gql_device_id ? JSON.stringify(gql_device_id) : null};
                    AuthorizationHeader = ${AuthorizationHeader ? JSON.stringify(AuthorizationHeader) : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? JSON.stringify(ClientIntegrityHeader) : null};
                    self.addEventListener('message', function(e) {
                        if (!e.data?.key) return;
                        if (e.data.key == 'UboUpdateDeviceId') {
                            gql_device_id = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject, timeoutId } = pendingFetchRequests.get(responseData.id);
                                clearTimeout(timeoutId);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    // Create a Response object from the response data.
                                    // Response constructor only takes status/statusText/headers — url/redirected/type
                                    // must be defined on the instance. IVS WASM validates these (Spade/tracking
                                    // requests) and throws NetworkError if they're missing — TTV-AB v6.3.5 fix.
                                    let response;
                                    try {
                                        const body = [204, 205, 304].includes(responseData.status) ? null : responseData.body;
                                        response = new Response(body, {
                                            status: responseData.status,
                                            statusText: responseData.statusText,
                                            headers: responseData.headers
                                        });
                                    } catch (error) {
                                        reject(error);
                                        return;
                                    }
                                    try {
                                        Object.defineProperty(response, 'url', { value: responseData.url || '', configurable: true });
                                        Object.defineProperty(response, 'redirected', { value: !!responseData.redirected, configurable: true });
                                        Object.defineProperty(response, 'type', { value: responseData.type || 'basic', configurable: true });
                                    } catch {}
                                    resolve(response);
                                }
                            }
                        } else if (e.data.key == 'SimulateAds') {
                            SimulatedAdsDepth = e.data.value;
                            console.log('SimulatedAdsDepth: ' + SimulatedAdsDepth);
                        } else if (e.data.key == 'AllSegmentsAreAdSegments') {
                            AllSegmentsAreAdSegments = !AllSegmentsAreAdSegments;
                            console.log('AllSegmentsAreAdSegments: ' + AllSegmentsAreAdSegments);
                        }
                    });
                    hookWorkerFetch();
                    postMessage({ key: 'TASWorkerReady', value: 1 });
                    // Guard the eval — malformed workerString shouldn't silently break
                    // Twitch's player logic without a diagnostic.
                    try { eval(workerString); } catch (e) { console.error('[AD DEBUG] Worker eval failed — Twitch player logic not loaded:', e); }
                `
                if (alreadyHooked) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Worker already hooked — reusing without re-injection');
                } else {
                    console.log('[AD DEBUG] Worker intercepted — injecting ad-block hooks');
                    // Revoke previous blob URL to prevent memory accumulation across worker replacements
                    if (injectedBlobUrl && originalRevokeObjectURL) {
                        try { originalRevokeObjectURL.call(URL, injectedBlobUrl); } catch {}
                    }
                    injectedBlobUrl = URL.createObjectURL(new Blob([newBlobStr]));
                    super(injectedBlobUrl, options);
                }
                twitchWorkers.length = 0;
                twitchWorkers.push(this);
                hookWindowWorker.workers.set(this, 'intercepted');
                const latestStreamSessionByChannel = Object.create(null);
                this.addEventListener('message', (e) => {
                    if (!e.data?.key) return;
                    if (acceptTASWorkerReady(this, e.data)) return;
                    if (!isCurrentStreamMessage(this, e.data)) return;
                    if (!acceptStreamSession(e.data, latestStreamSessionByChannel)) return;
                    if (e.data.key === 'TASDiagnostic' && twitchWorkers.includes(this)) recordTASDiagnostic(e.data);
                    if (e.data.key == 'UboUpdateAdBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key == 'UboReloadPlayer') {
                        reloadTwitchPlayer(false, e.data.kind);
                    } else if (e.data.key == 'UboPauseResumePlayer') {
                        reloadTwitchPlayer(true);
                    }
                });
                this.addEventListener('message', async event => {
                    if (!event.data?.key) return;
                    if (!twitchWorkers.includes(this)) return;
                    if (event.data.key == 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest, this);
                        if (!twitchWorkers.includes(this)) return;
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
                // Worker crash recovery — IVS WASM worker can fire RuntimeError
                // (e.g. "index out of bounds") and die. A single crash fires multiple
                // error events; dedupe via a local flag. On first error, trigger a
                // player reload — Twitch re-spawns the worker as part of the new
                // player instance, and existing reload cooldown prevents restart loops.
                let crashed = false;
                this.addEventListener('error', (e) => {
                    if (crashed || !twitchWorkers.includes(this)) return;
                    crashed = true;
                    console.log('[AD DEBUG] IVS WASM worker crashed: ' + ((e && e.message) || 'unknown error') + ' — triggering player reload to recover');
                    try { reloadTwitchPlayer(false); } catch (err) {
                        console.log('[AD DEBUG] Worker crash recovery failed: ' + err.message);
                    }
                });
            }
        }
        let workerInstance = reinsertWorkers(newWorker, reinsert);
        Object.defineProperty(window, 'Worker', {
            get: function() {
                return workerInstance;
            },
            set: function(value) {
                if (isValidWorker(value)) {
                    workerInstance = value;
                } else {
                    console.log('Attempt to set twitch worker denied');
                }
            }
        });
    }
    function getPlaybackChannelName(playerAndState) {
        const url = new URL(window.location.href);
        if (url.hostname === 'player.twitch.tv') return url.searchParams.get('channel')?.toLowerCase();
        if (/^\/drops(?:\/|$)/.test(url.pathname)) {
            const current = playerAndState ?? getPlayerAndState();
            if (current?.state?.props?.content?.type !== 'live') return null;
            return current.player?.core?.state?.path?.match(/\/api\/(?:v2\/)?channel\/hls\/([^/?#]+)\.m3u8(?:[?#]|$)/i)?.[1]?.toLowerCase();
        }
        return url.pathname.split('/')[1]?.toLowerCase();
    }
    function isCurrentStreamMessage(worker, message) {
        if (!twitchWorkers.includes(worker)) return false;
        if (!message?.channelName) return true;
        return getPlaybackChannelName() === message.channelName.toLowerCase();
    }
    function acceptStreamSession(message, latestByChannel) {
        if (!message?.sessionId) return true;
        const channel = message.channelName || '';
        const latest = latestByChannel[channel] || 0;
        if (message.sessionId < latest) return false;
        latestByChannel[channel] = message.sessionId;
        return true;
    }
    function getWasmWorkerJs(twitchBlobUrl) {
        if (!getWasmWorkerJs.cache) {
            getWasmWorkerJs.cache = Object.create(null);
        }
        if (getWasmWorkerJs.cache[twitchBlobUrl]) {
            return getWasmWorkerJs.cache[twitchBlobUrl];
        }
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        const text = req.responseText;
        const keys = Object.keys(getWasmWorkerJs.cache);
        if (keys.length >= 8) delete getWasmWorkerJs.cache[keys[0]];
        getWasmWorkerJs.cache[twitchBlobUrl] = text;
        return text;
    }
    function setStreamInfoUrls(streamInfo, encodingsM3u8) {
        const lines = encodingsM3u8.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            // v2 API variant URLs are raw CDN URLs without '.m3u8' in the path.
            // Accept absolute URLs (containing '://') alongside '.m3u8' URLs.
            const trimmed = lines[i]?.trim();
            if (trimmed && !trimmed.startsWith('#') && (trimmed.includes('.m3u8') || trimmed.includes('://'))) {
                StreamInfosByUrl[lines[i].trimEnd()] = streamInfo;
            }
            const nextLine = lines[i + 1]?.trim();
            if (lines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(lines[i]);
                const resolution = attributes['RESOLUTION'];
                if (resolution) {
                    const resolutionInfo = {
                        Resolution: resolution,
                        FrameRate: attributes['FRAME-RATE'],
                        Url: lines[i + 1]
                    };
                    streamInfo.Urls.set(lines[i + 1].trimEnd(), resolutionInfo);
                }
            }
        }
    }
    function updateAdblockBannerForStream(streamInfo) {
        const isShowingAd = !!streamInfo.BackupEncodings;
        if (!isShowingAd && (streamInfo.IsStrippingAdSegments || streamInfo.NumStrippedAdSegments > 0)) {
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
        }
        postStreamMessage(streamInfo, {
            key: 'UboUpdateAdBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: isShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            backupQuality: streamInfo.BackupQuality,
            activeBackupPlayerType: streamInfo.BackupEncodingsPlayerTypeIndex >= 0 ? OPT_BACKUP_PLAYER_TYPES[streamInfo.BackupEncodingsPlayerTypeIndex] : null
        });
    }
    async function onFoundAd(streamInfo, textStr, reloadPlayer, realFetch, url, resolutionInfo, signal) {
        let result = textStr;
        streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
        // Track high-confidence ad markers to distinguish real ads from false-positive signifier matches.
        // These attributes are present on every real Twitch ad and absent from anything that could
        // false-positive (e.g. metadata containing the word 'stitched').
        if (!streamInfo.HasConfirmedAdAttrs) {
            streamInfo.HasConfirmedAdAttrs = textStr.includes('X-TV-TWITCH-AD-AD-SESSION-ID') || textStr.includes('X-TV-TWITCH-AD-RADS-TOKEN');
        }
        const playerTypes = [...OPT_BACKUP_PLAYER_TYPES];
        // Try pinned backup player type first if available
        if (PinBackupPlayerType && streamInfo.PinnedBackupPlayerType) {
            const pinnedIndex = playerTypes.indexOf(streamInfo.PinnedBackupPlayerType);
            if (pinnedIndex > 0) {
                playerTypes.splice(pinnedIndex, 1);
                playerTypes.unshift(streamInfo.PinnedBackupPlayerType);
            }
        }
        let endedBackup = null;
        let sawPlayableBackup = false;
        if (streamInfo.BackupEncodings && !streamInfo.BackupVariantUrls?.has(url)) {
            const streamM3u8Url = getStreamUrlForResolution(streamInfo.BackupEncodings, resolutionInfo);
            const cachedPlaylist = await fetchOptionalPlaylist('media', realFetch, streamM3u8Url, signal);
            if (cachedPlaylist?.status === 200) {
                const cachedText = resolvePlaylistUrls(cachedPlaylist.text, cachedPlaylist.url);
                if (cachedText.includes('#EXT-X-ENDLIST')) {
                    endedBackup = cachedText;
                } else {
                    // A backup opened during a break can turn to ads itself. Serving it on froze the player until the next reload.
                    if (!backupHasAds(cachedText)) return cachedText;
                    result = cachedText;
                }
            }
        }
        if (streamInfo.BackupEncodingsStatus.size >= playerTypes.length) {
            // Long breaks outlast one round of types, and a new session can be clean where an earlier one was not.
            if (Date.now() - streamInfo.BackupSearchStartedAt < 10000) return endedBackup ?? result;
            streamInfo.BackupEncodingsStatus.clear();
        }
        const backupSearchStart = Date.now();
        streamInfo.BackupSearchStartedAt = backupSearchStart;
        const hadBackup = !!streamInfo.BackupEncodings;
        let backupPlayerTypeInfo = '';
        for (let i = 0; i < playerTypes.length; i++) {
            const playerType = playerTypes[i];
            if (!streamInfo.BackupEncodingsStatus.has(playerType)) {
                try {
                    signal?.throwIfAborted();
                    postMessage({ key: 'TASDiagnostic', event: 'backup-attempt', playerType });
                    const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, playerType);
                    signal?.throwIfAborted();
                    if (accessTokenResponse != null && accessTokenResponse.status !== 200) {
                        let errorBody = '';
                        try { errorBody = ' — ' + (await accessTokenResponse.text()).substring(0, 200); } catch {}
                        console.log('[AD DEBUG] Access token HTTP ' + accessTokenResponse.status + ' for ' + playerType + (accessTokenResponse.status === 403 ? ' (integrity: ' + (ClientIntegrityHeader ? 'present' : 'missing') + ')' : '') + errorBody);
                        streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                        if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                            streamInfo.LoggedTokenFailureStreak = true;
                            console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                        }
                    }
                    if (accessTokenResponse != null && accessTokenResponse.status === 200) {
                        const accessToken = await accessTokenResponse.json();
                        // Twitch returns streamPlaybackAccessToken in two observed shapes:
                        //   { data: { streamPlaybackAccessToken: {...} } } (most player types)
                        //   { streamPlaybackAccessToken: {...} } (flatter, observed for 'embed')
                        // Accept either. Field-observed silently dropping embed backup otherwise.
                        const spat = accessToken?.data?.streamPlaybackAccessToken || accessToken?.streamPlaybackAccessToken;
                        if (!spat) {
                            const errInfo = accessToken?.errors ? ' errors: ' + JSON.stringify(accessToken.errors).substring(0, 300) : '';
                            console.log('[AD DEBUG] GQL response missing streamPlaybackAccessToken for ' + playerType + '. Response keys: ' + JSON.stringify(Object.keys(accessToken || {})) + errInfo);
                            streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                            if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                streamInfo.LoggedTokenFailureStreak = true;
                                console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                            }
                            continue;
                        }
                        const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                        urlInfo.searchParams.set('sig', spat.signature);
                        urlInfo.searchParams.set('token', spat.value);
                        // The page's play_session_id ties a backup to the page's session and its ad decision, so every backup gets its
                        // own. Only replaced when the page sent one. From ryanbr 68.5.137/140 (idea: TTV-AB 36.0.0).
                        if (urlInfo.searchParams.has('play_session_id')) {
                            urlInfo.searchParams.set('play_session_id', Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''));
                        }
                        const backupMaster = await fetchOptionalPlaylist('master', realFetch, urlInfo.href, signal);
                        if (backupMaster && backupMaster.status !== 200) {
                            console.log('[AD DEBUG] Usher HTTP ' + backupMaster.status + ' for ' + playerType);
                        }
                        if (backupMaster?.status === 200) {
                            streamInfo.ConsecutiveTokenFetchFailures = 0;
                            streamInfo.LoggedTokenFailureStreak = false;
                            let encodingsM3u8 = resolvePlaylistUrls(backupMaster.text, backupMaster.url);
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, resolutionInfo);
                            const backupMedia = await fetchOptionalPlaylist('media', realFetch, streamM3u8Url, signal);
                            // An ended backup tells the player that the broadcast is over (ViolaTV 1.5.1), so it is only used
                            // when no other type plays either.
                            if (backupMedia?.status === 200 && backupMedia.text.includes('#EXT-X-ENDLIST')) {
                                endedBackup ||= resolvePlaylistUrls(backupMedia.text, backupMedia.url);
                            } else if (backupMedia?.status === 200) {
                                sawPlayableBackup = true;
                                const backTextStr = resolvePlaylistUrls(backupMedia.text, backupMedia.url);
                                if ((!backupHasAds(backTextStr) && (SimulatedAdsDepth == 0 || i >= SimulatedAdsDepth - 1)) || (i >= playerTypes.length - 1 && !hadBackup)) {
                                    result = backTextStr;
                                    backupPlayerTypeInfo = ' (' + playerType + ')';
                                    streamInfo.BackupEncodingsStatus.set(playerType, 1);
                                    streamInfo.BackupEncodingsPlayerTypeIndex = i;
                                    if (PinBackupPlayerType) {
                                        streamInfo.PinnedBackupPlayerType = playerType;
                                    }
                                    const backupLines = encodingsM3u8.split(/\r?\n/);
                                    const backupVariants = new Map();
                                    for (let j = 0; j < backupLines.length - 1; j++) {
                                        if (!backupLines[j].startsWith('#EXT-X-STREAM-INF:')) continue;
                                        const variantUrl = backupLines[j + 1].trim();
                                        if (variantUrl && !variantUrl.startsWith('#') && !backupVariants.has(variantUrl)) {
                                            backupVariants.set(variantUrl, parseAttributes(backupLines[j]));
                                        }
                                    }
                                    if (streamInfo.Encodings != null) {
                                        // Low resolution streams will reduce the number of resolutions in the UI. To fix this we merge the low res URLs into the main m3u8
                                        const normalEncodingsM3u8 = streamInfo.Encodings;
                                        const normalLines = normalEncodingsM3u8.split(/\r?\n/);
                                        for (let j = 0; j < normalLines.length - 1; j++) {
                                            if (normalLines[j].startsWith('#EXT-X-STREAM-INF')) {
                                                const resSettings = parseAttributes(normalLines[j].substring(normalLines[j].indexOf(':') + 1));
                                                const mainResolutionInfo = streamInfo.Urls.get(normalLines[j + 1].trimEnd());
                                                // Variants without RESOLUTION (audio_only) aren't in Urls and have nothing to merge.
                                                if (!mainResolutionInfo) continue;
                                                const lowResUrl = getStreamUrlForResolution(encodingsM3u8, mainResolutionInfo);
                                                const lowResSettings = backupVariants.get(lowResUrl);
                                                if (!lowResSettings) continue;
                                                const codecsKey = 'CODECS';
                                                const mainFamily = videoCodecFamily(resSettings[codecsKey]);
                                                const backupFamily = videoCodecFamily(lowResSettings[codecsKey]);
                                                if ((mainFamily === 'hevc' || mainFamily === 'av1') && backupFamily !== 'unknown' && backupFamily !== mainFamily) {
                                                    console.log('swap ' + resSettings[codecsKey] + ' to ' + lowResSettings[codecsKey]);
                                                    normalLines[j] = normalLines[j].replace(/CODECS="[^"]+"/, `CODECS="${lowResSettings[codecsKey]}"`);
                                                    console.log(normalLines[j]);
                                                }
                                                normalLines[j + 1] = lowResUrl + ' '.repeat(j + 1);// The stream doesn't load unless each url line is unique
                                            }
                                        }
                                        encodingsM3u8 = normalLines.join('\n');
                                    }
                                    streamInfo.BackupEncodings = encodingsM3u8;
                                    streamInfo.BackupVariantUrls = new Set(backupVariants.keys());
                                    const backupQuality = backupVariants.get(streamM3u8Url)?.RESOLUTION || 'unknown';
                                    streamInfo.BackupQuality = backupQuality;
                                    postMessage({ key: 'TASDiagnostic', event: 'backup-selected', playerType, quality: backupQuality, durationMs: Date.now() - backupSearchStart });
                                    setStreamInfoUrls(streamInfo, encodingsM3u8);
                                }
                            }
                        }
                    }
                } catch (err) {
                    signal?.throwIfAborted();
                    console.error(err);
                }
                if (streamInfo.BackupEncodingsStatus.get(playerType) === 1) {
                    break;
                } else {
                    streamInfo.BackupEncodingsStatus.set(playerType, 0);
                }
            }
        }
        if (endedBackup && !sawPlayableBackup) {
            console.log('[AD DEBUG] Every backup has ended or is gone — passing the end of the stream to the player');
            result = endedBackup;
        }
        if (hadBackup && !backupPlayerTypeInfo) return result;
        console.log('Found ads, switch to backup' + backupPlayerTypeInfo + ' in ' + (Date.now() - backupSearchStart) + 'ms — signifiers: ' + getMatchedAdSignifiers(textStr).join(', '));
        if (reloadPlayer) {
            postStreamMessage(streamInfo, {key: ReloadPlayerAfterAd ? 'UboReloadPlayer' : 'UboPauseResumePlayer'});
        }
        updateAdblockBannerForStream(streamInfo);
        return result;
    }
    function hasAdTags(textStr) {
        return AD_SIGNIFIERS.some((s) => s && textStr.includes(s));
    }
    function getMatchedAdSignifiers(textStr) {
        return AD_SIGNIFIERS.filter((s) => textStr.includes(s));
    }
    function getLiveResumeMs(textStr) {
        let lastAdStartMs = 0;
        const liveStarts = [];
        for (const line of textStr.split('\n')) {
            if (!line.startsWith('#EXT-X-DATERANGE')) continue;
            const startMatch = line.match(/START-DATE="([^"]+)"/);
            const startMs = startMatch ? Date.parse(startMatch[1]) : NaN;
            if (!Number.isFinite(startMs)) continue;
            if (line.includes('CLASS="twitch-stream-source"')) {
                if (line.includes('STREAM-SOURCE="live"')) liveStarts.push(startMs);
            } else if (line.includes('CLASS="twitch-stitched-ad"') && /[,:]DURATION=[0-9.]+/.test(line)) {
                lastAdStartMs = Math.max(lastAdStartMs, startMs);
            }
        }
        let liveResumeMs = 0;
        for (const liveStart of liveStarts) {
            if (lastAdStartMs > 0 && liveStart > lastAdStartMs && (liveResumeMs === 0 || liveStart < liveResumeMs)) {
                liveResumeMs = liveStart;
            }
        }
        return liveResumeMs;
    }
    function getLiveMarkerAdOver(textStr, minTrailingLive) {
        let trailingLive = 0;
        if (getLiveResumeMs(textStr) > 0) {
            const lines = textStr.split('\n');
            for (let i = lines.length - 1; i >= 0; i--) {
                if (!lines[i].startsWith('#EXTINF')) continue;
                if (!lines[i].includes(',live')) break;
                trailingLive++;
            }
        }
        return { over: trailingLive >= minTrailingLive, trailingLive };
    }
    function hasOnlyLeftoverAdMarkers(textStr) {
        const lines = textStr.split('\n');
        if (lines.some(line => line.startsWith('#EXTINF') && !line.includes(',live'))) return false;
        const newestSegmentMs = Date.parse((lines.filter(line => line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')).pop() || '').slice(25));
        const markers = lines.filter(line => AD_SIGNIFIERS.some(s => line.includes(s)));
        return markers.length > 0 && markers.every(line => {
            const startMs = Date.parse((line.match(/START-DATE="([^"]+)"/) || [])[1]);
            const duration = parseFloat((line.match(/[,:]DURATION=([0-9.]+)/) || [])[1]);
            return line.includes('CLASS="twitch-stitched-ad"') && startMs + duration * 1000 <= newestSegmentMs;
        });
    }
    function backupHasAds(textStr) {
        return hasAdTags(textStr) && !(SimulatedAdsDepth === 0 && getLiveMarkerAdOver(textStr, 2).over);
    }
    function videoCodecFamily(codecs) {
        if (!codecs) return 'unknown';
        const parts = String(codecs).toLowerCase().split(',');
        for (let i = 0; i < parts.length; i++) {
            const c = parts[i].trim();
            if (c.startsWith('avc')) return 'avc';
            if (c.startsWith('hev') || c.startsWith('hvc')) return 'hevc';
            if (c.startsWith('av0')) return 'av1';
        }
        return 'unknown';
    }
    function hlsByteRange(length, offset) {
        const start = Number(offset);
        const end = start + Number(length) - 1;
        return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end >= start
            ? { start, end } : null;
    }
    function getHlsSegments(lines) {
        const segments = new Map();
        let extinfIndex = -1, rangeIndex = -1, previousRange = null, previousUrl;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.startsWith('#EXTINF:')) {
                // An unfinished segment must not donate its tags or offset to the next one.
                if (extinfIndex !== -1) {
                    rangeIndex = -1;
                    previousRange = null;
                }
                extinfIndex = i;
            } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
                rangeIndex = i;
            } else if (line && !line.startsWith('#')) {
                let range = null;
                if (extinfIndex !== -1) {
                    const match = rangeIndex === -1 ? null : lines[rangeIndex].trim().match(/^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?$/);
                    if (match) {
                        const offset = match[2] ?? (previousRange && previousUrl === line ? previousRange.end + 1 : undefined);
                        range = hlsByteRange(match[1], offset);
                    }
                    segments.set(extinfIndex, { url: line, uriIndex: i, rangeIndex, range });
                }
                previousRange = range;
                previousUrl = line;
                extinfIndex = -1;
                rangeIndex = -1;
            }
        }
        return segments;
    }
    function adSegmentKey(url, range) {
        return range ? url + '\n' + range.start + '-' + range.end : url;
    }
    function hasCachedAdSegment(url, input, options) {
        if (AdSegmentCache.has(url)) return true;
        const headers = options?.headers ?? (input instanceof Request ? input.headers : null);
        if (!headers) return false;
        const range = /^bytes=(\d+)-(\d+)$/i.exec(new Headers(headers).get('Range')?.trim());
        return !!range && AdSegmentCache.has(adSegmentKey(url, { start: Number(range[1]), end: Number(range[2]) }));
    }
    function getInlineAdSegmentKey(line, url) {
        const part = /[,:]BYTERANGE="(\d+)(?:@(\d+))?"/.exec(line);
        const offset = /[,:]BYTERANGE-START=(\d+)/.exec(line);
        const length = /[,:]BYTERANGE-LENGTH=(\d+)/.exec(line);
        const range = part ? hlsByteRange(part[1], part[2])
            : offset && length ? hlsByteRange(length[1], offset[1]) : null;
        // Open-ended hints or unresolved offsets must not cache the entire resource.
        if (!range && (part || offset || length)) return null;
        return adSegmentKey(url, range);
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasStrippedAdSegments = false;
        let inCueOut = false;
        const liveSegments = [];
        let segmentNumber = -1;
        const lines = textStr.split(/\r?\n/);
        const segments = getHlsSegments(lines);
        const newAdUrl = 'https://twitch.tv';
        // Log ad tracking attribute names once per stream (helps identify new beacons)
        if (!streamInfo.HasLoggedAdAttributes) {
            const adAttrs = textStr.match(/X-TV-TWITCH-AD[A-Z-]*(?==")/g);
            if (adAttrs && adAttrs.length > 0) {
                streamInfo.HasLoggedAdAttributes = true;
                console.log('[AD DEBUG] Ad tracking attributes seen: ' + [...new Set(adAttrs)].join(', '));
            }
        }
        // Log potential ad markers that aren't in AD_SIGNIFIERS (candidates for future inclusion)
        if (!streamInfo.HasLoggedUnknownSignifiers) {
            const candidates = new Set();
            let sm;
            const classRe = /EXT-X-DATERANGE:[^\n]*CLASS="(twitch-[^"]+)"/g;
            while ((sm = classRe.exec(textStr)) !== null) {
                candidates.add('EXT-X-DATERANGE:CLASS="' + sm[1] + '"');
            }
            const tagRe = /(SCTE35-[A-Z-]+|EXT-X-CUE-[A-Z-]+)/g;
            while ((sm = tagRe.exec(textStr)) !== null) {
                candidates.add(sm[1]);
            }
            // Substring check (not exact): a candidate is "known" if any AD_SIGNIFIER
            // appears within it. This handles prefix signifiers like 'twitch-stitched'
            // covering 'EXT-X-DATERANGE:CLASS="twitch-stitched-ad"' etc.
            const unknown = [...candidates].filter(c =>
                !AD_SIGNIFIERS.some(s => s && c.includes(s)) &&
                !KNOWN_NON_AD_SIGNIFIERS.some(s => s && c.includes(s))
            );
            if (unknown.length > 0) {
                streamInfo.HasLoggedUnknownSignifiers = true;
                console.log('[AD DEBUG] Potential ad markers seen but not in AD_SIGNIFIERS: ' + unknown.join(', ') + ' (candidates for future inclusion)');
            }
        }
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (line.startsWith('#EXTINF')) segmentNumber++;
            // Track SCTE-35 CUE-OUT/CUE-IN ad boundaries
            if (line.includes('EXT-X-CUE-OUT')) {
                if (!inCueOut) {
                    console.log('[AD DEBUG] SCTE-35 CUE-OUT — ad boundary entered');
                }
                inCueOut = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                if (inCueOut) {
                    console.log('[AD DEBUG] SCTE-35 CUE-IN — ad boundary exited');
                }
                inCueOut = false;
            }
            // Remove tracking urls which appear in the overlay UI
            lines[i] = line.replaceAll(TWITCH_AD_URL_REWRITE_REGEX, `$1${newAdUrl}$2`);
            const segment = segments.get(i);
            const key = segment && (segment.rangeIndex === -1 || segment.range) ? adSegmentKey(segment.url, segment.range) : null;
            if (key && (!line.includes(',live') || stripAllSegments || AllSegmentsAreAdSegments || inCueOut)) {
                if (!AdSegmentCache.has(key)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(key, Date.now());
                hasStrippedAdSegments = true;
            } else if (key && AD_SEGMENT_URL_PATTERNS.some((p) => segment.url.includes(p))) {
                console.log('[AD DEBUG] Ad segment detected via URL pattern: ' + segment.url);
                AdSegmentCache.set(key, Date.now());
                hasStrippedAdSegments = true;
                streamInfo.NumStrippedAdSegments++;
            } else if (key && line.includes(',live')) {
                liveSegments.push({ ...segment, extinf: line, number: segmentNumber, index: i });
            } else if (line.startsWith('#EXT-X-PART:')) {
                // LL-HLS part: URI is inline as an attribute. Strip if it matches a known
                // ad URL (already in cache from a parallel EXTINF strip, or matches a URL pattern).
                // Without this, the player may use the parts path to fetch ad media via low-latency.
                const partUriMatch = line.match(URI_ATTRIBUTE_REGEX);
                const partUri = partUriMatch ? partUriMatch[1] : '';
                const partKey = partUri && getInlineAdSegmentKey(line, partUri);
                if (partUri && (AdSegmentCache.has(partKey) || AD_SEGMENT_URL_PATTERNS.some((p) => partUri.includes(p)))) {
                    if (partKey) AdSegmentCache.set(partKey, Date.now());
                    lines[i] = '';
                    hasStrippedAdSegments = true;
                }
            } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
                // LL-HLS prefetch/preload hints can point at upcoming ad segments before any
                // EXTINF line or ad signifier has materialized in the playlist. If we only
                // strip prefetch hints AFTER hasStrippedAdSegments is set, the first poll of
                // an ad break can leak a prefetch hint pointing at an ad URL — the player
                // then pre-fetches ad media via the LL-HLS path before our usual strip catches
                // up, producing an ad flash. Detect the ad URL here so hasStrippedAdSegments
                // flips on the first poll and the post-loop unconditional prefetch strip fires.
                // Ported from TTV-AB 52b41b4.
                let hintUrl = '';
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    hintUrl = line.substring('#EXT-X-TWITCH-PREFETCH:'.length).trim();
                } else {
                    const hintMatch = line.match(/URI="([^"]+)"/);
                    hintUrl = hintMatch ? hintMatch[1] : '';
                }
                const hintKey = hintUrl && getInlineAdSegmentKey(line, hintUrl);
                if (hintUrl && (AdSegmentCache.has(hintKey) || AD_SEGMENT_URL_PATTERNS.some((p) => hintUrl.includes(p)))) {
                    if (hintKey) AdSegmentCache.set(hintKey, Date.now());
                    hasStrippedAdSegments = true;
                }
            }
        }
        // Moved out of the per-line loop: a per-line scan for any signifier is
        // semantically equivalent to a single full-text scan, since the check has
        // no line-level state — it just flips hasStrippedAdSegments = true on first
        // match. One scan instead of N_lines * N_signifiers scans (~100x fewer
        // includes() calls on a typical 100-line m3u8).
        if (!hasStrippedAdSegments && hasAdTags(textStr)) {
            hasStrippedAdSegments = true;
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:') || lines[i].startsWith('#EXT-X-PRELOAD-HINT:') || lines[i].startsWith('#EXT-X-PART:')) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        // Keep a contiguous run: removed ads still occupy sequence numbers in the source.
        if (liveSegments.length > 0) {
            let first = liveSegments.length - 1;
            while (first > 0 && liveSegments[first].number === liveSegments[first - 1].number + 1) first--;
            streamInfo.RecoverySegments = liveSegments.slice(Math.max(first, liveSegments.length - 6));
            streamInfo.RecoverySegmentsAt = Date.now();
            const start = streamInfo.RecoverySegments[0];
            const end = streamInfo.RecoverySegments[streamInfo.RecoverySegments.length - 1];
            const seq = Number((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0);
            streamInfo.RecoveryStartSeq = seq + start.number;
            // Cache the original metadata too. A later ad playlist can use different
            // encryption keys, init maps and discontinuity counters than this content.
            let bodyStart = start.index;
            while (bodyStart > 0 && (lines[bodyStart - 1].startsWith('#') || !lines[bodyStart - 1].trim())) bodyStart--;
            const before = lines.slice(0, bodyStart);
            const headers = lines.filter(line => /^#EXTM3U$|^#EXT-X-(?:VERSION|TARGETDURATION|INDEPENDENT-SEGMENTS)(?::|$)/.test(line));
            const discontinuitySeq = Number((textStr.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0)
                + before.filter(line => line === '#EXT-X-DISCONTINUITY').length;
            headers.push('#EXT-X-MEDIA-SEQUENCE:' + streamInfo.RecoveryStartSeq, '#EXT-X-DISCONTINUITY-SEQUENCE:' + discontinuitySeq);
            for (const tag of ['#EXT-X-KEY:', '#EXT-X-MAP:']) {
                const active = lines.slice(0, start.index).filter(line => line.startsWith(tag)).pop();
                if (active) headers.push(active);
            }
            // The first retained segment may have inherited its offset from a discarded segment.
            const explicitRanges = new Map(streamInfo.RecoverySegments.filter(segment => segment.range).map(({ rangeIndex, range }) =>
                [rangeIndex, '#EXT-X-BYTERANGE:' + (range.end - range.start + 1) + '@' + range.start]));
            const body = lines.slice(bodyStart, end.uriIndex + 1).map((line, index) => explicitRanges.get(bodyStart + index) ?? line).filter(line =>
                (line.trim() && !line.startsWith('#')) || /^#EXTINF:|^#EXT-X-(?:KEY|MAP|PROGRAM-DATE-TIME|BYTERANGE|DISCONTINUITY|GAP)(?::|$)/.test(line));
            streamInfo.RecoveryM3U8 = [...headers, ...body].join('\n');
        }
        // If all segments were stripped, try to prevent black screen via recovery content.
        // Prefer the full-playlist snapshot from a recent non-ad poll (mirrors TTV-AB
        // LastCleanNativeM3U8 approach) — gives the player 4-6 live segments worth of
        // content vs the thin per-segment recovery cache. Falls back to the per-segment
        // cache if the snapshot is stale or missing.
        if (hasStrippedAdSegments && liveSegments.length === 0) {
            streamInfo.ConsecutiveAllStrippedPolls = (streamInfo.ConsecutiveAllStrippedPolls || 0) + 1;
            const RecoveryCacheMaxAgeMs = 30000;
            const recoveryAgeMs = Date.now() - (streamInfo.RecoverySegmentsAt || 0);
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0 && recoveryAgeMs > RecoveryCacheMaxAgeMs) {
                console.log('[AD DEBUG] Recovery segments are ' + Math.round(recoveryAgeMs / 1000) + 's old — not replaying them (segments that old no longer load)');
                streamInfo.RecoverySegments = [];
                streamInfo.RecoveryStartSeq = undefined;
            }
            // Early reload: if recovery cache is thin (<3 segments), fire on first poll;
            // otherwise wait for EarlyReloadPollThreshold polls (~10s).
            const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
            const effectiveThreshold = recoveryThin ? 1 : EarlyReloadPollThreshold;
            const recoveryEmpty = (streamInfo.RecoverySegments?.length || 0) === 0;
            const neverCachedClean = !streamInfo.LastCleanNativeM3U8 && !(streamInfo.RecoverySegmentsAt);
            if (recoveryThin && recoveryEmpty && neverCachedClean) {
                if (!streamInfo.LoggedPrerollEarlyReloadSkip) {
                    streamInfo.LoggedPrerollEarlyReloadSkip = true;
                    console.log('[AD DEBUG] Early reload skipped — all-ad preroll with no clean playlist cached yet');
                }
            } else if (EarlyReloadPollThreshold > 0 && streamInfo.ConsecutiveAllStrippedPolls >= effectiveThreshold && !streamInfo.EarlyReloadTriggered) {
                streamInfo.EarlyReloadTriggered = true;
                const reason = recoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
                console.log('[AD DEBUG] Early reload triggered — ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + reason);
                // kind: 'early' tells the main-thread reload handler this is the thin-cache /
                // freeze-recovery fast path — bypass the cooldown gate that's meant to prevent
                // buffer-monitor reload spirals. Without it, the cooldown can defeat the
                // reload that's specifically designed to fire when the player is wedged.
                postStreamMessage(streamInfo, { key: 'UboReloadPlayer', kind: 'early' });
            }
            // Primary: fresh full-playlist snapshot (< 1.5s old, must not itself contain ad markers)
            const snapshotAge = streamInfo.LastCleanNativePlaylistAt ? (Date.now() - streamInfo.LastCleanNativePlaylistAt) : Infinity;
            if (streamInfo.LastCleanNativeM3U8 && snapshotAge <= 1500 && !hasAdTags(streamInfo.LastCleanNativeM3U8)) {
                console.log('[AD DEBUG] All segments stripped — reusing last clean native playlist (' + snapshotAge + 'ms old)');
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return streamInfo.LastCleanNativeM3U8;
            }
            // Fallback: per-segment recovery cache (existing behavior)
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0) {
                console.log('[AD DEBUG] All segments stripped — restoring ' + streamInfo.RecoverySegments.length + ' recovery segments');
                // Replace the ad media section instead of appending cached content after it.
                // Otherwise each retained ad entry shifts the cached segment's sequence number.
                const recovery = streamInfo.RecoveryM3U8 || [
                    ...lines.filter(line => /^#EXTM3U$|^#EXT-X-(?:VERSION|TARGETDURATION)(?::|$)/.test(line)),
                    '#EXT-X-MEDIA-SEQUENCE:' + (streamInfo.RecoveryStartSeq || 0),
                    ...streamInfo.RecoverySegments.flatMap(segment => [segment.extinf, segment.url])
                ].join('\n');
                lines.splice(0, lines.length, ...recovery.split('\n'));
            }
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        const now = Date.now();
        // Throttle cache prune to once per 60s. The 120s TTL gives plenty of headroom
        // and scanning the full cache on every m3u8 poll adds up during heavy ad break
        // sequences (LL-HLS can poll multiple times per second). Ported from TTV-AB.
        if (!streamInfo.LastAdCachePruneAt || now - streamInfo.LastAdCachePruneAt > 60000) {
            streamInfo.LastAdCachePruneAt = now;
            AdSegmentCache.forEach((value, key, map) => {
                if (value < now - 120000) {
                    map.delete(key);
                }
            });
            // Diagnostic: log once per streamInfo when the cache crosses 1000 entries,
            // so cache bloat from a future TTL/prune bug would surface in user reports
            // instead of staying invisible.
            if (AdSegmentCache.size > 1000 && !streamInfo.LoggedAdCacheSize1k) {
                streamInfo.LoggedAdCacheSize1k = true;
                console.log('[AD DEBUG] AdSegmentCache crossed 1000 entries (now ' + AdSegmentCache.size + ') — possible cache bloat');
            }
        }
        return lines.join('\n');
    }
    function processM3U8(url, textStr, realFetch, signal, requestId = 0, requestedStream = StreamInfosByUrl[url]) {
        const streamInfo = requestedStream;
        if (!streamInfo) {
            return Promise.resolve(textStr);
        }
        const process = async () => {
            if (StreamInfos[streamInfo.ChannelName] !== streamInfo || (ActiveStreamInfo && ActiveStreamInfo !== streamInfo)) {
                return stripAdSegments(textStr, false, streamInfo);
            }
            if (requestId && requestId < (streamInfo.LastPlaylistRequest.get(url) || 0)) {
                return streamInfo.LastProcessedPlaylist.get(url) ?? textStr;
            }
            const result = await processStreamPlaylist(url, textStr, realFetch, signal, streamInfo);
            streamInfo.LastPlaylistRequest.set(url, requestId);
            streamInfo.LastProcessedPlaylist.set(url, result);
            return result;
        };
        const task = streamInfo.ProcessingQueue.then(process, process);
        streamInfo.ProcessingQueue = task;
        return task;
    }
    function postStreamMessage(streamInfo, message) {
        if (StreamInfos[streamInfo.ChannelName] === streamInfo && (!ActiveStreamInfo || ActiveStreamInfo === streamInfo)) {
            postMessage({ ...message, channelName: streamInfo.ChannelName, sessionId: streamInfo.SessionId });
        }
    }
    async function processStreamPlaylist(url, textStr, realFetch, signal, streamInfo) {
        if (!streamInfo) {
            return textStr;
        }
        streamInfo.LastSeenAt = Date.now();
        if (!streamInfo.LoggedOfflineTransition && textStr.includes('#EXT-X-ENDLIST') && !textStr.includes('#EXTINF:')) {
            streamInfo.LoggedOfflineTransition = true;
            console.log('[AD DEBUG] Stream ended / offline shape detected — m3u8 has #EXT-X-ENDLIST with no segments. Possible Twitch detection response, broadcaster ended stream, or natural end-of-broadcast');
        }
        const currentResolution = streamInfo.Urls.get(url);
        if (!currentResolution) {
            return textStr;
        }
        if (!streamInfo.HasCheckedUnknownTags) {
            streamInfo.HasCheckedUnknownTags = true;
            const unknownAdTags = textStr.match(/#EXT[^:\n]*(?:ad|cue|scte|sponsor)[^:\n]*/gi);
            if (unknownAdTags) {
                const unknown = unknownAdTags.filter(t => !AD_SIGNIFIERS.some(s => s && t.includes(s)));
                if (unknown.length > 0) {
                    console.log('[AD DEBUG] Unknown ad-related tags found: ' + [...new Set(unknown)].join(', '));
                }
            }
        }
        const rawAdTags = hasAdTags(textStr) || (SimulatedAdsDepth > 0 && (!streamInfo.BackupEncodings || !streamInfo.BackupVariantUrls?.has(url) || SimulatedAdsDepth - 1 > streamInfo.BackupEncodingsPlayerTypeIndex));
        let haveAdTags = rawAdTags;
        if (rawAdTags && SimulatedAdsDepth === 0) {
            const adOver = getLiveMarkerAdOver(textStr, 4);
            const onlyLeftovers = !adOver.over && hasOnlyLeftoverAdMarkers(textStr);
            if (adOver.over || onlyLeftovers) {
                haveAdTags = false;
                textStr = textStr.replace(/^#EXT-X-START:[^\n]*\n?/gm, '');
                textStr = textStr.replace(/^#EXT-X-DATERANGE:[^\n]*CLASS="twitch-(?:stitched-ad|ad-quartile|stream-source(?!"[^\n]*STREAM-SOURCE="live"))[^\n]*\n?/gm, '');
            }
        }
        // Cache the clean main stream m3u8 for all-stripped recovery fallback.
        // Updated during non-ad polls (outside of any ad break), so by the time an ad
        // break starts, streamInfo.LastCleanNativeM3U8 holds a snapshot ~1-2 seconds old
        // with several live segments. When heavy SSAI breaks leave the main playlist
        // entirely stripped, stripAdSegments replays this snapshot instead of the thin
        // RecoverySegments array — typically gives the player 4-6 live segments of
        // content vs the 1-2 cached individual segments.
        // Mirrors TTV-AB src/modules/processor.ts:733-736.
        if (!haveAdTags && !streamInfo.BackupEncodings && textStr.indexOf('#EXTINF') !== -1) {
            streamInfo.LastCleanNativeM3U8 = textStr;
            streamInfo.LastCleanNativePlaylistAt = Date.now();
        }
        if (streamInfo.BackupEncodings) {
            const streamM3u8Url = streamInfo.Urls.keys().next().value;
            const mainPlaylist = await fetchOptionalPlaylist('media', realFetch, streamM3u8Url, signal);
            if (mainPlaylist?.status === 200) {
                const streamM3u8 = resolvePlaylistUrls(mainPlaylist.text, mainPlaylist.url);
                if (streamM3u8 != null) {
                    if (!backupHasAds(streamM3u8) && SimulatedAdsDepth == 0) {
                        // Mark first candidate-end timestamp on the first clean main-stream poll seen this
                        // break, so the slow-path max-wait gate below can fire even if subsequent polls
                        // bounce back to ad-marked. Mirrors TTV-AB v6.6.7 #1.
                        if (!streamInfo.PendingAdEndAt) {
                            streamInfo.PendingAdEndAt = Date.now();
                        }
                        const sequenceMatch = streamM3u8.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
                        const sequence = sequenceMatch ? Number(sequenceMatch[1]) : null;
                        const signature = streamM3u8.split(/\r?\n/).filter(line => line && !line.startsWith('#')).join('\n');
                        const hadCleanPlaylist = streamInfo.LastCleanSignature !== null;
                        const advanced = sequence !== null && streamInfo.LastCleanSequence !== null
                            ? sequence > streamInfo.LastCleanSequence
                            : signature !== streamInfo.LastCleanSignature;
                        if (!hadCleanPlaylist || advanced) {
                            streamInfo.CleanPlaylistCount++;
                            streamInfo.LastCandidateCleanAt = Date.now();
                            streamInfo.HasAdvancedCleanPlaylist ||= hadCleanPlaylist && advanced;
                            streamInfo.LastCleanSequence = sequence;
                            streamInfo.LastCleanSignature = signature;
                        }
                        // Check if the current playlist has live segments — if not, backup stream is dead
                        const hasLiveSegments = textStr.includes(LIVE_SIGNIFIER);
                        const nativeHasLiveSegments = streamM3u8.includes(LIVE_SIGNIFIER);
                        const neverCachedClean = !streamInfo.LastCleanNativeM3U8 && !(streamInfo.RecoverySegmentsAt);
                        // Independent slow-path max-wait escalation — ends the visible ad cycle even
                        // when marker bouncing keeps CleanPlaylistCount below threshold. Without this,
                        // the player can be wedged on backup indefinitely on channels where Twitch flips
                        // markers in/out faster than 2 consecutive clean polls can land. Mirrors TTV-AB
                        // v6.6.7 #4 ("Decoupled Slow-Path Recovery from Clean-Count").
                        const adEndMaxWaitMs = 12000;
                        const elapsedSinceCandidate = Date.now() - streamInfo.PendingAdEndAt;
                        const slowPathReady = streamInfo.PendingAdEndAt > 0 && elapsedSinceCandidate >= adEndMaxWaitMs && streamInfo.HasAdvancedCleanPlaylist;
                        // An all-ad preroll has MEDIA-SEQUENCE 0 and no ,live segments. Treating that as a
                        // dead backup reloads into a fresh preroll and holds the later end-of-break reload.
                        // An ended native playlist can also lack ,live segments, so keep the guard only
                        // while there is preroll or ad evidence and the native playlist has not ended.
                        const nativeEnded = streamM3u8.includes('#EXT-X-ENDLIST');
                        const prerollEvidence = hasAdTags(textStr) || hasAdTags(streamM3u8)
                            || textStr.includes('PREROLL') || streamM3u8.includes('PREROLL')
                            || /^#EXT-X-MEDIA-SEQUENCE:0$/m.test(textStr) || /^#EXT-X-MEDIA-SEQUENCE:0$/m.test(streamM3u8);
                        const stillAllAdPreroll = neverCachedClean && !nativeHasLiveSegments && !nativeEnded && prerollEvidence;
                        // After an initial preroll the backup can still have no ,live segments while native
                        // has already resumed. Do not treat that as a dead backup; wait for the normal
                        // clean-playlist exit, which reloads so the player refetches the native master.
                        const initialPrerollExit = neverCachedClean && !nativeEnded;
                        if (!stillAllAdPreroll && (streamInfo.CleanPlaylistCount >= 2 || (!hasLiveSegments && !initialPrerollExit) || slowPathReady)) {
                            if (slowPathReady && streamInfo.CleanPlaylistCount < 2) {
                                console.log('[AD DEBUG] Slow-path ad-end escalation — ' + (streamInfo.AdEndBounceCount || 0) + ' marker bounces, ' + (elapsedSinceCandidate / 1000).toFixed(1) + 's since first clean poll');
                            }
                            if (!hasLiveSegments && !initialPrerollExit) {
                                console.log('[AD DEBUG] Backup stream has no live segments — forcing immediate reload');
                            }
                            console.log('No more ads on main stream. Stripped ' + streamInfo.NumStrippedAdSegments + ' ad segments. ' + (ReloadPlayerAfterAd ? 'Triggering player reload to go back to main stream...' : 'Resuming playback...'));
                            // Only count toward false-positive guard if the m3u8 lacked high-confidence ad markers.
                            // Confirmed ads (with X-TV-TWITCH-AD-AD-SESSION-ID etc.) that produce 0 strips are real
                            // ads we successfully avoided via clean backup — not false positives.
                            if (streamInfo.NumStrippedAdSegments === 0 && !streamInfo.HasConfirmedAdAttrs) {
                                streamInfo.ConsecutiveZeroStripBreaks++;
                                if (streamInfo.ConsecutiveZeroStripBreaks >= 3) {
                                    console.log('[AD DEBUG] Warning: ' + streamInfo.ConsecutiveZeroStripBreaks + ' consecutive unconfirmed ad breaks with 0 segments stripped — possible false positive from ad signifiers');
                                }
                            } else if (streamInfo.NumStrippedAdSegments > 0) {
                                streamInfo.ConsecutiveZeroStripBreaks = 0;
                            }
                            streamInfo.HasConfirmedAdAttrs = false;
                            streamInfo.HasLoggedCsaiFastPath = false;
                            streamInfo.HasLoggedCsaiToSsaiTransition = false;
                            streamInfo.HasLoggedAdAttributes = false;
                            streamInfo.HasLoggedUnknownSignifiers = false;
                            streamInfo.RequestedAds?.clear?.();
                            streamInfo.ConsecutiveAllStrippedPolls = 0;
                            streamInfo.EarlyReloadTriggered = false;
                            streamInfo.IsMovingOffBackupEncodings = true;
                            streamInfo.BackupEncodings = null;
                            streamInfo.BackupVariantUrls = new Set();
                            streamInfo.BackupEncodingsStatus?.clear?.();
                            streamInfo.BackupEncodingsPlayerTypeIndex = -1;
                            streamInfo.CleanPlaylistCount = 0;
                            streamInfo.PendingAdEndAt = 0;
                            streamInfo.AdEndBounceCount = 0;
                            streamInfo.LastCandidateCleanAt = 0;
                            streamInfo.LastCleanSequence = null;
                            streamInfo.LastCleanSignature = null;
                            streamInfo.HasAdvancedCleanPlaylist = false;
                            postStreamMessage(streamInfo, {key: ReloadPlayerAfterAd ? 'UboReloadPlayer' : 'UboPauseResumePlayer'});
                        }
                    } else {
                        // Bounce-tolerant reset: keep PendingAdEndAt alive across short flips back to ad-marked
                        // so the slow-path max-wait gate can still fire when bouncing markers prevent
                        // CleanPlaylistCount from reaching threshold. Mirrors TTV-AB v6.6.7 #1.
                        const adEndStalenessMs = 12000;
                        if (streamInfo.PendingAdEndAt && (Date.now() - (streamInfo.LastCandidateCleanAt || streamInfo.PendingAdEndAt)) < adEndStalenessMs) {
                            streamInfo.AdEndBounceCount = (streamInfo.AdEndBounceCount || 0) + 1;
                        } else {
                            streamInfo.PendingAdEndAt = 0;
                            streamInfo.AdEndBounceCount = 0;
                            streamInfo.LastCandidateCleanAt = 0;
                            streamInfo.LastCleanSequence = null;
                            streamInfo.LastCleanSignature = null;
                            streamInfo.HasAdvancedCleanPlaylist = false;
                        }
                        streamInfo.CleanPlaylistCount = 0;
                        if (!streamM3u8.includes('"MIDROLL"') && !streamM3u8.includes('"midroll"')) {
                            const lines = streamM3u8.split(/\r?\n/);
                            for (let i = 0; i < lines.length; i++) {
                                const line = lines[i];
                                if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                                    if (!line.includes(LIVE_SIGNIFIER) && !streamInfo.RequestedAds.has(lines[i + 1])) {
                                        // Only request one .ts file per .m3u8 request to avoid making too many requests
                                        streamInfo.RequestedAds.add(lines[i + 1]);
                                        fetch(lines[i + 1]).then((response) => response.blob()).catch(() => {});
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (streamInfo.BackupEncodings && haveAdTags) {
                textStr = await onFoundAd(streamInfo, textStr, true, realFetch, url, currentResolution, signal);
            }
        } else if (haveAdTags && !streamInfo.IsMovingOffBackupEncodings) {
            // CSAI fast path: if all segments in the main stream are live, skip backup search.
            // CSAI ads are delivered outside the m3u8 — the main stream segments are clean.
            // Return the main stream directly, avoiding the backup stream switch that causes
            // a 20-40s rebuffer gap.
            const mainStreamLines = textStr.split(/\r?\n/);
            let hasNonLiveSegment = false;
            for (let i = 0; i < mainStreamLines.length; i++) {
                if (mainStreamLines[i].startsWith('#EXTINF') && !mainStreamLines[i].includes(LIVE_SIGNIFIER)) {
                    hasNonLiveSegment = true;
                    break;
                }
            }
            if (!hasNonLiveSegment) {
                if (!streamInfo.HasLoggedCsaiFastPath) {
                    streamInfo.HasLoggedCsaiFastPath = true;
                    // Reworded from "all segments live, skipping backup search" — the original
                    // wording read like a permanent state, but it only describes THIS poll.
                    // Twitch can shift mid-break from CSAI-only tracking pixels to SSAI stitched
                    // segments, at which point the backup search legitimately fires. The
                    // CSAI→SSAI transition is logged separately below.
                    console.log('[AD DEBUG] CSAI fast path — current poll has all-live segments, skipping backup search this poll (playlist may shift to SSAI on subsequent polls)');
                }
            } else {
                if (streamInfo.HasLoggedCsaiFastPath && !streamInfo.HasLoggedCsaiToSsaiTransition) {
                    streamInfo.HasLoggedCsaiToSsaiTransition = true;
                    console.log('[AD DEBUG] Playlist now contains stitched ad segments — CSAI fast path no longer applies, falling through to backup search');
                }
                textStr = await onFoundAd(streamInfo, textStr, true, realFetch, url, currentResolution, signal);
            }
        }
        if (IsAdStrippingEnabled) {
            textStr = stripAdSegments(textStr, false, streamInfo);
        }
        updateAdblockBannerForStream(streamInfo);
        return textStr;
    }
    // Resolve against the fetched playlist, including redirects and inline HLS URIs.
    function resolvePlaylistUrls(textStr, playlistUrl) {
        const resolve = uri => {
            try { return new URL(uri, playlistUrl).href; } catch { return uri; }
        };
        return textStr.split(/\r?\n/).map(line => {
            if (!line.startsWith('#')) return line.trim() ? resolve(line.trim()) : line;
            const prefetch = '#EXT-X-TWITCH-PREFETCH:';
            if (line.startsWith(prefetch)) return prefetch + resolve(line.slice(prefetch.length).trim());
            return line.replace(/([,:])URI="([^"]+)"/g, (_, prefix, uri) => prefix + 'URI="' + resolve(uri) + '"');
        }).join('\n');
    }
    function hookWorkerFetch() {
        console.log('[AD DEBUG] hookWorkerFetch (video-swap-new)');
        const realFetch = fetch;
        fetch = async function(url, options) {
            const input = url;
            const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : null;
            if (requestUrl) {
                url = requestUrl.trimEnd();
                if (input instanceof Request) options = { ...options, signal: options?.signal === undefined ? input.signal : options.signal };
                if (hasCachedAdSegment(url, input, options)) {
                    options?.signal?.throwIfAborted();
                    return new Promise(function(resolve, reject) {
                        realFetch('data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA', options).then(function(response) {
                            resolve(response);
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                }
                let parsedRequestUrl;
                try { parsedRequestUrl = new URL(url); } catch { return realFetch(input, options); }
                if (!parsedRequestUrl.pathname.includes('/channel/hls/') && (StreamInfosByUrl[url] || parsedRequestUrl.pathname.endsWith('.m3u8'))) {
                    try {
                        const requestedStream = StreamInfosByUrl[url];
                        const requestId = requestedStream ? ++requestedStream.PlaylistRequestSequence : 0;
                        const response = await realFetch(input, options);
                        if (response.status !== 200) return response;
                        // Keep the original response available if rewriting fails. Body read errors still reject.
                        const text = await response.clone().text();
                        let rewritten;
                        try {
                            rewritten = await processM3U8(url, resolvePlaylistUrls(text, response.url || url), realFetch, options?.signal, requestId, requestedStream);
                        } catch (error) {
                            options?.signal?.throwIfAborted();
                            if (error?.name === 'AbortError') throw error;
                            return response;
                        }
                        void response.body?.cancel().catch(() => {});
                        return new Response(rewritten, {
                            status: response.status,
                            statusText: response.statusText,
                            headers: response.headers
                        });
                    } catch (error) {
                        const message = String(error?.message || error);
                        if (error?.name !== 'AbortError' && !/cancel|abort/i.test(message)) console.log('fetch hook err ' + error);
                        throw error;
                    }
                }
                else if (parsedRequestUrl.pathname.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = parsedRequestUrl.pathname.includes('/api/v2/');
                    const channelName = parsedRequestUrl.pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    const masterRequestId = ++MasterRequestSequence;
                    if (ActiveStreamInfo?.ChannelName !== channelName) ActiveStreamInfo = null;
                    if (OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        parsedRequestUrl.searchParams.delete('parent_domains');
                        url = parsedRequestUrl.toString();
                    }
                    const masterInput = input instanceof Request ? (input.url === url ? input : new Request(url, input)) : url;
                    const masterResponse = await observeTASFetch('master', realFetch, masterInput, options);
                    if (masterResponse.status !== 200) return masterResponse;
                    const encodingsM3u8 = resolvePlaylistUrls(await readTASPlaylist(masterResponse, 'master'), masterResponse.url || url);
                    const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                    if (masterRequestId !== MasterRequestSequence) return new Response(encodingsM3u8);
                    // - First m3u8 request is the m3u8 with the video encodings (360p,480p,720p,etc).
                    // - Second m3u8 request is the m3u8 for the given encoding obtained in the first request. At this point we will know if there's ads.
                    let streamInfo = StreamInfos[channelName];
                    const cachedUrl = streamInfo?.Urls.keys().next().value;
                    const signal = options?.signal;
                    const cachedProbe = cachedUrl ? await fetchOptionalPlaylist('media', realFetch, cachedUrl, signal, true) : null;
                    if (masterRequestId !== MasterRequestSequence) return new Response(encodingsM3u8);
                    // Timeouts, network errors, 5xx and 429 keep the active break. Recreate only when
                    // there is no cached session or the probe returns a definitive 404/410.
                    if (streamInfo == null || !cachedUrl || cachedProbe?.status === 404 || cachedProbe?.status === 410) {
                        StreamInfos[channelName] = streamInfo = createStreamInfo(channelName, parsedRequestUrl.search);
                        streamInfo.Encodings = encodingsM3u8;
                        setStreamInfoUrls(streamInfo, encodingsM3u8);
                        const resolutionInfo = streamInfo.Urls.values().next().value;
                        if (resolutionInfo && resolutionInfo.Url !== cachedUrl) {
                            const initialMedia = await fetchOptionalPlaylist('media', realFetch, resolutionInfo.Url, signal);
                            if (masterRequestId !== MasterRequestSequence) return new Response(encodingsM3u8);
                            if (initialMedia?.status === 200) {
                                const streamM3u8 = resolvePlaylistUrls(initialMedia.text, initialMedia.url);
                                if (hasAdTags(streamM3u8) || SimulatedAdsDepth > 0) {
                                    await onFoundAd(streamInfo, streamM3u8, false, realFetch, resolutionInfo.Url, resolutionInfo, signal);
                                }
                            }
                        }
                    }
                    if (masterRequestId !== MasterRequestSequence) return new Response(encodingsM3u8);
                    ActiveStreamInfo = streamInfo;
                    streamInfo.IsMovingOffBackupEncodings = false;
                    return new Response(replaceServerTimeInM3u8(streamInfo.BackupEncodings ? streamInfo.BackupEncodings : streamInfo.Encodings, serverTime));

                }
            }
            return realFetch.call(this, input, options);
        }
    }
    function getServerTimeFromM3u8(encodingsM3u8) {
        if (V2API) {
            const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/);
            return matches && matches.length > 1 ? matches[1] : null;
        }
        const matches = encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);
        return matches && matches.length > 1 ? matches[1] : null;
    }
    function replaceServerTimeInM3u8(encodingsM3u8, newServerTime) {
        if (V2API) {
            return newServerTime ? encodingsM3u8.replace(/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/, `$1${newServerTime}$2`) : encodingsM3u8;
        }
        return newServerTime ? encodingsM3u8.replace(/(SERVER-TIME=")[0-9.]+"/, `SERVER-TIME="${newServerTime}"`) : encodingsM3u8;
    }
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        const encodingsLines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            // Accept v2 API variant URLs (raw CDN URLs without '.m3u8').
            const nextLine = encodingsLines[i + 1]?.trim();
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution) {
                    if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1];
                        matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl.trim();
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1];
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return closestResolutionUrl?.trim() ?? null;
    }
    async function observeTASFetch(stage, realFetch, url, options) {
        const startedAt = Date.now();
        try {
            const response = await realFetch(url, options);
            // Report success only after the existing caller reads and validates the playlist.
            observeTASFetch.startedAt ||= new WeakMap();
            observeTASFetch.startedAt.set(response, startedAt);
            if (response.status !== 200) reportTASRequest(stage, 'http-error', response.status, startedAt);
            return response;
        } catch (error) {
            reportTASRequest(stage, error.name === 'AbortError' ? 'aborted' : 'network-error', null, startedAt);
            throw error;
        }
    }
    async function readTASPlaylist(response, stage) {
        const startedAt = observeTASFetch.startedAt?.get(response) ?? Date.now();
        try {
            const text = await response.text();
            const valid = text.trimStart().startsWith('#EXTM3U') && (stage !== 'media' || text.includes('#EXTINF:'));
            reportTASRequest(stage, valid ? 'ok' : 'invalid-response', response.status, startedAt);
            return text;
        } catch (error) {
            reportTASRequest(stage, error.name === 'AbortError' ? 'aborted' : 'body-error', response.status, startedAt);
            throw error;
        }
    }
    async function fetchOptionalPlaylist(stage, realFetch, url, signal, statusOnly = false) {
        signal?.throwIfAborted();
        if (!url) return null;
        const controller = new AbortController();
        const abortFromPlayer = () => controller.abort(signal.reason);
        signal?.addEventListener('abort', abortFromPlayer, { once: true });
        // Keep the same deadline for response headers and the body read.
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await observeTASFetch(stage, realFetch, url, { signal: controller.signal });
            if (statusOnly || response.status !== 200) {
                void response.body?.cancel().catch(() => {});
                signal?.throwIfAborted();
                return { status: response.status };
            }
            const text = await readTASPlaylist(response, stage);
            signal?.throwIfAborted();
            return { status: response.status, text, url: response.url || url };
        } catch {
            signal?.throwIfAborted();
            return null;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abortFromPlayer);
        }
    }
    function getAccessToken(channelName, playerType) {
        const realPlayerType = playerType.replace('-ALT', '');
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: realPlayerType,
                platform: 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        return gqlRequest(body, playerType !== realPlayerType);
    }
    function gqlRequest(body, anonymousRequest = false) {
        if (!gql_device_id) {
            gql_device_id = '';
            const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
            for (let i = 0; i < 32; i += 1) {
                gql_device_id += chars.charAt(Math.floor(Math.random() * chars.length));
            }
        }
        let headers = {
            'Client-Id': CLIENT_ID,
            'X-Device-Id': gql_device_id,
            ...(typeof AuthorizationHeader === 'string' && AuthorizationHeader ? {'Authorization': AuthorizationHeader} : {}),
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader})
        };
        if (anonymousRequest) {
            headers = {
                'Client-Id': CLIENT_ID,
                'X-Device-Id': gql_device_id
            };
        }
        const requestStartedAt = Date.now();
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                diagnosticStage: body.operationName === 'PlaybackAccessToken' ? 'token' : undefined,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    if (body.operationName === 'PlaybackAccessToken') reportTASRequest('token', 'timeout', null, requestStartedAt);
                    reject(new Error('FetchRequest timed out'));
                }
            }, 15000);
            pendingFetchRequests.set(requestId, {
                resolve,
                reject,
                timeoutId
            });
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }
    function parseAttributes(str) {
        if (!str) return {};
        // Normalize: always pass only attribute section
        if (str.charCodeAt(0) === 35) { // '#'
            const idx = str.indexOf(':');
            if (idx !== -1) str = str.slice(idx + 1);
        }
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
                .filter(Boolean)
                .map(x => {
                    const idx = x.indexOf('=');
                    const key = x.substring(0, idx);
                    const value = x.substring(idx +1);
                    const num = Number(value);
                    return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num]
                }));
    }
    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => {
            worker.postMessage({key: key, value: value});
        });
    }
    function isAllowedWorkerFetchUrl(url) {
        try {
            const parsed = new URL(url);
            return parsed.protocol === 'https:' && parsed.hostname === 'gql.twitch.tv' && parsed.pathname === '/gql'
                && !parsed.username && !parsed.password;
        } catch {
            return false;
        }
    }
    async function handleWorkerFetchRequest(fetchRequest, worker) {
        const startedAt = Date.now();
        let status = null;
        let reading = false;
        if (!isAllowedWorkerFetchUrl(fetchRequest?.url)) {
            return { id: fetchRequest?.id, error: 'Blocked worker fetch to a non-GQL URL' };
        }
        // 5s AbortController timeout — bounds worst-case wait when Twitch GQL hangs.
        const controller = new AbortController();
        const timeoutMs = 5000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await window.realFetch(fetchRequest.url, {
                ...fetchRequest.options,
                signal: controller.signal
            });
            status = response.status;
            reading = true;
            const responseBody = await response.text();
            if (fetchRequest.diagnosticStage === 'token' && (!worker || twitchWorkers.includes(worker))) recordTASDiagnostic({ event: 'request-outcome', stage: 'token',
                outcome: classifyTASTokenResponse(response.status, responseBody), status: response.status, durationMs: Date.now() - startedAt });
            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                ok: response.ok,
                redirected: response.redirected,
                type: response.type,
                url: response.url,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            return responseObject;
        } catch (error) {
            if (fetchRequest.diagnosticStage === 'token' && (!worker || twitchWorkers.includes(worker))) recordTASDiagnostic({ event: 'request-outcome', stage: 'token',
                outcome: controller.signal.aborted ? 'timeout' : reading ? 'body-error' : 'network-error', status, durationMs: Date.now() - startedAt });
            return {
                id: fetchRequest.id,
                error: error.name === 'AbortError' ? 'GQL fetch timeout (' + (timeoutMs / 1000) + 's)' : error.message
            };
        } finally {
            clearTimeout(timeoutId);
        }
    }
    // Replay (VOD) ads are requested by the page, not stitched into the playlist, so failing these requests the way a
    // network block would makes the player go on to the video. Live pages are never touched. From qrospars
    // (ryanbr#265) and ryanbr 68.5.141. Opt-out: twitchAdSolutions_disableVodAdBlock=true.
    function shouldBlockVodAdRequest(url, transport) {
        let host;
        try { host = new URL(String(url), 'https://www.twitch.tv').hostname; } catch { return false; }
        if (!/(^|\.)(edge\.ads\.twitch\.tv|amazon-adsystem\.com)$/.test(host)) return false;
        // Checked per request: Twitch changes pages without a page load. Embeds on other sites are player.twitch.tv/?video=v<id>.
        const page = document.location;
        if (!/^\/(videos\/\d+|[^/]+\/v\/\d+)/.test(page.pathname)
            && !(page.hostname === 'player.twitch.tv' && /[?&]video=v?\d+/.test(page.search))) return false;
        try { if (localStorage.getItem('twitchAdSolutions_disableVodAdBlock') === 'true') return false; } catch {}
        const count = shouldBlockVodAdRequest.count = (shouldBlockVodAdRequest.count || 0) + 1;
        if (count === 1 || count % 10 === 0) {
            console.log('[AD DEBUG] Blocked replay (VOD) ad request #' + count + ' (' + transport + ', ' + host + ')');
        }
        return true;
    }
    function gqlRequestHasFetchAds(body) {
        if (typeof body !== 'string' || !body.includes('FetchAdsService_FetchAds')) return false;
        let parsed;
        try { parsed = JSON.parse(body); } catch { return false; }
        return (Array.isArray(parsed) ? parsed : [parsed]).some(operation => operation?.operationName === 'FetchAdsService_FetchAds');
    }
    async function neutralizeFetchAdsResponse(response) {
        if (!response || response.status !== 200) return response;
        let text;
        try { text = await response.clone().text(); } catch { return response; }
        let parsed;
        try { parsed = JSON.parse(text); } catch { return response; }
        let changed = false;
        for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
            if (entry?.data?.fetchAds && entry.data.fetchAds.ads != null) {
                entry.data.fetchAds.ads = null;
                changed = true;
            }
        }
        if (!changed) return response;
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        headers.delete('content-encoding');
        console.log('[AD DEBUG] Neutralized FetchAdsService_FetchAds response');
        return new Response(JSON.stringify(parsed), { status: response.status, statusText: response.statusText, headers });
    }
    function hookFetch() {
        console.log('[AD DEBUG] Window fetch hook installed');
        let hasLoggedHeaders = false;
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        const rewritePlaybackBody = body => {
            if (!body.includes('PlaybackAccessToken')) return null;
            let parsed;
            try { parsed = JSON.parse(body); } catch { return null; }
            let replacedPlayerType;
            for (const operation of Array.isArray(parsed) ? parsed : [parsed]) {
                const playerType = operation?.variables?.playerType;
                if (typeof operation?.operationName === 'string' && operation.operationName.includes('PlaybackAccessToken')
                    && playerType && playerType !== OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                    replacedPlayerType = playerType;
                    operation.variables.playerType = OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE;
                }
            }
            if (!replacedPlayerType) return null;
            console.log(`[AD DEBUG] Replaced '${replacedPlayerType}' player type with '${OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE}' player type`);
            return JSON.stringify(parsed);
        };
        window.fetch = maskAsNative(function(url, init) {
            const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url instanceof Request ? url.url : '';
            if (requestUrl) {
                let gqlUrl;
                try { gqlUrl = new URL(requestUrl); } catch {}
                if (gqlUrl?.origin === 'https://gql.twitch.tv' && gqlUrl.pathname === '/gql' && !gqlUrl.username && !gqlUrl.password) {
                    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
                    let deviceId = headers.get('X-Device-Id');
                    if (typeof deviceId !== 'string') {
                        deviceId = headers.get('Device-ID');
                    }
                    if (typeof deviceId === 'string' && gql_device_id != deviceId) {
                        gql_device_id = deviceId;
                        postTwitchWorkerMessage('UboUpdateDeviceId', gql_device_id);
                    }
                    if (typeof headers.get('Client-Integrity') === 'string' && headers.get('Client-Integrity') !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = headers.get('Client-Integrity'));
                    }
                    if (typeof headers.get('Authorization') === 'string' && headers.get('Authorization') !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = headers.get('Authorization'));
                    }
                    if (!hasLoggedHeaders && gql_device_id && AuthorizationHeader) {
                        hasLoggedHeaders = true;
                        console.log('[AD DEBUG] GQL headers captured — DeviceId: ' + (gql_device_id ? 'yes' : 'no') + ', Auth: ' + (AuthorizationHeader ? 'yes' : 'no') + ', Integrity: ' + (ClientIntegrityHeader ? 'yes' : 'no'));
                    }
                    const fetchThis = this;
                    const finishGql = async (requestBody, fetchPromise) => {
                        const response = await fetchPromise;
                        return gqlRequestHasFetchAds(requestBody) ? neutralizeFetchAdsResponse(response) : response;
                    };
                    if (typeof init?.body === 'string') {
                        let nextInit = init;
                        if (OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                            const body = rewritePlaybackBody(init.body);
                            if (body !== null) nextInit = { ...init, body };
                        }
                        if (nextInit !== init || gqlRequestHasFetchAds(init.body)) {
                            return finishGql(init.body, realFetch.call(fetchThis, url, nextInit));
                        }
                    } else if (url instanceof Request && init?.body == null
                        && url.method !== 'GET' && url.method !== 'HEAD') {
                        return (async () => {
                            let text;
                            try { text = await url.clone().text(); } catch { return realFetch.call(fetchThis, url, init); }
                            let nextInit = init;
                            if (OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                                const body = rewritePlaybackBody(text);
                                if (body !== null) nextInit = { ...init, body };
                            }
                            return finishGql(text, realFetch.call(fetchThis, url, nextInit));
                        })();
                    }
                }
                if (requestUrl.includes('edge.ads.twitch.tv')) {
                    const csaiType = requestUrl.includes('bp=midroll') ? 'midroll' : requestUrl.includes('bp=preroll') ? 'preroll' : 'unknown';
                    if (!loggedCsaiTypes.has(csaiType)) {
                        loggedCsaiTypes.add(csaiType);
                        console.log('[AD DEBUG] CSAI ad request detected — type: ' + csaiType + ' (client-side ad insertion, not blockable via m3u8)');
                    }
                }
                if (shouldBlockVodAdRequest(requestUrl, 'fetch')) return Promise.reject(new TypeError('Failed to fetch'));
            }
            return realFetch.apply(this, arguments);
        }, 'fetch');
    }
    // Hide Twitch's ad break / Turbo promo / stream display ad overlays when we're already blocking ads
    function hideTwitchAdOverlays() {
        const blockingBreak = !!hideTwitchAdOverlays.adBreakActive;
        const hiddenStitched = hideTwitchAdOverlays.hiddenStitched || (hideTwitchAdOverlays.hiddenStitched = []);
        const hiddenSlots = hideTwitchAdOverlays.hiddenSlots || (hideTwitchAdOverlays.hiddenSlots = []);
        const primaryVideo = document.querySelector('[data-a-target="video-ref"] video')
            || document.querySelector('video[aria-label="Twitch video player"]')
            || null;
        const protectedSelector = '[data-a-target="video-ref"], video[aria-label="Twitch video player"], .video-player, .tas-adblock-overlay, aside#live-page-chat, .chat-shell';
        const matchesSel = (node, selector) => {
            if (!node) return false;
            if (typeof node.matches === 'function') {
                try { if (node.matches(selector)) return true; } catch {}
            }
            if (selector.startsWith('.') && String(node.className || '').split(/\s+/).includes(selector.slice(1))) return true;
            if (selector.startsWith('#') && node.id === selector.slice(1)) return true;
            if (selector === 'aside' && String(node.tagName || '').toLowerCase() === 'aside') return true;
            if (selector === 'aside#live-page-chat' && String(node.tagName || '').toLowerCase() === 'aside' && node.id === 'live-page-chat') return true;
            if (selector === 'body' && String(node.tagName || '').toLowerCase() === 'body') return true;
            if (selector === 'video' && String(node.tagName || '').toLowerCase() === 'video') return true;
            return false;
        };
        const containsProtected = el => {
            if (!el) return true;
            if (el === primaryVideo) return true;
            try { if (primaryVideo && typeof el.contains === 'function' && el.contains(primaryVideo)) return true; } catch {}
            try { if (el.querySelector?.(protectedSelector)) return true; } catch {}
            if (matchesSel(el, '.video-player') || matchesSel(el, '.chat-shell') || matchesSel(el, '.tas-adblock-overlay')
                || matchesSel(el, 'aside#live-page-chat')) return true;
            if ((el.getAttribute?.('data-a-target') || '') === 'video-ref') return true;
            if ((el.getAttribute?.('aria-label') || '') === 'Twitch video player') return true;
            return false;
        };
        const pageShellSelector = 'main, nav, [role="main"], [role="navigation"], .root-scrollable';
        const isPageShell = el => {
            if (!el) return false;
            const tag = String(el.tagName || '').toLowerCase();
            if (tag === 'html' || tag === 'body' || tag === 'main' || tag === 'nav' || el.id === 'root') return true;
            if (matchesSel(el, '.root-scrollable')) return true;
            const role = el.getAttribute?.('role') || '';
            return role === 'main' || role === 'navigation';
        };
        const containsPageShell = el => {
            try { return !!el?.querySelector?.(pageShellSelector); } catch { return false; }
        };
        const isExplicitAdContainer = el => {
            if (!el) return false;
            if ((el.getAttribute?.('aria-label') || '') === 'Advertisement') return true;
            if (String(el.getAttribute?.('data-a-target') || '').includes('ad-slot')) return true;
            return el.id === 'directory-banner' || el.id === 'directory-rectangle';
        };
        const wrapsHiddenAdVideo = el => {
            if (!el) return false;
            try { if (el.querySelector?.('[data-tas-ad-hidden]')) return true; } catch {}
            const stack = Array.from(el.children || []);
            while (stack.length) {
                const node = stack.pop();
                if (node?.dataset?.tasAdHidden) return true;
                if (node?.children?.length) stack.push(...node.children);
            }
            return false;
        };
        const climbSafeContainer = start => {
            let node = start;
            if (isExplicitAdContainer(node)) return node;
            while (node?.parentElement) {
                const parent = node.parentElement;
                if (containsProtected(parent) || matchesSel(parent, 'body') || matchesSel(parent, '#root')
                    || matchesSel(parent, 'aside') || matchesSel(parent, '.channel-root__right-column')
                    || matchesSel(parent, 'video') || matchesSel(parent, '.video-player')
                    || isPageShell(parent) || containsPageShell(parent)) break;
                node = parent;
                if (isExplicitAdContainer(node)) break;
            }
            return node;
        };
        const saveDisplay = el => {
            if (el.dataset.tasPrevDisplay !== undefined) return;
            el.dataset.tasPrevDisplay = el.style.display || '';
            el.dataset.tasPrevDisplayPriority = el.style.getPropertyPriority?.('display') || '';
        };
        const restoreDisplay = el => {
            const prev = el.dataset.tasPrevDisplay;
            const priority = el.dataset.tasPrevDisplayPriority;
            delete el.dataset.tasPrevDisplay;
            delete el.dataset.tasPrevDisplayPriority;
            if (prev) el.style.setProperty('display', prev, priority || '');
            else el.style.removeProperty('display');
        };
        const hideTracked = (el, list, marker) => {
            if (!el || el === primaryVideo || (primaryVideo && el.contains?.(primaryVideo))
                || el.querySelector?.('[data-a-target="video-ref"], video[aria-label="Twitch video player"], .video-player, .tas-adblock-overlay, aside#live-page-chat, .chat-shell')
                || containsProtected(el) || isPageShell(el) || containsPageShell(el)) return false;
            if (!el.dataset[marker]) {
                el.dataset[marker] = '1';
                saveDisplay(el);
                list.push(el);
            }
            el.style.setProperty('display', 'none', 'important');
            return true;
        };
        const hideSafe = (candidate, fallback, list, marker) => {
            if (hideTracked(candidate, list, marker)) return;
            if (fallback && fallback !== candidate) hideTracked(fallback, list, marker);
        };
        const restoreTracked = (list, marker) => {
            while (list.length) {
                const el = list.pop();
                if (!el?.dataset?.[marker]) continue;
                delete el.dataset[marker];
                restoreDisplay(el);
            }
        };
        // Hide stream display ad (SDA) wrapper
        const sdaElements = document.querySelectorAll('[data-test-selector="sda-wrapper"]');
        for (let i = 0; i < sdaElements.length; i++) {
            if (!sdaElements[i].dataset.tasHidden) {
                sdaElements[i].dataset.tasHidden = '';
                sdaElements[i].style.setProperty('display', 'none', 'important');
                if (!hideTwitchAdOverlays.loggedSdaHide) {
                    hideTwitchAdOverlays.loggedSdaHide = true;
                    console.log('[AD DEBUG] Hidden Twitch stream display ad');
                }
            }
        }
        if (blockingBreak) {
            const labels = document.querySelectorAll('[data-a-target="video-ad-label"], [data-test-selector="ad-banner-default-text"], [data-a-target="video-ad-countdown"]');
            for (let i = 0; i < labels.length; i++) {
                hideSafe(climbSafeContainer(labels[i]), labels[i], hiddenStitched, 'tasStitchedHidden');
            }
        } else {
            restoreTracked(hiddenStitched, 'tasStitchedHidden');
        }
        // Separate video-ad guard stays active on every tick, including outstream ads with no stitched markers.
        const twitchOwnedHost = host => {
            host = String(host || '').toLowerCase();
            return host === 'twitch.tv' || host.endsWith('.twitch.tv') || host.endsWith('.ttvnw.net');
        };
        const adCdnHost = host => {
            host = String(host || '').toLowerCase();
            return ['media-amazon.com', '2mdn.net', 'doubleclick.net', 'flashtalking.com', 'googlesyndication.com', 'amazon-adsystem.com']
                .some(suffix => host === suffix || host.endsWith('.' + suffix));
        };
        const adAriaText = value => typeof value === 'string' && value !== 'Twitch video player'
            && /\b(?:ads?|advertisement|sponsored)\b/i.test(value);
        const videoHasAdAria = vid => {
            if (adAriaText(vid.getAttribute?.('aria-label') || '')) return true;
            const labelledBy = vid.getAttribute?.('aria-labelledby') || '';
            if (!labelledBy) return false;
            return labelledBy.split(/\s+/).some(id => {
                const node = document.getElementById?.(id);
                return node && (adAriaText(node.getAttribute?.('aria-label')) || adAriaText(node.textContent));
            });
        };
        const isPlayerOwnedVideo = vid => {
            if (vid === primaryVideo) return true;
            if ((vid.getAttribute?.('aria-label') || '') === 'Twitch video player') return true;
            try { if (vid.closest?.('[data-a-target="video-ref"]')) return true; } catch {}
            return false;
        };
        const separateAdMatch = vid => {
            if (vid !== primaryVideo && isPlayerOwnedVideo(vid)) return '';
            if (vid === primaryVideo) return '';
            const vidSrc = vid.currentSrc || vid.src || vid.getAttribute?.('src') || '';
            let host = '';
            if (/^https?:/i.test(vidSrc)) {
                try { host = new URL(vidSrc, document.location.href).hostname.toLowerCase(); } catch {}
            }
            if (host && adCdnHost(host)) return host;
            if (videoHasAdAria(vid) && !(host && twitchOwnedHost(host))) return host || 'aria';
            return '';
        };
        const allVideos = document.getElementsByTagName('video');
        for (let i = 0; i < allVideos.length; i++) {
            const vid = allVideos[i];
            const adHost = vid !== primaryVideo ? separateAdMatch(vid) : '';
            if (adHost) {
                if (!vid.dataset.tasAdHidden) {
                    vid.dataset.tasWasMuted = vid.muted ? '1' : '0';
                    vid.dataset.tasAdHidden = '1';
                    saveDisplay(vid);
                    console.log('[AD DEBUG] Hidden separate Twitch video ad (' + adHost + ') — issue #249');
                }
                vid.style.setProperty('display', 'none', 'important');
                try { vid.muted = true; if (!vid.paused) vid.pause(); } catch {}
            } else if (vid.dataset.tasAdHidden) {
                const wasMuted = vid.dataset.tasWasMuted === '1';
                delete vid.dataset.tasAdHidden;
                delete vid.dataset.tasWasMuted;
                restoreDisplay(vid);
                try { vid.muted = wasMuted; } catch {}
                console.log('[AD DEBUG] Restored recycled <video> — source is no longer an ad (#249)');
            }
        }
        const liveSlots = [];
        const feedbackButtons = document.querySelectorAll('button[aria-label="Leave feedback for this Ad"]');
        for (let i = 0; i < feedbackButtons.length; i++) {
            const button = feedbackButtons[i];
            const slot = climbSafeContainer(button);
            const hideSlot = slot === button || isExplicitAdContainer(slot) || wrapsHiddenAdVideo(slot);
            const hidden = (hideSlot && hideTracked(slot, hiddenSlots, 'tasAdSlotHidden'))
                || (slot !== button && hideTracked(button, hiddenSlots, 'tasAdSlotHidden'));
            if (hidden) liveSlots.push(slot.dataset.tasAdSlotHidden ? slot : button);
        }
        for (let i = hiddenSlots.length - 1; i >= 0; i--) {
            if (!liveSlots.includes(hiddenSlots[i])) {
                const el = hiddenSlots.splice(i, 1)[0];
                if (el?.dataset?.tasAdSlotHidden) {
                    delete el.dataset.tasAdSlotHidden;
                    restoreDisplay(el);
                }
            }
        }
    }
    function updateAdblockBanner(data) {
        if (typeof window !== 'undefined' && window.__tasDiagnostics) {
            const current = window.__tasDiagnostics.current;
            if (!!data.hasAds !== current.inAdBreak) recordTASDiagnostic({ event: data.hasAds ? 'ad-start' : 'ad-end' });
            if (data.hasAds && data.activeBackupPlayerType && data.activeBackupPlayerType !== current.backup) {
                recordTASDiagnostic({ event: 'backup-selected', playerType: data.activeBackupPlayerType, quality: data.backupQuality || 'unknown' });
            }
        }
        const playerRootDiv = document.querySelector('.video-player');
        if (playerRootDiv != null) {
            let adBlockDiv = null;
            adBlockDiv = playerRootDiv.querySelector('.tas-adblock-overlay');
            if (adBlockDiv == null) {
                adBlockDiv = document.createElement('div');
                adBlockDiv.className = 'tas-adblock-overlay';
                adBlockDiv.style.pointerEvents = 'none';
                adBlockDiv.style.zIndex = '10';
                const notice = document.createElement('div');
                notice.className = 'player-adblock-notice';
                notice.setAttribute('role', 'status');
                notice.setAttribute('aria-live', 'polite');
                notice.style.cssText = 'color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px; pointer-events: none; z-index: 10;';
                const label = document.createElement('p');
                notice.appendChild(label);
                adBlockDiv.appendChild(notice);
                adBlockDiv.style.display = 'none';
                adBlockDiv.P = label;
                playerRootDiv.appendChild(adBlockDiv);
            }
            if (adBlockDiv != null) {
                twitchPlayerAndState = getCachedPlayerAndState();
                const isLive = twitchPlayerAndState?.state?.props?.content?.type === 'live';
                adBlockDiv.P.textContent = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + (data.isStrippingAdSegments ? ' (stripping)' : '') + (data.activeBackupPlayerType ? ' (' + data.activeBackupPlayerType + ')' : '');
                adBlockDiv.style.display = data.hasAds && isLive ? 'block' : 'none';
            }
        }
        hideTwitchAdOverlays.adBreakActive = !!data.hasAds;
        try { hideTwitchAdOverlays(); } catch {}
    }
    function monitorLiveStatus() {
        updateTASWorkerDiagnostic();
        twitchPlayerAndState = getCachedPlayerAndState();
        const isLive = twitchPlayerAndState?.state?.props?.content?.type === 'live';
        if (!isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        try { hideTwitchAdOverlays(); } catch {}
        setTimeout(monitorLiveStatus, 1000);
    }
    function getCachedPlayerAndState() {
        const video = twitchPlayerAndState?.player?.getHTMLVideoElement?.();
        if (!twitchPlayerAndState?.player?.core || !twitchPlayerAndState?.state || (video && video.isConnected === false)) {
            twitchPlayerAndState = getPlayerAndState();
        }
        return twitchPlayerAndState;
    }
    function getPlayerVideoElement() {
        const playerVideo = getCachedPlayerAndState()?.player?.getHTMLVideoElement?.();
        if (playerVideo && playerVideo.isConnected !== false && !playerVideo.dataset?.tasAdHidden) return playerVideo;
        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            if (videos[i].isConnected !== false && !videos[i].dataset?.tasAdHidden) return videos[i];
        }
        return null;
    }
    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) {
                    return result;
                }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            let reactRootNode = null;
            const rootNode = document.querySelector('#root');
            if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
                reactRootNode = rootNode._reactRootContainer._internalRoot.current;
            }
            if (reactRootNode == null && rootNode != null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer') || x.startsWith('__reactFiber'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        // Primary: named property lookup
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        // Fallback: structural match if Twitch obfuscates property names
        if (!player) {
            player = findReactNode(reactRootNode, node => node.getHTMLVideoElement && node.getBufferDuration && node.core?.state);
        }
        // Primary: named property lookup
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        // Fallback: structural match — setSrc exists but setInitialPlaybackSettings was renamed
        const playerStateFallback = !playerState ? findReactNode(reactRootNode, node => node.setSrc && node.setStreamManagerNode && !node.getHTMLVideoElement) : null;
        // Fallback 2: TTV-AB's approach — videoPlayerInstance with playerMode
        const playerStateFallback2 = !playerState && !playerStateFallback ? findReactNode(reactRootNode, node => node.state?.videoPlayerInstance?.playerMode !== undefined)?.state?.videoPlayerInstance : null;
        const finalPlayerState = playerState || playerStateFallback || playerStateFallback2;
        return  {
            player: player,
            state: finalPlayerState
        };
    }
    // A fixed saved quality is pinned across a reload. Under Auto Twitch saves {"default":"auto"}; writing the
    // rendition Auto had picked over it left the reloaded player stuck there (ryanbr#342).
    function isFixedQualityPreference(raw) {
        try {
            if (typeof raw !== 'string' || !raw) return false;
            const parsed = JSON.parse(raw);
            const group = parsed && typeof parsed === 'object' ? parsed.default : parsed;
            return typeof group === 'string' && group.trim() !== '' && group.trim().toLowerCase() !== 'auto';
        } catch {
            return false;
        }
    }
    function reloadTwitchPlayer(isPausePlay, reloadKind) {
        recordTASDiagnostic({ event: isPausePlay ? 'pause-play' : 'reload-request', reason: reloadKind || 'normal' });
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            console.log('Could not find react root');
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player) {
            console.log('Could not find player');
            return;
        }
        if (!playerState) {
            console.log('Could not find player state');
            return;
        }
        if (player.isPaused() || player.core?.paused) {
            return;
        }
        // Reload cooldown — skip if last reload was too recent (breaks CSAI cascades).
        // Early reloads (worker-triggered thin-cache / freeze-recovery fast path) bypass
        // the gate but still update bookkeeping so 3+ rapid early reloads still escalate
        // the cooldown the same way buffer-monitor reloads would.
        if (!isPausePlay && ReloadCooldownSeconds > 0) {
            const now = Date.now();
            const cooldownMs = ReloadCooldownSeconds * 1000;
            const isEarly = reloadKind === 'early';
            if (lastReloadTimestamp && now - lastReloadTimestamp < cooldownMs) {
                if (!isEarly) {
                    console.log('[AD DEBUG] Skipping reload — cooldown active (' + Math.round((cooldownMs - (now - lastReloadTimestamp)) / 1000) + 's remaining)');
                    return;
                }
                console.log('[AD DEBUG] Bypassing cooldown for early reload (thin-cache fast path) — ' + Math.round((cooldownMs - (now - lastReloadTimestamp)) / 1000) + 's would have remained');
            }
            // Auto-escalate: if 3+ reloads in 5 minutes, triple the cooldown
            reloadTimestamps.push(now);
            const fiveMinAgo = now - 300000;
            while (reloadTimestamps.length > 0 && reloadTimestamps[0] < fiveMinAgo) { reloadTimestamps.shift(); }
            if (reloadTimestamps.length >= 3 && ReloadCooldownSeconds < 90) {
                EscalatedFromCooldown = ReloadCooldownSeconds;
                ReloadCooldownSeconds = 90;
                console.log('[AD DEBUG] Auto-escalated reload cooldown to 90s (3+ reloads in 5 minutes)');
            } else if (EscalatedFromCooldown !== null && reloadTimestamps.length < 3) {
                console.log('[AD DEBUG] De-escalated reload cooldown back to ' + EscalatedFromCooldown + 's (burst subsided)');
                ReloadCooldownSeconds = EscalatedFromCooldown;
                EscalatedFromCooldown = null;
            }
            lastReloadTimestamp = now;
        }
        if (isPausePlay) {
            player.pause();
            player.play()?.catch?.(() => {});
            return;
        }
        if (document.pictureInPictureElement) {
            // Downgrade to pause/play to preserve PiP — setSrc exits PiP
            player.pause();
            player.play()?.catch?.(() => {});
            console.log('[AD DEBUG] Downgraded reload to pause/play to preserve PiP');
            return;
        }
        const lsKeyQuality = 'video-quality';
        const lsKeyMuted = 'video-muted';
        const lsKeyVolume = 'volume';
        const lsKeyLowLatency = 'lowLatencyModeEnabled';// Preserve user's low-latency toggle across reloads (TTV-AB parity)
        const lsKeyPersistence = 'persistenceEnabled';// Preserve autoplay/persistence toggle across reloads (TTV-AB parity)
        let currentQualityLS = null;
        let currentMutedLS = null;
        let currentVolumeLS = null;
        let currentLowLatencyLS = null;
        let currentPersistenceLS = null;
        try {
            currentQualityLS = localStorage.getItem(lsKeyQuality);
            currentMutedLS = localStorage.getItem(lsKeyMuted);
            currentVolumeLS = localStorage.getItem(lsKeyVolume);
            currentLowLatencyLS = localStorage.getItem(lsKeyLowLatency);
            currentPersistenceLS = localStorage.getItem(lsKeyPersistence);
            if (localStorageHookFailed && player?.core?.state) {
                localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                localStorage.setItem(lsKeyVolume, player.core.state.volume);
            }
            if (player?.core?.state?.quality?.group && isFixedQualityPreference(currentQualityLS)) {
                localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
            }
        } catch {}
        // Pre-mute through hard reload (setSrc always tears down MSE) to hide the audio
        // click at the MSE discontinuity boundary. Restored on `canplay` with 1500ms cap.
        try {
            const v = getPlayerVideoElement();
            if (v && !v.muted) {
                v.muted = true;
                // Multi-event restore: canplay/playing/loadeddata — first-fired wins.
                let done = false;
                const restore = () => {
                    if (done) return;
                    done = true;
                    document.removeEventListener('canplay', listener, true);
                    document.removeEventListener('playing', listener, true);
                    document.removeEventListener('loadeddata', listener, true);
                    try {
                        const cur = getPlayerVideoElement();
                        if (cur) cur.muted = false;
                    } catch {}
                };
                const listener = (e) => {
                    if (e.target && e.target.tagName === 'VIDEO') restore();
                };
                document.addEventListener('canplay', listener, true);
                document.addEventListener('playing', listener, true);
                document.addEventListener('loadeddata', listener, true);
                setTimeout(restore, 4000);// Bumped 2500ms → 4000ms for Edge slow-init slack.
            }
        } catch {}
        playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        player.play()?.catch?.(() => {});
        // Always restore muted/volume state after reload — Chrome autoplay policy can force muted.
        // Block must always run: if Twitch hasn't written LS values yet (fresh session, private mode,
        // cleared cache), the video still needs unmute after Chrome's autoplay mute on reload.
        {
            setTimeout(() => {
                try {
                    if (currentQualityLS) {
                        localStorage.setItem(lsKeyQuality, currentQualityLS);
                    }
                    if (currentMutedLS) {
                        localStorage.setItem(lsKeyMuted, currentMutedLS);
                    }
                    if (currentVolumeLS) {
                        localStorage.setItem(lsKeyVolume, currentVolumeLS);
                    }
                    if (currentLowLatencyLS !== null) {
                        localStorage.setItem(lsKeyLowLatency, currentLowLatencyLS);
                    }
                    if (currentPersistenceLS !== null) {
                        localStorage.setItem(lsKeyPersistence, currentPersistenceLS);
                    }
                    const video = getPlayerVideoElement();
                    // Respect user's mute intent: only force-unmute if LS didn't say mute.
                    // Twitch writes video-muted as '{"default":true}' when user muted via UI;
                    // Chrome autoplay policy can mute even if user didn't (no LS signal).
                    const userIntendedMute = currentMutedLS && currentMutedLS.includes('"default":true');
                    if (video && video.muted && !userIntendedMute) {
                        video.muted = false;
                    }
                } catch {}
            }, 3000);
        }
    }
    // Observational only: these helpers never request recovery or export request data.
    function getTASWorkerStatus() {
        try {
            const worker = getPlayerAndState()?.player?.core?.worker;
            if (!worker || typeof worker.postMessage !== 'function') return 'unknown';
            return hookWindowWorker.workers?.get(worker) || 'possible-miss';
        } catch { return 'unknown'; }
    }
    function updateTASWorkerDiagnostic() {
        recordTASDiagnostic({ event: 'worker-status', status: getTASWorkerStatus() });
    }
    function acceptTASWorkerReady(worker, data) {
        if (data?.key !== 'TASWorkerReady' || data.value !== 1 || !hookWindowWorker.workers?.has(worker)) return false;
        hookWindowWorker.workers.set(worker, 'confirmed');
        updateTASWorkerDiagnostic();
        return true;
    }
    function reportTASRequest(stage, outcome, status, startedAt) {
        try {
            postMessage({ key: 'TASDiagnostic', event: 'request-outcome', stage, outcome, status,
                durationMs: Math.max(0, Date.now() - startedAt) });
        } catch {} // Diagnostics must not alter a request's result or exception.
    }
    function classifyTASTokenResponse(status, body) {
        if (status !== 200) return 'http-error';
        try {
            const parsed = JSON.parse(body);
            const token = parsed?.data?.streamPlaybackAccessToken || parsed?.streamPlaybackAccessToken;
            if (token && typeof token.signature === 'string' && typeof token.value === 'string') return 'ok';
            return parsed?.errors ? 'api-error' : 'invalid-response';
        } catch { return 'invalid-response'; }
    }
    function describeTASDiagnostic(event) {
        if (event.event === 'worker-status') return 'Worker interception: ' + event.status + ' (initialization only)';
        if (event.event === 'request-outcome') return event.stage + ': ' + event.outcome
            + (event.status ? ' (HTTP ' + event.status + ')' : '')
            + (Number.isFinite(event.durationMs) ? ' / ' + Math.round(event.durationMs) + ' ms' : '');
        return null;
    }
    function getTASDiagnosticState() {
        if (typeof window === 'undefined') return null;
        return window.__tasDiagnostics || (window.__tasDiagnostics = { script: 'video-swap-new', version: '1.112',
            startedAt: Date.now(), events: [], current: { backup: 'none', quality: 'unknown', recovery: 'none', inAdBreak: false }, render() {} });
    }
    function getTASDiagnostics() {
        const state = getTASDiagnosticState();
        if (!state) return null;
        return {
            schemaVersion: 1, evidence: 'local diagnostic events; not proof of live playback',
            script: state.script, version: state.version,
            elapsedMs: Math.max(0, Date.now() - state.startedAt),
            current: { ...state.current, workerStatus: getTASWorkerStatus() }, events: state.events.map(event => ({ ...event }))
        };
    }
    function recordTASDiagnostic(data) {
        try {
            const state = getTASDiagnosticState();
            if (!state) return;
            const allowedEvents = ['worker-status', 'request-outcome', 'backup-attempt', 'backup-selected', 'ad-start', 'ad-end', 'reload-request', 'pause-play', 'worker-error'];
            if (!allowedEvents.includes(data.event)) return;
            if (data.event === 'worker-status') {
                if (!['confirmed', 'intercepted', 'unknown', 'possible-miss'].includes(data.status)) return;
                if (state.current.workerStatus === data.status) return;
            }
            if (data.event === 'request-outcome') {
                if (!['token', 'master', 'media'].includes(data.stage)
                    || !['ok', 'http-ok', 'http-error', 'invalid-response', 'api-error', 'timeout', 'aborted', 'network-error', 'body-error'].includes(data.outcome)) return;
                const status = Number.isInteger(data.status) && data.status >= 100 && data.status <= 599 ? data.status : null;
                const previous = state.events.at(-1);
                if (previous?.event === data.event && previous.stage === data.stage && previous.outcome === data.outcome
                    && previous.status === status && Date.now() - state.startedAt - previous.atMs < 5000) return;
            }
            const entry = { atMs: Math.max(0, Date.now() - state.startedAt), event: data.event };
            if (data.event === 'worker-status') {
                entry.status = data.status;
                state.current.workerStatus = entry.status;
            }
            if (data.event === 'request-outcome') {
                entry.stage = data.stage;
                entry.outcome = data.outcome;
                entry.status = Number.isInteger(data.status) && data.status >= 100 && data.status <= 599 ? data.status : null;
                state.current.lastRequest = entry.stage + ': ' + entry.outcome;
            }
            if (data.playerType !== undefined) {
                entry.playerType = ['popout', 'embed', 'site', 'mobile_web', 'autoplay'].includes(data.playerType) ? data.playerType : 'unknown';
            }
            if (data.quality !== undefined) entry.quality = /^\d{1,5}x\d{1,5}$/.test(data.quality) ? data.quality : 'unknown';
            if (Number.isFinite(data.durationMs)) entry.durationMs = Math.min(60000, Math.max(0, data.durationMs));
            if (data.event === 'reload-request') {
                entry.reason = ['early', 'worker-error', 'normal'].includes(data.reason) ? data.reason : 'normal';
                state.current.recovery = entry.reason;
            }
            if (data.event === 'backup-selected') {
                state.current.backup = entry.playerType || 'unknown';
                state.current.quality = entry.quality || 'unknown';
            }
            if (data.event === 'ad-start' || data.event === 'ad-end') {
                state.current.inAdBreak = data.event === 'ad-start';
                state.current.backup = 'none';
                state.current.quality = 'unknown';
            }
            state.events.push(entry);
            if (state.events.length > 100) state.events.shift();
            state.render();
        } catch {} // Passive diagnostics cannot interrupt playback.
    }
    function parseTASSettingNumber(value) {
        const text = value?.trim();
        return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
    }
    function initializeTASControls(script, version) {
        if (!document.body) return;
        const state = getTASDiagnosticState();
        if (state.controlsReady) return;
        state.controlsReady = true;
        state.script = script;
        state.version = version;
        const host = document.createElement('div');
        host.id = 'tas-controls';
        host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483646';
        const root = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = `
            :host { font: 14px/1.5 system-ui, sans-serif; color: #eee; }
            button, input, select { font: inherit; }
            button { padding: 8px 12px; min-height: 36px; cursor: pointer; }
            button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 3px solid #72bcff; outline-offset: 2px; }
            dialog { color: #eee; background: #202024; border: 1px solid #777; border-radius: 8px; padding: 24px; width: min(460px, calc(100vw - 64px)); max-height: calc(100dvh - 64px); overflow: auto; }
            dialog::backdrop { background: rgb(0 0 0 / 65%); }
            h2 { margin: 0 0 12px; font-size: 20px; }
            label { display: block; margin-top: 12px; }
            label.toggle { display: flex; align-items: center; gap: 8px; min-height: 32px; }
            input[type=checkbox] { width: 18px; height: 18px; flex: none; }
            summary { cursor: pointer; padding: 12px 0; }
            input:not([type=checkbox]), select, textarea { display: block; box-sizing: border-box; width: 100%; padding: 6px; }
            small { display: block; color: #ccc; }
            .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
            #details { background: #202024; padding: 8px; max-width: 320px; margin-bottom: 8px; }
            #feedback { min-height: 1.5em; }
            #feedback:empty { min-height: 0; margin: 0; }
            #playback-improvements ul { margin: 0 0 8px; padding-inline-start: 24px; }
            #event-list { max-height: 180px; overflow: auto; padding-left: 24px; }
            #bug-report { min-height: 180px; font: 12px/1.4 monospace; }
        `;
        root.appendChild(style);
        const create = (tag, parent, text) => {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            parent.appendChild(node);
            return node;
        };
        const details = create('div', root);
        details.id = 'details';
        details.hidden = true;
        const trigger = create('button', root, 'Ad blocker settings');
        trigger.type = 'button';
        trigger.setAttribute('aria-keyshortcuts', 'Alt+Shift+A');
        trigger.title = 'Open settings (Alt+Shift+A)';
        const dialog = create('dialog', root);
        dialog.setAttribute('aria-labelledby', 'tas-title');
        create('h2', dialog, 'Ad blocker settings').id = 'tas-title';
        create('p', dialog, script + ' ' + version + '. Changes apply after reloading Twitch.');
        const form = create('form', dialog);
        const definitions = [
            ['playerType', 'Token player type', 'popout', ['popout', 'embed', 'site', 'mobile_web', 'autoplay'], 'Autoplay may limit quality to 360p.'],
            ['reloadPlayerAfterAd', 'Prefer a reload after ads', true, 'boolean', 'Required recovery resets can still run when disabled.'],
            ['pinBackupPlayerType', 'Prefer the last working backup', script === 'vaft', 'boolean'],
            ['hideAdOverlay', 'Hide the blocking-ads banner', false, 'boolean'],
            ['showDiagnostics', 'Show backup and recovery status', false, 'boolean'],
            ['settingsButtonPosition', 'Settings button position', 'bottom-right', ['bottom-right', 'bottom-left', 'top-right', 'top-left']],
            ['hideSettingsButton', 'Hide settings button', false, 'boolean', 'Press Alt+Shift+A to reopen settings, including when the button is hidden.'],
            ['reloadCooldownSeconds', 'Reload cooldown in seconds', 30, [0, 3600, 1], '0 disables the cooldown.'],
            ['earlyReloadPollThreshold', 'Early reload poll threshold', script === 'vaft' ? 3 : 5, [0, 100, 1], '0 disables early reloads. A thin recovery cache can trigger sooner.']
        ];
        if (script === 'vaft') definitions.push(
            ['driftCorrectionRate', 'Catch-up playback speed', 1.1, [0, 2, 0.05], '0 disables catch-up.'],
            ['preferLowQualityBackup', 'Allow low-quality backup recovery', true, 'boolean'],
            ['backupSwapFirst', 'Try backup streams before stripping', true, 'boolean'],
            ['fastAutoplayFirstTry', 'Reuse a successful autoplay fallback', true, 'boolean'],
            ['recoverFromSilentMute', 'Recover from silent player muting', true, 'boolean'],
            ['disableAdSpoofing', 'Disable ad-completion spoofing', true, 'boolean'],
            ['disablePostBreakWedge', 'Disable post-break video recovery', false, 'boolean'],
            ['disableReloadCap', 'Allow unlimited recovery reloads', false, 'boolean'],
            ['iosSoftReload', 'Preserve the player on Apple touch devices', true, 'boolean']
        );
        let advanced;
        const fields = definitions.map(([key, title, fallback, type, hint], index) => {
            if (index === 9) {
                advanced = create('details', form);
                create('summary', advanced, 'Advanced recovery settings');
            }
            const parent = advanced || form;
            const id = 'tas-' + key;
            const label = create('label', parent, title);
            label.htmlFor = id;
            const input = create(Array.isArray(type) && typeof type[0] === 'string' ? 'select' : 'input', parent);
            input.id = id;
            if (type === 'boolean') { input.type = 'checkbox'; label.className = 'toggle'; label.prepend(input); }
            else if (input.tagName === 'SELECT') {
                for (const value of type) { const option = create('option', input, value); option.value = value; }
            } else {
                input.type = 'number'; input.min = type[0]; input.max = type[1]; input.step = type[2]; input.required = true;
            }
            if (hint) {
                const help = create('small', parent, hint);
                help.id = id + '-hint'; input.setAttribute('aria-describedby', help.id);
            }
            return { key, fallback, type, input };
        });
        const feedback = create('p', form);
        feedback.id = 'feedback'; feedback.setAttribute('role', 'status');
        const improvements = create('details', form);
        improvements.id = 'playback-improvements';
        create('summary', improvements, 'Recent playback improvements');
        const changes = create('ul', improvements);
        create('li', changes, 'If a readable playlist fails processing, Twitch receives the original playlist.');
        create('li', changes, 'Player reloads keep the Auto quality setting.');
        if (script === 'vaft') {
            create('li', changes, 'Backup streams are requested signed out, and three more backup types are tried.');
            create('li', changes, 'Ad breaks end when Twitch marks the stream live again.');
            create('li', changes, 'FrankerFaceZ scroll-wheel volume changes survive player reloads.');
        } else {
            create('li', changes, 'The player gets the URL and codec of the selected backup rendition.');
            create('li', changes, 'Optional playlist requests have an eight-second deadline, including the body read.');
        }
        const timeline = create('details', form);
        timeline.id = 'timeline';
        create('summary', timeline, 'Playback timeline (last 20 events)');
        create('small', timeline, 'Worker confirmation means hook initialization, not guaranteed filtering. Request outcomes do not prove media playback.');
        const eventList = create('ol', timeline);
        eventList.id = 'event-list';
        const bugReport = create('details', form);
        bugReport.id = 'bug-report-panel';
        create('summary', bugReport, 'Preview shareable bug report');
        const reportText = create('textarea', bugReport);
        reportText.id = 'bug-report';
        reportText.readOnly = true;
        reportText.rows = 12;
        const copyReport = create('button', bugReport, 'Copy report');
        copyReport.type = 'button';
        copyReport.hidden = true;
        const actions = create('div', form); actions.className = 'actions';
        const save = create('button', actions, 'Save settings'); save.type = 'submit';
        const reset = create('button', actions, 'Reset these settings'); reset.type = 'button';
        const download = create('button', actions, 'Export diagnostics'); download.type = 'button';
        const exportSettings = create('button', actions, 'Export settings'); exportSettings.type = 'button';
        const importSettings = create('button', actions, 'Import settings'); importSettings.type = 'button';
        const settingsFile = create('input', actions);
        settingsFile.type = 'file';
        settingsFile.accept = 'application/json,.json';
        settingsFile.hidden = true;
        const close = create('button', actions, 'Close'); close.type = 'button';
        const storageKey = key => 'twitchAdSolutions_' + key;
        const populate = defaults => {
            for (const field of fields) {
                const stored = defaults ? null : localStorage.getItem(storageKey(field.key));
                const value = stored ?? field.fallback;
                if (field.type === 'boolean') field.input.checked = String(value) === 'true';
                else field.input.value = value;
            }
        };
        state.render = () => {
            details.textContent = 'Backup: ' + state.current.backup + ' | Quality: ' + state.current.quality
                + ' | Worker: ' + (state.current.workerStatus || 'unknown')
                + ' | Last request: ' + (state.current.lastRequest || 'none')
                + ' | Last recovery request: ' + state.current.recovery;
            eventList.replaceChildren();
            const recentEvents = state.events.slice(-20).reverse();
            if (!recentEvents.length) {
                create('li', eventList, 'No playback events yet.');
                return;
            }
            for (const event of recentEvents) {
                const seconds = (Math.max(0, Number(event.atMs) || 0) / 1000).toFixed(1) + 's';
                let description = event.event;
                if (event.event === 'backup-selected') description = 'Backup selected: ' + event.playerType + ' / ' + event.quality;
                else if (event.event === 'backup-attempt') description = 'Backup attempted: ' + event.playerType;
                else if (event.event === 'ad-start') description = 'Ad break started';
                else if (event.event === 'ad-end') description = 'Ad break ended';
                else if (event.event === 'reload-request') description = 'Recovery requested: ' + event.reason;
                else if (event.event === 'reload-start') description = 'Player reload started (attempt ' + event.attempt + ')';
                else if (event.event === 'recovery-finished') description = event.success
                    ? 'Recovery finished: playback progress observed' : 'Recovery finished: ' + event.reason;
                else if (event.event === 'recovery-blocked') description = 'Recovery blocked: ' + event.reason;
                else if (event.event === 'pause-intent') description = 'Pause intent: ' + event.source;
                else if (event.event === 'pause-intent-cleared') description = 'Pause intent cleared: ' + event.reason;
                else if (event.event === 'pause-play') description = 'Player pause/play requested';
                else if (event.event === 'worker-error') description = 'Worker error observed';
                else if (event.event === 'page-refresh') description = 'Page refresh requested';
                create('li', eventList, seconds + ' — ' + (describeTASDiagnostic(event) || description));
            }
        };
        let previousFocus;
        const show = () => {
            if (dialog.open) return;
            previousFocus = root.activeElement || document.activeElement;
            feedback.textContent = '';
            try { populate(false); } catch { feedback.textContent = 'Browser storage is unavailable. Settings cannot be saved.'; }
            dialog.showModal();
        };
        trigger.addEventListener('click', show);
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => {
            if (previousFocus?.isConnected && previousFocus !== document.body && previousFocus !== host
                && !dialog.contains(previousFocus) && (previousFocus !== trigger || !trigger.hidden)) {
                previousFocus.focus();
            } else if (!trigger.hidden) {
                trigger.focus();
            }
        });
        document.addEventListener('keydown', event => {
            const target = event.composedPath()[0];
            if (event.repeat || event.isComposing || target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return;
            if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyA') {
                event.preventDefault();
                show();
            }
        });
        const applyPresentation = () => {
            const position = localStorage.getItem(storageKey('settingsButtonPosition'));
            const left = position === 'bottom-left' || position === 'top-left';
            const top = position === 'top-left' || position === 'top-right';
            host.style.left = left ? '12px' : 'auto';
            host.style.right = left ? 'auto' : '12px';
            host.style.top = top ? '12px' : 'auto';
            host.style.bottom = top ? 'auto' : '12px';
            trigger.hidden = localStorage.getItem(storageKey('hideSettingsButton')) === 'true';
            details.hidden = localStorage.getItem(storageKey('showDiagnostics')) !== 'true';
        };
        const persist = defaults => {
            const snapshot = new Map();
            try {
                for (const field of fields) snapshot.set(storageKey(field.key), localStorage.getItem(storageKey(field.key)));
                for (const field of fields) {
                    const key = storageKey(field.key);
                    if (defaults) localStorage.removeItem(key);
                    else localStorage.setItem(key, field.type === 'boolean' ? String(field.input.checked) : field.input.value);
                }
                applyPresentation();
                if (defaults) populate(true);
                feedback.textContent = 'Settings ' + (defaults ? 'reset' : 'saved') + '. Reload Twitch to apply playback changes.';
            } catch {
                for (const [key, value] of snapshot) {
                    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Storage can remain unavailable. */ }
                }
                feedback.textContent = 'Could not save settings. Browser storage is unavailable.';
            }
        };
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (form.reportValidity()) persist(false);
        });
        reset.addEventListener('click', () => persist(true));
        download.addEventListener('click', () => {
            const report = getTASDiagnostics();
            const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
            const link = create('a', root);
            link.href = url; link.download = 'twitch-ad-solutions-diagnostics.json'; link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        const downloadJson = (filename, value) => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
            const link = create('a', root);
            link.href = url; link.download = filename; link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        };
        const formatEvent = event => {
            const seconds = (Math.max(0, Number(event.atMs) || 0) / 1000).toFixed(1) + 's';
            const label = event.event === 'backup-selected' ? 'Backup selected: ' + event.playerType + ' / ' + event.quality
                : event.event === 'ad-start' ? 'Ad break started'
                    : event.event === 'ad-end' ? 'Ad break ended'
                        : event.event === 'reload-request' ? 'Recovery requested: ' + event.reason
                            : event.event === 'reload-start' ? 'Player reload started (attempt ' + event.attempt + ')'
                                : event.event === 'recovery-finished' ? (event.success ? 'Recovery finished: playback progress observed' : 'Recovery finished: ' + event.reason)
                                    : event.event === 'recovery-blocked' ? 'Recovery blocked: ' + event.reason
                                        : event.event === 'pause-intent' ? 'Pause intent: ' + event.source
                                            : event.event === 'pause-intent-cleared' ? 'Pause intent cleared: ' + event.reason
                                                : event.event === 'backup-attempt' ? 'Backup attempted: ' + event.playerType
                                                    : event.event === 'pause-play' ? 'Player pause/play requested'
                                                        : event.event === 'page-refresh' ? 'Page refresh requested'
                                                            : 'Worker error observed';
            return seconds + ' — ' + (describeTASDiagnostic(event) || label);
        };
        const generateBugReport = () => {
            const report = getTASDiagnostics();
            const safeEvents = report.events.slice(-20).map(event => ({
                atMs: event.atMs, event: event.event, playerType: event.playerType, quality: event.quality,
                stage: event.stage, outcome: event.outcome, status: event.status, durationMs: event.durationMs,
                reason: event.reason, attempt: event.attempt, success: event.success, source: event.source
            }));
            const scriptChoice = script + (TAS_INSTALL_METHOD === 'uBlock Origin' ? ' (uBlock Origin)' : ' (userscript)');
            reportText.value = [
                '### Before submitting, please check',
                '',
                '- [ ] I am using the latest version (not a permalink)',
                '- [ ] I have restarted my browser / disabled and re-enabled uBlock Origin',
                '- [ ] I have checked [Known Extension Conflicts](https://github.com/ryanbr/TwitchAdSolutions/blob/master/README.md#known-extension-conflicts)',
                '',
                '### Which script are you using?',
                '',
                scriptChoice,
                '',
                '### Script version',
                '',
                script + ' ' + report.version,
                '',
                '### Browser',
                '',
                'Please fill in (not collected by the script).',
                '',
                '### Install method',
                '',
                TAS_INSTALL_METHOD === 'userscript'
                    ? 'Please fill in your userscript manager (not detected by the script).'
                    : TAS_INSTALL_METHOD,
                '',
                '### What happened?',
                '',
                'Please describe what you saw and what you expected.',
                '',
                '**Local diagnostic summary** (local diagnostic events; not proof of live playback):',
                '- Elapsed: ' + (report.elapsedMs / 1000).toFixed(1) + ' seconds',
                '',
                '**Current status:**',
                '```json',
                JSON.stringify(report.current, null, 2),
                '```',
                ...(report.playback ? [
                    '',
                    '**Playback snapshot:**',
                    '```json',
                    JSON.stringify(report.playback, null, 2),
                    '```'
                ] : []),
                '',
                '**Recent events (oldest first):**',
                ...(safeEvents.length ? safeEvents.map(event => '- ' + formatEvent(event)) : ['- None recorded.']),
                '',
                '### Console output',
                '',
                '```shell',
                'Not collected. This report does not read browser console output.',
                '```',
                '',
                '### Other Twitch extensions installed',
                '',
                'Please list any other Twitch-related extensions (not detected by the script).',
                '',
                '### Troubleshooting',
                '',
                '- [ ] I have disabled ALL other Twitch-related extensions and the issue still occurs',
                '- [ ] Issue persists after clearing browser cache and restarting',
                '- [ ] Issue does NOT occur without the script installed',
                '',
                '> Review and complete this report before sharing. It contains no channel name, playlist URL, token, or request header.'
            ].join('\n');
            bugReport.open = true;
            copyReport.hidden = false;
        };
        copyReport.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(reportText.value);
                feedback.textContent = 'Bug report copied. Review it before sharing.';
            } catch {
                reportText.focus();
                reportText.select();
                feedback.textContent = 'Clipboard unavailable. The report is selected; copy it manually after reviewing.';
            }
        });
        const validSettingValue = (field, value) => {
            if (value === null) return null;
            if (typeof value !== 'string') throw new Error('Settings values must be strings or null.');
            if (field.type === 'boolean') {
                if (value !== 'true' && value !== 'false') throw new Error('Invalid value for ' + field.key + '.');
            } else if (Array.isArray(field.type) && typeof field.type[0] === 'string') {
                if (!field.type.includes(value)) throw new Error('Invalid value for ' + field.key + '.');
            } else {
                const number = parseTASSettingNumber(value);
                const [min, max, step] = field.type;
                const steps = (number - min) / step;
                if (!Number.isFinite(number) || number < min || number > max
                    || Math.abs(steps - Math.round(steps)) > 1e-8) throw new Error('Invalid value for ' + field.key + '.');
                return String(number);
            }
            return value;
        };
        exportSettings.addEventListener('click', () => {
            try {
                const settings = Object.fromEntries(fields.map(field =>
                    [field.key, validSettingValue(field, localStorage.getItem(storageKey(field.key)))]));
                downloadJson('twitch-ad-solutions-settings.json', { schemaVersion: 1, script, settings });
                feedback.textContent = 'Settings backup downloaded.';
            } catch {
                feedback.textContent = 'Could not export settings. A saved value is invalid or browser storage is unavailable.';
            }
        });
        importSettings.addEventListener('click', () => settingsFile.click());
        settingsFile.addEventListener('change', async () => {
            const file = settingsFile.files?.[0];
            settingsFile.value = '';
            if (!file) return;
            const snapshot = new Map();
            try {
                if (file.size > 65536) throw new Error('Settings backup is too large to import.');
                const backup = JSON.parse(await file.text());
                if (!backup || backup.schemaVersion !== 1 || backup.script !== script
                    || !backup.settings || typeof backup.settings !== 'object' || Array.isArray(backup.settings)) {
                    throw new Error('This is not a compatible settings backup for ' + script + '.');
                }
                const byKey = new Map(fields.map(field => [field.key, field]));
                const settings = Object.entries(backup.settings).map(([key, value]) => {
                    if (!byKey.has(key)) throw new Error('Unknown setting: ' + key + '.');
                    return [key, validSettingValue(byKey.get(key), value)];
                });
                for (const field of fields) snapshot.set(storageKey(field.key), localStorage.getItem(storageKey(field.key)));
                for (const [key, value] of settings) {
                    if (value === null) localStorage.removeItem(storageKey(key));
                    else localStorage.setItem(storageKey(key), value);
                }
                populate(false);
                applyPresentation();
                feedback.textContent = 'Settings imported. Reload Twitch to apply playback changes.';
            } catch (error) {
                for (const [key, value] of snapshot) {
                    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Storage can remain unavailable. */ }
                }
                feedback.textContent = error instanceof Error ? error.message : 'Could not import settings.';
            }
        });
        const generateReport = create('button', actions, 'Generate bug report');
        generateReport.type = 'button';
        generateReport.addEventListener('click', generateBugReport);
        document.body.appendChild(host);
        try { applyPresentation(); } catch { /* Settings remain accessible without storage. */ }
        updateTASWorkerDiagnostic();
        state.render();
        window.twitchAdSolutionsTools = { openSettings: show, diagnostics: getTASDiagnostics };
    }
    function onContentLoaded() {
        initializeTASControls('video-swap-new', '1.112');
        if (document.getElementById('seventv-extension')) {
            console.log('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
        // Resume the player on tab focus if Twitch paused it during an ad on a hidden tab.
        // Previously also spoofed document.hidden / visibilityState / hasFocus / mozHidden /
        // webkitHidden and swallowed the events on the capture phase. That broke other
        // extensions that key off real visibility (e.g. BetterTTV "Mute Invisible Player").
        // Resume-on-focus alone is enough to keep playback alive across hidden→visible
        // transitions during ads. Sync'd with TTV-AB v6.5.0.
        let hiddenPlayback = null;
        const playbackChannel = playerAndState => {
            const route = new URL(window.location.href);
            if (route.hostname === 'player.twitch.tv') return route.searchParams.get('channel')?.toLowerCase();
            if (/^\/drops(?:\/|$)/.test(route.pathname)) {
                return playerAndState.player?.core?.state?.path?.match(/\/channel\/hls\/([^/?#]+)\.m3u8(?:[?#]|$)/i)?.[1]?.toLowerCase();
            }
            return route.pathname.split('/')[1]?.toLowerCase();
        };
        const visibilityChange = () => {
            const playerAndState = getPlayerAndState();
            const video = playerAndState?.player?.getHTMLVideoElement?.();
            if (!video || playerAndState?.state?.props?.content?.type !== 'live') {
                hiddenPlayback = null;
                return;
            }
            const channel = playbackChannel(playerAndState);
            if (document.hidden) {
                hiddenPlayback = !video.paused && !video.ended ? { video, channel } : null;
                return;
            }
            const hidden = hiddenPlayback;
            hiddenPlayback = null;
            if (hidden?.video === video && hidden.channel === channel && !video.ended && video.paused) {
                video.play()?.catch?.(() => {});
            }
        };
        document.addEventListener('visibilitychange', visibilityChange);
        // Hooks for preserving volume / resolution
        try {
            const keysToCache = [
                'video-quality',
                'video-muted',
                'volume',
                'lowLatencyModeEnabled',// Low Latency
                'persistenceEnabled',// Mini Player
            ];
            const cachedValues = new Map();
            for (let i = 0; i < keysToCache.length; i++) {
                cachedValues.set(keysToCache[i], localStorage.getItem(keysToCache[i]));
            }
            const realSetItem = localStorage.setItem;
            localStorage.setItem = maskAsNative(function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
            }, 'setItem');
            const realGetItem = localStorage.getItem;
            localStorage.getItem = maskAsNative(function(key) {
                if (cachedValues.has(key)) {
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            }, 'getItem');
            if (localStorage.getItem === realGetItem) {
                // These hooks are useful to preserve player state on player reload
                // Firefox doesn't allow hooking of localStorage functions but chrome does
                localStorageHookFailed = true;
            }
        } catch (err) {
            console.log('localStorageHooks failed ' + err)
            localStorageHookFailed = true;
        }
    }
    window.reloadTwitchPlayer = reloadTwitchPlayer;
    declareOptions(window);
    try {
        const lsReloadAfterAd = localStorage.getItem('twitchAdSolutions_reloadPlayerAfterAd');
        if (lsReloadAfterAd !== null) {
            ReloadPlayerAfterAd = lsReloadAfterAd === 'true';
        }
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = lsPlayerType;
        }
        const lsPinBackup = localStorage.getItem('twitchAdSolutions_pinBackupPlayerType');
        if (lsPinBackup !== null) {
            PinBackupPlayerType = lsPinBackup === 'true';
        }
        const lsCooldown = parseTASSettingNumber(localStorage.getItem('twitchAdSolutions_reloadCooldownSeconds'));
        if (Number.isInteger(lsCooldown) && lsCooldown >= 0) {
            ReloadCooldownSeconds = lsCooldown;
        }
        const lsEarlyReload = parseTASSettingNumber(localStorage.getItem('twitchAdSolutions_earlyReloadPollThreshold'));
        if (Number.isInteger(lsEarlyReload) && lsEarlyReload >= 0) {
            EarlyReloadPollThreshold = lsEarlyReload;
        }
        const lsHideAdOverlay = localStorage.getItem('twitchAdSolutions_hideAdOverlay');
        if (lsHideAdOverlay === 'true') {
            const style = document.createElement('style');
            style.textContent = '.tas-adblock-overlay { display: none !important; }';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch {}
    console.log('[AD DEBUG] Config: ReloadPlayerAfterAd = ' + ReloadPlayerAfterAd + ', ForceAccessTokenPlayerType = ' + OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE + ', PinBackupPlayerType = ' + PinBackupPlayerType);
    hookWindowWorker();
    hookFetch();
    const realXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = maskAsNative(function(method, url) {
        if (typeof url === 'string' && url.includes('edge.ads.twitch.tv')) {
            const csaiType = url.includes('bp=midroll') ? 'midroll' : url.includes('bp=preroll') ? 'preroll' : 'unknown';
            const xhrKey = csaiType + '-xhr';
            if (!loggedCsaiTypes.has(xhrKey)) {
                loggedCsaiTypes.add(xhrKey);
                console.log('[AD DEBUG] CSAI ad request (XHR) detected — type: ' + csaiType);
            }
        }
        if (shouldBlockVodAdRequest(url, 'xhr')) {
            // .invalid never resolves, so the request fails with an ordinary network error.
            arguments[1] = 'https://blocked-vod-ad.invalid/';
        }
        return realXHROpen.apply(this, arguments);
    }, 'open');
    setInterval(function() { try { hideTwitchAdOverlays(); } catch {} }, 600);
    monitorLiveStatus();
    if (document.readyState === "complete" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            console.log('Ad depth paramter required (0 = no simulated ad, 1+ = use backup player for given depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
    window.allSegmentsAreAdSegments = () => {
        postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    };
})();
