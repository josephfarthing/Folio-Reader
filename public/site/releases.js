/**
 * Folio Static Website — GitHub Releases Sync Helper
 * Zero external dependencies. Resolves the latest Playdate `.pdx.zip` bundle
 * directly from GitHub Releases with session caching and safe fallback links.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FolioReleases = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const DEFAULT_REPO = 'josephfarthing/Folio-Reader';
  const CACHE_KEY_PREFIX = 'folio_github_release_v1:';
  const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes (respects GitHub's 60 req/hr unauth limit)

  function normalizeRepoSlug(repoSlug) {
    if (typeof repoSlug !== 'string') return DEFAULT_REPO;
    const trimmed = repoSlug.trim().replace(/^\/+|\/+$/g, '');
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) ? trimmed : DEFAULT_REPO;
  }

  function getReleasesPageUrl(repoSlug) {
    return 'https://github.com/' + normalizeRepoSlug(repoSlug) + '/releases/latest';
  }

  function isTrustedGitHubUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'github.com' ||
        host === 'objects.githubusercontent.com' ||
        host === 'release-assets.githubusercontent.com' ||
        host.endsWith('.githubusercontent.com')
      );
    } catch (_) {
      return false;
    }
  }

  function formatAssetSize(byteCount) {
    if (typeof byteCount !== 'number' || !Number.isFinite(byteCount) || byteCount <= 0) {
      return '';
    }
    if (byteCount < 1024) return byteCount + ' B';
    if (byteCount < 1024 * 1024) return (byteCount / 1024).toFixed(1) + ' KB';
    return (byteCount / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function pickPlaydateAsset(assets) {
    if (!Array.isArray(assets) || assets.length === 0) return null;

    const valid = assets.filter(function (asset) {
      return (
        asset &&
        typeof asset.name === 'string' &&
        asset.name.trim().length > 0 &&
        isTrustedGitHubUrl(asset.browser_download_url)
      );
    });
    if (valid.length === 0) return null;

    // 1. Exact Folio.pdx.zip (case-insensitive)
    const exact = valid.find(function (a) {
      return a.name.trim().toLowerCase() === 'folio.pdx.zip';
    });
    if (exact) return exact;

    // 2. Any *.pdx.zip bundle (e.g. Folio-1.0.15.pdx.zip)
    const pdxZip = valid.find(function (a) {
      return /\.pdx\.zip$/i.test(a.name.trim());
    });
    if (pdxZip) return pdxZip;

    // 3. Any zip whose filename mentions pdx
    const namedPdxZip = valid.find(function (a) {
      return /pdx.*\.zip$/i.test(a.name.trim());
    });
    if (namedPdxZip) return namedPdxZip;

    // 4. First .zip asset as last resort
    const anyZip = valid.find(function (a) {
      return /\.zip$/i.test(a.name.trim());
    });
    return anyZip || null;
  }

  /**
   * Resolves a GitHub Releases API payload into normalized UI metadata + download URL.
   * Always returns a safe, working GitHub Releases fallback even if the payload is null or empty.
   */
  function resolveGitHubReleaseDownload(release, repoSlug) {
    const repo = normalizeRepoSlug(repoSlug);
    const fallbackPage = getReleasesPageUrl(repo);

    if (!release || typeof release !== 'object' || release.draft === true) {
      return {
        repo,
        version: '',
        downloadUrl: fallbackPage,
        releaseUrl: fallbackPage,
        assetName: '',
        assetSize: 0,
        assetSizeLabel: '',
        publishedAt: '',
        hasDirectAsset: false,
      };
    }

    const releaseUrl = isTrustedGitHubUrl(release.html_url) ? release.html_url : fallbackPage;
    const rawVersion =
      typeof release.tag_name === 'string' && release.tag_name.trim()
        ? release.tag_name.trim()
        : typeof release.name === 'string'
          ? release.name.trim()
          : '';
    const asset = pickPlaydateAsset(release.assets);
    const assetSize = asset && typeof asset.size === 'number' && asset.size > 0 ? asset.size : 0;

    return {
      repo,
      version: rawVersion,
      downloadUrl: asset ? asset.browser_download_url : releaseUrl,
      releaseUrl,
      assetName: asset ? asset.name.trim() : '',
      assetSize,
      assetSizeLabel: formatAssetSize(assetSize),
      publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
      hasDirectAsset: Boolean(asset),
    };
  }

  function getCachedRelease(storage, repoSlug, nowMs) {
    if (!storage) return null;
    const key = CACHE_KEY_PREFIX + normalizeRepoSlug(repoSlug);
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.cachedAt !== 'number' || !parsed.data) return null;
      if (now - parsed.cachedAt > CACHE_TTL_MS) return null;
      if (!isTrustedGitHubUrl(parsed.data.downloadUrl)) return null;
      return parsed.data;
    } catch (_) {
      return null;
    }
  }

  function setCachedRelease(storage, repoSlug, data, nowMs) {
    if (!storage || !data) return;
    const key = CACHE_KEY_PREFIX + normalizeRepoSlug(repoSlug);
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    try {
      storage.setItem(key, JSON.stringify({ cachedAt: now, data }));
    } catch (_) {
      // Ignore quota / private mode storage errors
    }
  }

  /**
   * Fetches the latest published GitHub Release (falling back to the most recent
   * non-draft release if only pre-releases exist).
   */
  async function fetchLatestGitHubRelease(repoSlug, options) {
    const opts = options || {};
    const repo = normalizeRepoSlug(repoSlug);
    const fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const storage =
      opts.storage !== undefined
        ? opts.storage
        : typeof sessionStorage !== 'undefined'
          ? sessionStorage
          : null;

    if (!opts.bypassCache) {
      const cached = getCachedRelease(storage, repo);
      if (cached) return cached;
    }

    if (!fetchFn) {
      return resolveGitHubReleaseDownload(null, repo);
    }

    const headers = { Accept: 'application/vnd.github+json' };
    const latestUrl = 'https://api.github.com/repos/' + repo + '/releases/latest';

    try {
      const res = await fetchFn(latestUrl, { headers });
      if (res && res.ok) {
        const json = await res.json();
        const resolved = resolveGitHubReleaseDownload(json, repo);
        setCachedRelease(storage, repo, resolved);
        return resolved;
      }

      // If /releases/latest returned 404 (for example, only pre-releases are published),
      // inspect the recent releases list and select the newest non-draft entry.
      if (res && res.status === 404) {
        const listRes = await fetchFn(
          'https://api.github.com/repos/' + repo + '/releases?per_page=5',
          { headers }
        );
        if (listRes && listRes.ok) {
          const list = await listRes.json();
          if (Array.isArray(list)) {
            const firstPublished = list.find(function (item) {
              return item && item.draft !== true;
            });
            const resolved = resolveGitHubReleaseDownload(firstPublished || null, repo);
            if (resolved.version || resolved.hasDirectAsset) {
              setCachedRelease(storage, repo, resolved);
            }
            return resolved;
          }
        }
      }
    } catch (_) {
      // Network offline, blocked, or rate-limited — gracefully fall back to Releases page
    }

    return resolveGitHubReleaseDownload(null, repo);
  }

  return {
    DEFAULT_REPO,
    CACHE_TTL_MS,
    normalizeRepoSlug,
    getReleasesPageUrl,
    isTrustedGitHubUrl,
    formatAssetSize,
    pickPlaydateAsset,
    resolveGitHubReleaseDownload,
    getCachedRelease,
    setCachedRelease,
    fetchLatestGitHubRelease,
  };
});
