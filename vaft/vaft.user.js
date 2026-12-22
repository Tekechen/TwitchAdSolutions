// ==UserScript==
// @name         TwitchAdSolutions (vaft) – 1080p
// @namespace    https://github.com/pixeltris/TwitchAdSolutions
// @version      37.0.1
// @description  Lokale Anpassung von vaft 37.0.0. Bevorzugt 1080p und vergleicht die verfügbaren Ersatzstreams.
// @updateURL    none
// @downloadURL  none
// @author       https://github.com/cleanlock/VideoAdBlockForTwitch#credits
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    'use strict';
    const ourTwitchAdSolutionsVersion = 24;// Used to prevent conflicts with outdated versions of the scripts
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log("skipping vaft as there's another script active. ourVersion:" + ourTwitchAdSolutionsVersion + " activeVersion:" + window.twitchAdSolutionsVersion);
        window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        // 1080 bevorzugt Full HD. 720 spart Bandbreite. 0 überlässt die Auswahl dem Player.
        scope.PreferredLiveHeight = 1080;
        scope.BackupRetryDelay = 12000; // Wartezeit bis zur erneuten Suche nach einer besseren Quelle (ms)
        scope.BackupTimeout = 2000; // Zeitlimit pro Ersatzquelle (ms)
        scope.AdSignifier = 'stitched';
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.BackupPlayerTypes = ['embed', 'popout', 'autoplay']; // autoplay nur als letzter Ausweg
        scope.ForceAccessTokenPlayerType = null; // Den regulären Twitch-Player unverändert lassen.
        scope.SkipPlayerReloadOnHevc = false;// If true this will skip player reload on streams which have 2k/4k quality (if you enable this and you use the 2k/4k quality setting you'll get error #4000 / #3000 / spinning wheel on chrome based browsers)
        scope.AlwaysReloadPlayerOnAd = false;// Always pause/play when entering/leaving ads
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;// If true this will pause/play the player when it gets stuck buffering
        scope.PlayerBufferingDelay = 600;// How often should we check the player state (in milliseconds)
        scope.PlayerBufferingSameStateCount = 3;// How many times of seeing the same player state until we trigger pause/play (it will only trigger it one time until the player state changes again)
        scope.PlayerBufferingDangerZone = 1;// The buffering time left (in seconds) when we should ignore the players playback position in the player state check
        scope.PlayerBufferingDoPlayerReload = false;// If true this will do a player reload instead of pause/play (player reloading is better at fixing the playback issues but it takes slightly longer)
        scope.PlayerBufferingMinRepeatDelay = 8000;// Minimum delay (in milliseconds) between each pause/play (this is to avoid over pressing pause/play when there are genuine buffering problems)
        scope.PlayerBufferingPrerollCheckEnabled = false;// Enable this if you're getting an immediate pause/play/reload as you open a stream (which is causing the stream to take longer to load). One problem with this being true is that it can cause the player to get stuck in some instances requiring the user to press pause/play
        scope.PlayerBufferingPrerollCheckOffset = 5;// How far the stream need to move before doing the buffering mitigation (depends on PlayerBufferingPrerollCheckEnabled being true)
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
    }
    let isActivelyStrippingAds = false;
    let localStorageHookFailed = false;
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
                    Object.setPrototypeOf(parent, Object.getPrototypeOf(proto));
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
            Object.setPrototypeOf(reinsert[i], parent);
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        const workerString = worker.toString();
        return !workerStringConflicts.some((x) => workerString.includes(x))
            || workerStringAllow.some((x) => workerString.includes(x))
            || workerStringReinsert.some((x) => workerString.includes(x));
    }
    function hookWindowWorker() {
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends getCleanWorker(window.Worker) {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    return;
                }
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${stripAdSegments.toString()}
                    ${readVariants.toString()}
                    ${variantDistance.toString()}
                    ${registerMaster.toString()}
                    ${getBackup.toString()}
                    ${chooseBackup.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    const workerString = getWasmWorkerJs('${twitchBlobUrl.replaceAll("'", "%27")}');
                    declareOptions(self);
                    GQLDeviceID = ${GQLDeviceID ? "'" + GQLDeviceID + "'" : null};
                    AuthorizationHeader = ${AuthorizationHeader ? "'" + AuthorizationHeader + "'" : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? "'" + ClientIntegrityHeader + "'" : null};
                    ClientVersion = ${ClientVersion ? "'" + ClientVersion + "'" : null};
                    ClientSession = ${ClientSession ? "'" + ClientSession + "'" : null};
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
                        } else if (e.data.key == 'UpdateClientId') {
                            ClientID = e.data.value;
                        } else if (e.data.key == 'UpdateDeviceId') {
                            GQLDeviceID = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject } = pendingFetchRequests.get(responseData.id);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error || responseData.status !== 200) {
                                    reject(new Error(responseData.error || 'HTTP ' + responseData.status));
                                } else {
                                    resolve(new Response(responseData.body));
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
                    eval(workerString);
                `;
                super(URL.createObjectURL(new Blob([newBlobStr])), options);
                twitchWorkers.push(this);
                this.addEventListener('message', (e) => {
                    if (e.data.key == 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key == 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true);
                    }
                });
                this.addEventListener('message', async event => {
                    if (event.data.key == 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
            }
        };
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
    function getWasmWorkerJs(twitchBlobUrl) {
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        return req.responseText;
    }
    function hookWorkerFetch() {
        console.log('hookWorkerFetch (vaft 1080p)');
        const realFetch = fetch;
        fetch = async function(input, options) {
            const rawUrl = typeof input === 'string' ? input : input?.url || input?.href;
            if (!rawUrl) return realFetch(input, options);
            if (AdSegmentCache.has(rawUrl)) {
                return realFetch('data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA', options);
            }
            const url = rawUrl.trimEnd();
            // Look up the exact variant, including any query string. Leave VODs alone.
            const streamInfo = StreamInfosByUrl[url];
            const isMaster = url.includes('/channel/hls/') && !url.includes('picture-by-picture');
            if (!streamInfo && !isMaster) return realFetch(input, options);
            const response = await realFetch(typeof input === 'string' ? url : input, options);
            if (response.status !== 200) return response;
            const original = await response.text();
            let playlist = original;
            try {
                playlist = streamInfo
                    ? await processM3U8(url, original, realFetch)
                    : registerMaster(url, original);
            } catch {
                // A changed playlist format must never leave the player's fetch pending.
                console.warn('[vaft] Playlist konnte nicht verarbeitet werden. Verwende das Original.');
            }
            return new Response(playlist, { headers: {
                'Content-Type': response.headers.get('Content-Type') || 'application/vnd.apple.mpegurl'
            } });
        };
    }
    function readVariants(lines, baseUrl) {
        const variants = [];
        for (let i = 0; i + 1 < lines.length; i++) {
            if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
            const uri = lines[i + 1].trim();
            if (!uri || uri.startsWith('#')) continue;
            try {
                const attrs = parseAttributes(lines[i].slice(lines[i].indexOf(':') + 1));
                const size = /^(\d+)x(\d+)$/i.exec(attrs.RESOLUTION);
                if (!size || !Number(size[1]) || !Number(size[2])) continue; // e.g. audio only
                const codecs = String(attrs.CODECS || '');
                const family = codecs.match(/(?:^|,\s*)(avc|av0|hev|hvc)/i)?.[1]?.toLowerCase();
                const variantUrl = new URL(uri, baseUrl);
                if (!['https:', 'http:'].includes(variantUrl.protocol)) continue;
                variants.push({
                    Width: Number(size[1]), Height: Number(size[2]),
                    FrameRate: Number(attrs['FRAME-RATE']) || 0,
                    Codecs: codecs, Codec: family === 'hvc' ? 'hev' : family,
                    Url: variantUrl.href, Index: i
                });
            } catch {
                // Skip a malformed entry without losing the other qualities.
            }
        }
        return variants;
    }
    function variantDistance(candidate, target) {
        // Prefer a track within the requested height, then the closest size and fps.
        const oversize = candidate.Height > target.Height ? 1e9 : 0;
        const pixels = Math.abs(candidate.Height - target.Height) + Math.abs(candidate.Width - target.Width);
        const fps = target.FrameRate ? Math.abs(Math.round(candidate.FrameRate) - Math.round(target.FrameRate)) : 0;
        return oversize + pixels * 1000 + fps;
    }
    function registerMaster(url, text) {
        const master = new URL(url, self.location.href);
        const channel = master.pathname.match(/\/channel\/hls\/([^/]+)\.m3u8$/)?.[1];
        if (!channel) return text;
        const lines = text.replaceAll('\r', '').split('\n');
        const variants = readVariants(lines, master.href);
        if (!variants.length) return text;

        // A fresh master can add HD qualities or renew signed URLs. Do not fetch an
        // old media playlist just to decide whether to reuse the previous master.
        let info = StreamInfos[channel];
        if (info) {
            for (const oldUrl of Object.keys(info.Urls)) {
                if (StreamInfosByUrl[oldUrl] === info) delete StreamInfosByUrl[oldUrl];
            }
        }
        if (!info?.IsShowingAd) {
            info = StreamInfos[channel] = {
                ChannelName: channel, IsShowingAd: false, IsUsingModifiedM3U8: false,
                RequestedAds: new Set(), IsMidroll: false, IsStrippingAdSegments: false,
                NumStrippedAdSegments: 0, ActiveBackup: null, Backups: null
            };
        }
        info.UsherParams = master.search;
        info.V2API = master.pathname.includes('/api/v2/');
        info.Urls = Object.create(null);
        for (const variant of variants) {
            StreamInfosByUrl[variant.Url] = info;
            info.Urls[variant.Url] = variant;
        }
        const alternatives = variants.filter(v => v.Codec === 'avc' || v.Codec === 'av0');
        const hevc = variants.filter(v => v.Codec === 'hev');
        info.HasModifiedM3U8 = AlwaysReloadPlayerOnAd || !!(hevc.length && alternatives.length && !SkipPlayerReloadOnHevc);
        if (!info.IsUsingModifiedM3U8 || !info.HasModifiedM3U8) return text;
        // Keep vaft's HEVC reload workaround. Each replacement URL must be unique.
        for (const original of hevc) {
            const match = alternatives.sort((a, b) => variantDistance(a, original) - variantDistance(b, original))[0];
            if (!match) continue;
            lines[original.Index] = lines[original.Index].replace(/CODECS="[^"]+"/, 'CODECS="' + match.Codecs + '"');
            lines[original.Index + 1] = match.Url + ' '.repeat(original.Index + 1);
        }
        return lines.join('\n');
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasStrippedAdSegments = false;
        const lines = textStr.replaceAll('\r', '').split('\n');
        const newAdUrl = 'https://twitch.tv';
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            // Remove tracking urls which appear in the overlay UI
            line = line
                .replaceAll(/(X-TV-TWITCH-AD-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`)
                .replaceAll(/(X-TV-TWITCH-AD-CLICK-TRACKING-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`);
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!line.includes(',live') || stripAllSegments || AllSegmentsAreAdSegments)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            }
            if (line.includes(AdSignifier)) {
                hasStrippedAdSegments = true;
            }
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        AdSegmentCache.forEach((value, key, map) => {
            if (value < Date.now() - 120000) {
                map.delete(key);
            }
        });
        return lines.join('\n');
    }
    async function getBackup(info, state, type, target, realFetch, allowRefresh = true) {
        const controller = new AbortController();
        const signal = controller.signal;
        const timer = setTimeout(() => controller.abort(), BackupTimeout);
        async function fetchMaster() {
            const response = await getAccessToken(info.ChannelName, type, signal);
            if (!response.ok) return [];
            const token = (await response.json()).data?.streamPlaybackAccessToken;
            if (!token?.signature || !token.value) return [];
            const url = new URL('https://usher.ttvnw.net/api/' + (info.V2API ? 'v2/' : '') +
                'channel/hls/' + info.ChannelName + '.m3u8' + info.UsherParams);
            url.searchParams.delete('parent_domains');
            url.searchParams.set('sig', token.signature);
            url.searchParams.set('token', token.value);
            const master = await realFetch(url.href, { signal });
            if (!master.ok) return [];
            return readVariants((await master.text()).replaceAll('\r', '').split('\n'), url.href);
        }
        // Share the manifest lookup across simultaneous requests for different tracks.
        let master = state.masters.get(type);
        const cached = !!master;
        if (!master) {
            master = fetchMaster();
            state.masters.set(type, master);
        }
        try {
            const variants = await master;
            const candidate = variants
                .filter(v => !v.Codec || !target.Codec || v.Codec === target.Codec)
                .sort((a, b) => variantDistance(a, target) - variantDistance(b, target))[0];
            if (candidate) {
                const response = await realFetch(candidate.Url, { signal });
                if (cached && allowRefresh && [401, 403, 404, 410].includes(response.status)) {
                    if (state.masters.get(type) === master) state.masters.delete(type);
                    return getBackup(info, state, type, target, realFetch, false);
                }
                if (response.ok) {
                    const text = await response.text();
                    if (text.startsWith('#EXTM3U') && text.includes('#EXTINF:') && !text.includes(AdSignifier)) {
                        return { type, text, variant: candidate, distance: variantDistance(candidate, target) };
                    }
                }
            } else if (variants.length) {
                return null; // No compatible codec for this track.
            }
        } catch {
            // Timed out, expired URL or unavailable backup. Try the next source.
        } finally {
            clearTimeout(timer);
        }
        if (state.masters.get(type) === master) state.masters.delete(type);
        return null;
    }
    async function chooseBackup(info, state, target, key, realFetch) {
        const types = BackupPlayerTypes.slice(Math.max(0, SimulatedAdsDepth - 1));
        async function compare(cache, allowAutoplay) {
            let best = null;
            let matched;
            const fullQuality = new Promise(resolve => { matched = resolve; });
            async function probe(type) {
                const result = await getBackup(info, cache, type, target, realFetch);
                if (result && (!best || result.distance < best.distance)) best = result;
                if (best?.distance === 0) matched();
            }
            const preferred = types.filter(type => type !== 'autoplay');
            if (preferred.length) {
                // Give a fast first source a head start, but don't wait on a stalled one.
                const first = probe(preferred.shift());
                if (preferred.length) {
                    await Promise.race([first, new Promise(resolve => setTimeout(resolve, 250))]);
                }
                if (best?.distance !== 0) {
                    await Promise.race([fullQuality, Promise.all([first, ...preferred.map(probe)])]);
                }
            }
            if (!best && allowAutoplay && types.includes('autoplay')) await probe('autoplay');
            return best;
        }
        function remember(best) {
            state.choices.set(key, {
                type: best.type, distance: best.distance, retryAt: Date.now() + BackupRetryDelay
            });
        }
        const previous = state.choices.get(key);
        if (previous && types.includes(previous.type)) {
            const active = await getBackup(info, state, previous.type, target, realFetch);
            if (active) {
                if (active.distance && (Date.now() >= previous.retryAt || active.distance > previous.distance)) {
                    // Refresh in the background. The active stream keeps its working URL
                    // until a better, playable variant can take over on the next poll.
                    previous.retryAt = Date.now() + BackupRetryDelay;
                    const fresh = { masters: new Map() };
                    compare(fresh, false).then(better => {
                        if (info.Backups === state && state.choices.get(key) === previous &&
                            better && better.distance < active.distance) {
                            state.masters.set(better.type, fresh.masters.get(better.type));
                            remember(better);
                        }
                    }).catch(() => {});
                }
                previous.distance = active.distance;
                return active;
            }
            types.splice(types.indexOf(previous.type), 1);
            state.choices.delete(key);
        }
        const best = await compare(state, true);
        if (best) remember(best);
        return best;
    }
    async function processM3U8(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) {
            return textStr;
        }
        const haveAdTags = textStr.includes(AdSignifier) || SimulatedAdsDepth > 0;
        if (haveAdTags) {
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.Backups = { masters: new Map(), pending: new Map(), choices: new Map() };
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }
            if (!streamInfo.IsMidroll) {
                const lines = textStr.replaceAll('\r', '').split('\n');
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                        if (!line.includes(',live') && !streamInfo.RequestedAds.has(lines[i + 1])) {
                            // Only request one .ts file per .m3u8 request to avoid making too many requests
                            //console.log('Fetch ad .ts file');
                            streamInfo.RequestedAds.add(lines[i + 1]);
                            fetch(lines[i + 1]).then(response => response.blob()).catch(() => {});
                            break;
                        }
                    }
                }
            }
            const target = streamInfo.Urls[url];
            const isHevc = target.Codec === 'hev';
            if (((isHevc && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.HasModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8) {
                streamInfo.IsUsingModifiedM3U8 = true;
                postMessage({ key: 'ReloadPlayer' });
            }
            const stripHevc = isHevc && streamInfo.HasModifiedM3U8;
            let label = null;
            if (!stripHevc) {
                // Deduplicate overlapping playlist polls, but never replay old live segments.
                const state = streamInfo.Backups;
                const key = [target.Width, target.Height, target.FrameRate, target.Codec, SimulatedAdsDepth].join('/');
                if (!state.pending.has(key)) {
                    const lookup = chooseBackup(streamInfo, state, target, key, realFetch)
                        .finally(() => state.pending.delete(key));
                    state.pending.set(key, lookup);
                }
                const backup = await state.pending.get(key);
                if (backup) {
                    textStr = backup.text;
                    const { Height, FrameRate } = backup.variant;
                    label = Height + 'p' + (Math.round(FrameRate) || '') + ' · ' + backup.type;
                }
                if (state !== streamInfo.Backups) {
                    // This poll finished after playback moved on. Do not update the new banner.
                    return !backup && IsAdStrippingEnabled ? stripAdSegments(textStr, false, {NumStrippedAdSegments: 0}) : textStr;
                }
            }
            if (streamInfo.ActiveBackup !== label) {
                streamInfo.ActiveBackup = label;
                if (label) console.log('[vaft] Ersatzstream ' + label);
            }
            if (IsAdStrippingEnabled || stripHevc) {
                textStr = stripAdSegments(textStr, stripHevc, streamInfo);
            }
        } else if (streamInfo.IsShowingAd) {
            console.log('Finished blocking ads');
            streamInfo.IsShowingAd = false;
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
            streamInfo.ActiveBackup = null;
            streamInfo.Backups = null;
            streamInfo.RequestedAds.clear();
            if (streamInfo.IsUsingModifiedM3U8 || ReloadPlayerAfterAd) {
                streamInfo.IsUsingModifiedM3U8 = false;
                postMessage({
                    key: 'ReloadPlayer'
                });
            } else {
                postMessage({
                    key: 'PauseResumePlayer'
                });
            }
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            backup: streamInfo.ActiveBackup,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments
        });
        return textStr;
    }
    function parseAttributes(str) {
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
            .filter(Boolean)
            .map(x => {
                const idx = x.indexOf('=');
                const key = x.substring(0, idx);
                const value = x.substring(idx + 1);
                const num = Number(value);
                return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num];
            }));
    }
    function getAccessToken(channelName, playerType, signal) {
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: playerType,
                platform: playerType == 'autoplay' ? 'android' : 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        return gqlRequest(body, signal);
    }
    function gqlRequest(body, signal) {
        if (!GQLDeviceID) {
            GQLDeviceID = '';
            const dcharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';
            const dcharactersLength = dcharacters.length;
            for (let i = 0; i < 32; i++) {
                GQLDeviceID += dcharacters.charAt(Math.floor(Math.random() * dcharactersLength));
            }
        }
        let headers = {
            'Client-ID': ClientID,
            'X-Device-Id': GQLDeviceID,
            'Authorization': AuthorizationHeader,
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader}),
            ...(ClientVersion && {'Client-Version': ClientVersion}),
            ...(ClientSession && {'Client-Session-Id': ClientSession})
        };
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            signal.addEventListener('abort', () => {
                if (pendingFetchRequests.delete(requestId)) reject(signal.reason);
            }, { once: true });
            pendingFetchRequests.set(requestId, { resolve, reject });
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }
    let playerForMonitoringBuffering = null;
    let livePreference = null;
    function preferLiveQuality(player, channel) {
        if (!PreferredLiveHeight || !channel || typeof player.getQualities !== 'function' ||
            typeof player.setQuality !== 'function' || livePreference?.channel === channel) return;
        try {
            const current = player.getQuality?.() || player.core?.state?.quality;
            const choices = player.getQualities();
            if (!Array.isArray(choices) || !choices.length) return;
            const best = choices
                .filter(q => q.height >= 480 && q.height <= PreferredLiveHeight)
                .sort((a, b) => b.height - a.height || (b.framerate || 0) - (a.framerate || 0))[0];
            if (!best) return;
            // Only choose once per channel. Later changes via the player belong to the viewer.
            livePreference = { channel, chosen: null, lastStall: 0 };
            if (current?.group === 'audio_only' || current?.height > best.height) return;
            if (current?.group && current.group === best.group && player.isAutoQualityMode?.() === false) return;
            player.setQuality(best, true); // Keep playing the buffered video during the switch.
            livePreference.chosen = best;
            console.log('[vaft] Bevorzugte Live-Qualität ' + best.height + 'p');
        } catch {
            livePreference = { channel, chosen: null };
            console.warn('[vaft] Bitte die Qualität im Player wählen.');
        }
    }
    function usingPreferredQuality(player) {
        const chosen = livePreference?.chosen;
        if (!chosen) return false;
        const current = player.core?.state?.quality || player.getQuality?.();
        return current && current.group === chosen.group && current.height === chosen.height && !player.isAutoQualityMode?.();
    }
    function handleRepeatedStall(player) {
        if (!usingPreferredQuality(player) || typeof player.setAutoQualityMode !== 'function') return;
        if (livePreference.lastStall && Date.now() - livePreference.lastStall < 30000) {
            livePreference.chosen = null;
            player.setAutoQualityMode(true);
            console.log('[vaft] Mehrfaches Puffern. Automatische Qualität aktiviert.');
        }
        livePreference.lastStall = Date.now();
    }
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        lastFixTime: 0,
        isLive: true
    };
    function monitorPlayerBuffering() {
        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                if (!player.core) {
                    playerForMonitoringBuffering = null;
                } else if (state.props?.content?.type === 'live' && !player.isPaused() && !player.getHTMLVideoElement()?.ended) {
                    const channelName = player.core?.state?.path?.match?.(/\/([^/?]+)\.m3u8(?:[?#]|$)/)?.[1] || location.pathname;
                    if (playerBufferState.channelName !== channelName) {
                        playerBufferState.channelName = channelName;
                        playerBufferState.hasStreamStarted = false;
                        playerBufferState.numSame = 0;
                        livePreference = null;
                    }
                    if (player.getState() === 'Playing') {
                        playerBufferState.hasStreamStarted = true;
                        preferLiveQuality(player, channelName);
                    }
                    const position = player.core?.state?.position;
                    const bufferedPosition = player.core?.state?.bufferedPosition;
                    const bufferDuration = player.getBufferDuration();
                    if (position !== undefined && bufferedPosition !== undefined) {
                        //console.log('position:' + position + ' bufferDuration:' + bufferDuration + ' bufferPosition:' + bufferedPosition + ' state: ' + player.core?.state?.state + ' started: ' + playerBufferState.hasStreamStarted);
                        // NOTE: This could be improved. It currently lets the player fully eat the full buffer before it triggers pause/play
                        if (PlayerBufferingFix && playerBufferState.hasStreamStarted && !isActivelyStrippingAds &&
                            playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay &&
                            (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                            (playerBufferState.position == position || bufferDuration < PlayerBufferingDangerZone)  &&
                            playerBufferState.bufferedPosition == bufferedPosition &&
                            playerBufferState.bufferDuration >= bufferDuration &&
                            (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                        ) {
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame == PlayerBufferingSameStateCount) {
                                if (position === playerBufferState.position && bufferDuration < PlayerBufferingDangerZone) {
                                    handleRepeatedStall(player);
                                }
                                console.log('Attempt to fix buffering position:' + playerBufferState.position + ' bufferedPosition:' + playerBufferState.bufferedPosition + ' bufferDuration:' + playerBufferState.bufferDuration);
                                const isPausePlay = !PlayerBufferingDoPlayerReload;
                                const isReload = PlayerBufferingDoPlayerReload;
                                doTwitchPlayerTask(isPausePlay, isReload);
                                playerBufferState.lastFixTime = Date.now();
                                playerBufferState.numSame = 0;
                            }
                        } else {
                            playerBufferState.numSame = 0;
                        }
                        playerBufferState.position = position;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    } else {
                        playerBufferState.numSame = 0;
                    }
                }
            } catch (err) {
                console.error('error when monitoring player for buffering: ' + err);
                playerForMonitoringBuffering = null;
            }
        }
        if (!playerForMonitoringBuffering) {
            const playerAndState = getPlayerAndState();
            if (playerAndState && playerAndState.player && playerAndState.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
            }
        }
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        playerBufferState.isLive = isLive;
        setTimeout(monitorPlayerBuffering, PlayerBufferingDelay);
    }
    function updateAdblockBanner(data) {
        const playerRootDiv = document.querySelector('.video-player');
        if (playerRootDiv != null) {
            let adBlockDiv = null;
            adBlockDiv = playerRootDiv.querySelector('.adblock-overlay');
            if (adBlockDiv == null) {
                adBlockDiv = document.createElement('div');
                adBlockDiv.className = 'adblock-overlay';
                adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px;"><p></p></div>';
                adBlockDiv.style.display = 'none';
                adBlockDiv.P = adBlockDiv.querySelector('p');
                playerRootDiv.appendChild(adBlockDiv);
            }
            if (adBlockDiv != null) {
                isActivelyStrippingAds = data.isStrippingAdSegments;
                adBlockDiv.P.textContent = data.backup && !data.isStrippingAdSegments
                    ? 'Ersatzstream · ' + data.backup
                    : 'Werbepause' + (data.isStrippingAdSegments ? ' · Segmente übersprungen' : ' …');
                adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
            }
        }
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
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName]?.stateNode?.current || rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        return  {
            player: player,
            state: playerState
        };
    }
    function doTwitchPlayerTask(isPausePlay, isReload) {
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
        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;
        if (isPausePlay) {
            player.pause();
            player.play();
            return;
        }
        if (isReload) {
            const lsKeyQuality = 'video-quality';
            const lsKeyMuted = 'video-muted';
            const lsKeyVolume = 'volume';
            let currentQualityLS = null;
            let currentMutedLS = null;
            let currentVolumeLS = null;
            try {
                currentQualityLS = localStorage.getItem(lsKeyQuality);
                currentMutedLS = localStorage.getItem(lsKeyMuted);
                currentVolumeLS = localStorage.getItem(lsKeyVolume);
                if (localStorageHookFailed && player?.core?.state) {
                    localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                    localStorage.setItem(lsKeyVolume, player.core.state.volume);
                }
                if (localStorageHookFailed && player?.core?.state?.quality?.group) {
                    localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
                }
            } catch {}
            console.log('Reloading Twitch player');
            // Only restore an HD preference we still own. Keep a manual change or the
            // automatic fallback in effect across vaft's post-ad player replacement.
            const restorePreference = usingPreferredQuality(player);
            playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
            if (restorePreference) livePreference = null;
            playerForMonitoringBuffering = null;
            playerBufferState.hasStreamStarted = false;
            player.play();
            if (localStorageHookFailed && (currentQualityLS || currentMutedLS || currentVolumeLS)) {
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
                    } catch {}
                }, 3000);
            }
            return;
        }
    }
    window.reloadTwitchPlayer = () => {
        doTwitchPlayerTask(false, true);
    };
    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => {
            worker.postMessage({key: key, value: value});
        });
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        try {
            const response = await window.realFetch(fetchRequest.url, {
                ...fetchRequest.options,
                ...(typeof AbortSignal.timeout === 'function' && { signal: AbortSignal.timeout(BackupTimeout) })
            });
            const responseBody = await response.text();
            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            return responseObject;
        } catch (error) {
            return {
                id: fetchRequest.id,
                error: error.message
            };
        }
    }
    function hookFetch() {
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        window.fetch = function(url, init, ...args) {
            if (typeof url === 'string') {
                if (url.includes('gql') && init?.headers) {
                    let deviceId = init.headers['X-Device-Id'];
                    if (typeof deviceId !== 'string') {
                        deviceId = init.headers['Device-ID'];
                    }
                    if (typeof deviceId === 'string' && GQLDeviceID != deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    if (typeof init.headers['Client-Version'] === 'string' && init.headers['Client-Version'] !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = init.headers['Client-Version']);
                    }
                    if (typeof init.headers['Client-Session-Id'] === 'string' && init.headers['Client-Session-Id'] !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = init.headers['Client-Session-Id']);
                    }
                    if (typeof init.headers['Client-Integrity'] === 'string' && init.headers['Client-Integrity'] !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = init.headers['Client-Integrity']);
                    }
                    if (typeof init.headers['Authorization'] === 'string' && init.headers['Authorization'] !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = init.headers['Authorization']);
                    }
                    // Get rid of mini player above chat - TODO: Reject this locally instead of having server reject it
                    if (init && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken') && init.body.includes('picture-by-picture')) {
                        init.body = '';
                    }
                    if (ForceAccessTokenPlayerType && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken')) {
                        let replacedPlayerType = '';
                        const newBody = JSON.parse(init.body);
                        if (Array.isArray(newBody)) {
                            for (let i = 0; i < newBody.length; i++) {
                                if (newBody[i]?.variables?.playerType && newBody[i]?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                    replacedPlayerType = newBody[i].variables.playerType;
                                    newBody[i].variables.playerType = ForceAccessTokenPlayerType;
                                }
                            }
                        } else {
                            if (newBody?.variables?.playerType && newBody?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                replacedPlayerType = newBody.variables.playerType;
                                newBody.variables.playerType = ForceAccessTokenPlayerType;
                            }
                        }
                        if (replacedPlayerType) {
                            console.log(`Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}' player type`);
                            init.body = JSON.stringify(newBody);
                        }
                    }
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    function onContentLoaded() {
        // This stops Twitch from pausing the player when in another tab and an ad shows.
        // Taken from https://github.com/saucettv/VideoAdBlockForTwitch/blob/cefce9d2b565769c77e3666ac8234c3acfe20d83/chrome/content.js#L30
        try {
            Object.defineProperty(document, 'visibilityState', {
                get() {
                    return 'visible';
                }
            });
        }catch{}
        let hidden = document.__lookupGetter__('hidden');
        let webkitHidden = document.__lookupGetter__('webkitHidden');
        try {
            Object.defineProperty(document, 'hidden', {
                get() {
                    return false;
                }
            });
        }catch{}
        const block = e => {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        };
        let wasVideoPlaying = true;
        const visibilityChange = e => {
            const isChrome = typeof chrome !== 'undefined';
            const videos = document.getElementsByTagName('video');
            if (videos.length > 0) {
                if (hidden.apply(document) === true || (webkitHidden && webkitHidden.apply(document) === true)) {
                    wasVideoPlaying = !videos[0].paused && !videos[0].ended;
                } else {
                    if (!playerBufferState.hasStreamStarted) {
                        //console.log('Tab focused. Stream should be active');
                        playerBufferState.hasStreamStarted = true;
                    }
                    if (isChrome && wasVideoPlaying && !videos[0].ended && videos[0].paused && videos[0].muted) {
                        videos[0].play();
                    }
                }
            }
            block(e);
        };
        document.addEventListener('visibilitychange', visibilityChange, true);
        document.addEventListener('webkitvisibilitychange', visibilityChange, true);
        document.addEventListener('mozvisibilitychange', visibilityChange, true);
        document.addEventListener('hasFocus', block, true);
        try {
            if (/Firefox/.test(navigator.userAgent)) {
                Object.defineProperty(document, 'mozHidden', {
                    get() {
                        return false;
                    }
                });
            } else {
                Object.defineProperty(document, 'webkitHidden', {
                    get() {
                        return false;
                    }
                });
            }
        }catch{}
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
            localStorage.setItem = function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
            };
            const realGetItem = localStorage.getItem;
            localStorage.getItem = function(key) {
                if (cachedValues.has(key)) {
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            };
            if (!localStorage.getItem.toString().includes(Object.keys({cachedValues})[0])) {
                // These hooks are useful to preserve player state on player reload
                // Firefox doesn't allow hooking of localStorage functions but chrome does
                localStorageHookFailed = true;
            }
        } catch (err) {
            console.log('localStorageHooks failed ' + err)
            localStorageHookFailed = true;
        }
    }
    declareOptions(window);
    hookWindowWorker();
    hookFetch();
    if (PlayerBufferingFix || PreferredLiveHeight) {
        monitorPlayerBuffering();
    }
    if (document.readyState === "complete" || document.readyState === "loaded" || document.readyState === "interactive") {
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
