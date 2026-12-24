import React, { useState, useEffect, useRef } from 'react';
import {
  Link2,
  ClipboardPaste,
  Sparkles,
  ArrowRight,
  Film,
  Music,
  Loader2,
  ExternalLink,
  Layers,
  X,
  AlertTriangle,
  ListMusic,
  ChevronDown,
} from 'lucide-react';
import { detectPlatform, validateMediaUrl } from '../utils/platformDetect';
import { formatDuration, getItemUnit, isVideoJobOrPreset } from '../utils/formatters';
import { Collapsible } from '../components/ui/Collapsible';
import PresetCard, { getPresets } from '../components/PresetCard';

export default function InstantTab({
  onAddJob,
  onShowToast,
  defaultOutputDir,
  onNavigateToStudio,
  onNavigateToQueue,
  activeJobs,
  engineStatus,
  proxy,
  cookiesBrowser,
}) {
  const [url, setUrl] = useState('');
  const [isInspecting, setIsInspecting] = useState(false);
  const [mediaInfo, setMediaInfo] = useState(null);
  const [selectedPreset, setSelectedPreset] = useState('best_video');
  const [inspectError, setInspectError] = useState(null);
  const [playlistMode, setPlaylistMode] = useState('playlist'); // 'playlist' | 'single'
  const [showTracklistPreview, setShowTracklistPreview] = useState(false);

  const resultsRef = useRef(null);
  const inspectIdRef = useRef(0); // ignores results of links that were changed meanwhile

  const platform = detectPlatform(url);

  const handlePasteFromClipboard = async () => {
    if (!window.itzDownloaderAPI?.readClipboard) return;
    const text = ((await window.itzDownloaderAPI.readClipboard()) || '').trim();
    if (text.startsWith('http://') || text.startsWith('https://')) {
      setUrl(text);
      inspectTargetUrl(text);
    } else {
      onShowToast('No valid link found in clipboard.', 'warning');
    }
  };

  const handleClear = () => {
    setUrl('');
    inspectIdRef.current += 1;
    setIsInspecting(false);
    setMediaInfo(null);
    setInspectError(null);
    setPlaylistMode('playlist');
    setShowTracklistPreview(false);
  };

  const handleUrlChange = (newVal) => {
    setUrl(newVal);
    inspectIdRef.current += 1;
    setIsInspecting(false);
    if (inspectError) setInspectError(null);
    if (mediaInfo) setMediaInfo(null);
    setShowTracklistPreview(false);
  };

  const inspectTargetUrl = async (targetUrl = url) => {
    const clean = (targetUrl || '').trim();
    setInspectError(null);
    setMediaInfo(null);
    setShowTracklistPreview(false);

    const validation = validateMediaUrl(clean);
    if (!validation.isValid) {
      setInspectError(validation.error);
      onShowToast(validation.error, 'error');
      return;
    }

    const detected = detectPlatform(clean);
    if (!detected.isAllowed) {
      setInspectError(detected.reason || 'This domain is not in the verified whitelist.');
      onShowToast('Domain blocked by security whitelist.', 'error');
      return;
    }

    if (!engineStatus?.ytDlpAvailable) {
      onShowToast('yt-dlp is not ready. Please download it in the Settings tab.', 'error');
      return;
    }

    const inspectId = ++inspectIdRef.current;
    const isStale = () => inspectId !== inspectIdRef.current;
    setIsInspecting(true);

    try {
      const info = await window.itzDownloaderAPI.inspectUrl(clean, {
        cookiesBrowser,
        proxy,
      });
      if (isStale()) return;
      setMediaInfo(info);
      setInspectError(null);
      setPlaylistMode('playlist');

      // Auto-select smart preset based on platform & content
      if (info.isAudioOnly || detected.isAudioOnly) {
        setSelectedPreset('mp3_320');
      } else if (detected.id === 'tiktok') {
        setSelectedPreset('tiktok_clean');
      } else {
        setSelectedPreset('best_video');
      }

      // Smooth scroll down slightly so user immediately sees options
      setTimeout(() => {
        if (resultsRef.current) {
          resultsRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 120);
    } catch (err) {
      if (isStale()) return;
      setMediaInfo(null);
      const msg = err.message || 'Inspection failed.';
      setInspectError(msg);
      onShowToast(msg, 'error');
    } finally {
      if (!isStale()) setIsInspecting(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !isInspecting) {
      if (mediaInfo) {
        handleStartDownload(selectedPreset);
      } else {
        inspectTargetUrl();
      }
    }
  };

  const handleStartDownload = async (presetToUse = selectedPreset) => {
    const targetUrl = url.trim();
    if (!targetUrl) {
      onShowToast('Please enter a media URL to download.', 'warning');
      return;
    }

    if (!platform.isAllowed) {
      onShowToast('This domain is blocked by security policy.', 'error');
      return;
    }

    if (!engineStatus?.ytDlpAvailable) {
      onShowToast('yt-dlp engine is required. Check Settings to download it.', 'error');
      return;
    }

    const isWholePlaylist = !!mediaInfo?.isPlaylist && (playlistMode === 'playlist' || !mediaInfo.isVideoAndPlaylist);
    const isSingleFromPlaylist = !!mediaInfo?.isPlaylist && !isWholePlaylist;
    const job = {
      jobId: `${isWholePlaylist ? 'pl' : 'job'}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      isPlaylist: isWholePlaylist,
      url: targetUrl,
      outputDir: defaultOutputDir,
      preset: presetToUse,
      title: mediaInfo?.title || targetUrl,
      author: mediaInfo?.author || platform.name,
      thumbnail: mediaInfo?.thumbnail || null,
      platform: platform.id,
      duration: mediaInfo?.duration || 0,
      createdAt: Date.now(),
    };
    if (isWholePlaylist) {
      job.entries = mediaInfo.entries || [];
    } else if (isSingleFromPlaylist) {
      Object.assign(job, {
        url: `https://www.youtube.com/watch?v=${mediaInfo.singleVideoId}`,
        title: mediaInfo.singleVideoTitle || mediaInfo.title,
        thumbnail: mediaInfo.singleVideoThumbnail || job.thumbnail,
        duration: 0,
      });
    }

    onAddJob(job);
    // Playlists are announced by the queue
    if (!isWholePlaylist) onShowToast(`Started download: ${job.title}`, 'success');
  };

  // Quick preset definitions based on media characteristics
  const isAudioOnlyMedia = mediaInfo && (mediaInfo.isAudioOnly || platform.isAudioOnly);
  const presets = getPresets({ isAudioOnly: isAudioOnlyMedia, isTikTok: platform.id === 'tiktok' });

  // Check if current URL is already being downloaded
  const currentActiveJob = activeJobs.find(
    (j) => j.url === url.trim() && ['downloading', 'processing', 'converting'].includes(j.status)
  );

  return (
    <div className="tab-pane-container">
      {/* Hero Header */}
      <div className="instant-hero-section">
        <div className="instant-badge-pill">
          <Sparkles size={13} className="sparkle-icon" />
          <span>Instant Media Engine</span>
        </div>
        <h1 className="instant-hero-title">
          Paste Link. Get <span className="text-gold-gradient">Instant Media</span>.
        </h1>
        <p className="instant-hero-subtitle">
          Lightning-fast downloads from YouTube, TikTok, Spotify, Instagram, SoundCloud, and verified platforms.
        </p>
      </div>

      {/* Main Paste Bar */}
      <div className={`paste-hero-card ${url && !platform.isAllowed ? 'border-blocked' : ''}`}>
        <div className="paste-input-wrapper">
          <div className="paste-icon-badge" style={{ color: platform.color }}>
            <Link2 size={19} />
          </div>

          <input
            type="text"
            className="paste-input"
            placeholder="Paste a video or audio link…"
            spellCheck={false}
            value={url}
            onChange={(e) => handleUrlChange(e.target.value)}
            onKeyDown={handleKeyDown}
            autoFocus
          />

          {url ? (
            <button className="paste-action-btn-subtle" onClick={handleClear} title="Clear link">
              <X size={16} />
            </button>
          ) : (
            <button
              className="paste-action-btn"
              onClick={handlePasteFromClipboard}
              title="Paste link from clipboard"
            >
              <ClipboardPaste size={15} />
              <span>Paste</span>
            </button>
          )}

          <button
            className="btn-fetch"
            disabled={isInspecting || !url.trim() || !platform.isAllowed}
            onClick={() => inspectTargetUrl()}
          >
            {isInspecting ? (
              <>
                <Loader2 size={16} className="spin-animation" />
                <span>Fetching...</span>
              </>
            ) : (
              <>
                <span>Inspect</span>
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </div>

        {/* Dynamic Platform Pills (Clean names, without extra suffixes) */}
        <div className="platform-pills-bar">
          <div
            className="platform-detected-pill"
            style={{
              background: platform.badgeBg,
              borderColor: platform.badgeBorder,
              color: platform.color,
            }}
          >
            <span className="platform-dot" style={{ background: platform.color }} />
            <span>{platform.name}</span>
          </div>

          {/* Clean platform tags */}
          <div className="platforms-supported-tags">
            <span className="supported-tag">YouTube</span>
            <span className="supported-tag">TikTok</span>
            <span className="supported-tag">Spotify</span>
            <span className="supported-tag">Instagram</span>
            <span className="supported-tag">SoundCloud</span>
            <span className="supported-tag">Twitter</span>
            <span className="supported-tag">Twitch</span>
          </div>
        </div>

        {/* Whitelist Blocked Alert Banner */}
        {url.trim() && !platform.isAllowed && (
          <div className="whitelist-blocked-banner">
            <AlertTriangle size={16} color="var(--color-error)" />
            <div className="blocked-text-col">
              <strong>Domain Blocked:</strong> Only verified platforms (YouTube, TikTok, Spotify, Instagram, Twitter, SoundCloud, Twitch, Reddit, Vimeo, Facebook) are allowed.
            </div>
          </div>
        )}

        {/* Inspection Error Banner with Friendly Guidance */}
        {inspectError && platform.isAllowed && (
          <div className="whitelist-blocked-banner warning">
            <AlertTriangle size={16} color="var(--color-warning)" />
            <div className="blocked-text-col">
              <strong>Could not inspect link:</strong> {inspectError}
              {/age-restricted|browser cookies/i.test(inspectError) && (
                <div className="banner-tip">
                  Tip: Go to <strong>Advanced</strong> or <strong>Settings</strong> and select your browser under <em>Browser cookies</em>.
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Target anchor for smooth scrolling */}
      <div ref={resultsRef} />

      {/* Media Inspection Result Card (Displayed only after successful inspect) */}
      {mediaInfo && (
        <div className="media-preview-card">
          <div className="media-preview-left">
            {mediaInfo.thumbnail ? (
              <div className="media-thumb-box">
                <img src={mediaInfo.thumbnail} alt={mediaInfo.title} className="media-thumb-img" />
                {mediaInfo.duration > 0 && (
                  <span className="media-duration-badge">{formatDuration(mediaInfo.duration)}</span>
                )}
              </div>
            ) : (
              <div className="media-thumb-placeholder">
                {mediaInfo.isPlaylist ? (
                  <ListMusic size={32} className="icon-accent" />
                ) : mediaInfo.isAudioOnly ? (
                  <Music size={32} className="icon-accent" />
                ) : (
                  <Film size={32} className="icon-accent" />
                )}
              </div>
            )}

            <div className="media-meta-details">
              <div className="media-title-row">
                <span className="media-title-text" title={mediaInfo.title}>
                  {mediaInfo.isVideoAndPlaylist && playlistMode === 'single'
                    ? (mediaInfo.singleVideoTitle || mediaInfo.title)
                    : mediaInfo.title}
                </span>
              </div>
              <div className="media-subtitle-row">
                <span className="media-author-pill">{mediaInfo.author}</span>
                {mediaInfo.platform && (
                  <span className="media-platform-pill" style={{ color: platform.color }}>
                    {platform.name}
                  </span>
                )}
                {mediaInfo.isLive && <span className="media-live-badge">LIVE</span>}
                {mediaInfo.isPlaylist && (
                  <span className="media-type-badge playlist">
                    <ListMusic size={11} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                    {mediaInfo.isAlbum ? `ALBUM • ${mediaInfo.itemCount} TRACKS` : `PLAYLIST • ${mediaInfo.itemCount} ${isVideoJobOrPreset(selectedPreset, null, platform, mediaInfo) ? 'VIDEOS' : 'SONGS'}`}
                  </span>
                )}
                {!mediaInfo.isPlaylist && isAudioOnlyMedia && <span className="media-type-badge audio">AUDIO TRACK</span>}
                {!mediaInfo.isPlaylist && !isAudioOnlyMedia && <span className="media-type-badge video">VIDEO STREAM</span>}
              </div>
            </div>
          </div>

          <div className="media-preview-right">
            <button
              className="btn-studio-shortcut"
              onClick={() => onNavigateToStudio(url, mediaInfo)}
              title="Open in Advanced for custom codecs, bitrates, subtitles, or fast re-encoding"
            >
              <span>Custom in Advanced</span>
              <ExternalLink size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Mode Switcher for Links that are a Video inside a Playlist */}
      {mediaInfo?.isPlaylist && mediaInfo?.isVideoAndPlaylist && (
        <div className="playlist-mode-toggle-card page-view-animated">
          <div className="playlist-toggle-label">
            <span>Video in Playlist detected:</span>
          </div>
          <div className="playlist-toggle-buttons">
            <button
              type="button"
              className={`playlist-toggle-btn ${playlistMode === 'playlist' ? 'active' : ''}`}
              onClick={() => setPlaylistMode('playlist')}
            >
              <ListMusic size={14} />
              <span>Entire playlist · {mediaInfo.itemCount} items</span>
            </button>
            <button
              type="button"
              className={`playlist-toggle-btn ${playlistMode === 'single' ? 'active' : ''}`}
              onClick={() => setPlaylistMode('single')}
            >
              <Film size={14} />
              <span>This video only</span>
            </button>
          </div>
        </div>
      )}

      {/* Playlist Tracklist Preview Accordion */}
      {mediaInfo?.isPlaylist && mediaInfo.entries && mediaInfo.entries.length > 0 && (playlistMode === 'playlist' || !mediaInfo.isVideoAndPlaylist) && (
        <div className="playlist-preview-card page-view-animated">
          <button
            type="button"
            className={`playlist-preview-toggle-btn ${showTracklistPreview ? 'is-open' : ''}`}
            aria-expanded={showTracklistPreview}
            onClick={() => setShowTracklistPreview(!showTracklistPreview)}
          >
            <div className="playlist-toggle-title">
              <ListMusic size={15} className="icon-accent" />
              <span>{getItemUnit(selectedPreset, null, { capitalize: true, platform, mediaInfo })} in this playlist</span>
              <span className="count-pill">{mediaInfo.entries.length}</span>
            </div>
            <ChevronDown size={15} className="ui-collapsible-chevron-icon" />
          </button>

          <Collapsible open={showTracklistPreview}>
            <div className="playlist-preview-list">
              {mediaInfo.entries.map((entry, idx) => (
                <div key={entry.id || idx} className="playlist-preview-item">
                  <span className="preview-item-idx">#{idx + 1}</span>
                  <div className="preview-item-info">
                    <span className="preview-item-title">{entry.title}</span>
                    <span className="preview-item-author">{entry.author}</span>
                  </div>
                  {entry.duration > 0 && (
                    <span className="preview-item-duration">{formatDuration(entry.duration)}</span>
                  )}
                </div>
              ))}
            </div>
          </Collapsible>
        </div>
      )}

      {/* Quick Download Presets (Displayed only after inspecting the media) */}
      {mediaInfo && (
        <div className="preset-grid-section page-view-animated">
          <div className="section-header-bar">
            <span className="section-label">
              {isAudioOnlyMedia ? 'Audio Download Presets' : 'Quick Download Presets'}
            </span>
            <span className="section-hint">Optimized 1-click presets for {platform.name}</span>
          </div>

          <div className="preset-cards-grid" role="radiogroup" aria-label="Download preset">
            {presets.map((preset) => (
              <PresetCard
                key={preset.id}
                preset={preset}
                selected={selectedPreset === preset.id}
                onSelect={setSelectedPreset}
              />
            ))}
          </div>

          {/* Action Bar */}
          <div className="instant-action-bar">
            <div className="instant-action-left">
              <span className="output-target-label">Saving to:</span>
              <span className="output-target-path" title={defaultOutputDir}>
                {defaultOutputDir || 'Downloads/itzDownloader'}
              </span>
            </div>

            <div className="instant-action-right">
              {currentActiveJob ? (
                <button className="btn-secondary" onClick={onNavigateToQueue}>
                  <Layers size={16} />
                  <span>View in Queue · {Math.round(currentActiveJob.progress?.percent || 0)}%</span>
                </button>
              ) : (
                <button
                  className="btn-download-primary"
                  onClick={() => handleStartDownload(selectedPreset)}
                  disabled={isInspecting || !url.trim()}
                >
                  <Sparkles size={17} />
                  <span>
                    {mediaInfo?.isPlaylist && (playlistMode === 'playlist' || !mediaInfo.isVideoAndPlaylist)
                      ? `Download ${mediaInfo.itemCount || 0} ${getItemUnit(selectedPreset, null, { platform, mediaInfo })}`
                      : 'Download Now'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
