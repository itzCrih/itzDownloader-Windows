const WHITELIST_DOMAINS = [
  // YouTube
  'youtube.com', 'youtu.be', 'm.youtube.com', 'music.youtube.com',
  // TikTok (including mobile shortlinks)
  'tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'v.tiktok.com', 'm.tiktok.com', 'mv.tiktok.com',
  // Spotify
  'spotify.com', 'open.spotify.com',
  // Instagram & Threads
  'instagram.com', 'instagr.am', 'threads.net',
  // Twitter (X)
  'twitter.com', 'x.com', 't.co',
  // SoundCloud
  'soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com',
  // Twitch
  'twitch.tv', 'clips.twitch.tv',
  // Facebook
  'facebook.com', 'fb.watch', 'fb.com', 'm.facebook.com',
  // Reddit
  'reddit.com', 'v.redd.it', 'redd.it',
  // Vimeo
  'vimeo.com', 'player.vimeo.com',
  // Pinterest
  'pinterest.com', 'pin.it',
  // Dailymotion
  'dailymotion.com', 'dai.ly',
  // Bilibili
  'bilibili.com', 'b23.tv',
  // Bandcamp & Audio
  'bandcamp.com', 'podcasts.apple.com',
  // Streamable & Kick
  'streamable.com', 'kick.com',
];

function isDomainAllowed(targetUrl = '') {
  try {
    const raw = (targetUrl || '').trim();
    if (!raw) return false;
    const parsed = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return WHITELIST_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch (e) {
    return false;
  }
}

function validateMediaUrl(targetUrl = '') {
  const clean = (targetUrl || '').trim();
  if (!clean) return { isValid: false, error: 'Please enter a URL.' };

  let parsed;
  try {
    parsed = new URL(clean.startsWith('http://') || clean.startsWith('https://') ? clean : `https://${clean}`);
  } catch (e) {
    return { isValid: false, error: 'The entered text is not a valid URL.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
  const search = parsed.search.toLowerCase();

  if (!isDomainAllowed(clean)) {
    return {
      isValid: false,
      error: 'This domain is not in the verified whitelist. Only safe, trusted platforms (YouTube, TikTok, Spotify, Instagram, Twitter, etc.) are allowed.',
    };
  }

  // Root domain check (e.g. https://youtube.com, https://tiktok.com, https://open.spotify.com)
  if ((pathname === '' || pathname === '/') && !search) {
    return {
      isValid: false,
      error: `You entered the home page (${host}). Please provide a direct link to a video, song, reel, or track.`,
    };
  }

  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    const isVideo = pathname === '/watch' && (parsed.searchParams.has('v') || search.includes('v='));
    const isShort = pathname.startsWith('/shorts/');
    const isLive = pathname.startsWith('/live/');
    const isEmbed = pathname.startsWith('/embed/');
    const isPlaylist = (pathname === '/playlist' || pathname.startsWith('/playlist') || pathname === '/watch') && (parsed.searchParams.has('list') || search.includes('list='));

    if (pathname.startsWith('/@') || pathname.startsWith('/channel/') || pathname.startsWith('/c/') || pathname.startsWith('/user/')) {
      return {
        isValid: false,
        error: 'This link points to a YouTube channel or creator profile. Please provide a direct video or shorts link.',
      };
    }
    if (pathname.startsWith('/feed') || pathname.startsWith('/trending') || pathname.startsWith('/explore')) {
      return {
        isValid: false,
        error: 'This link points to a YouTube feed tab, not a downloadable video.',
      };
    }
    if (!isVideo && !isShort && !isLive && !isEmbed && !isPlaylist) {
      return {
        isValid: false,
        error: 'Please enter a valid YouTube video link (e.g. https://youtube.com/watch?v=... or https://youtu.be/...)',
      };
    }
  } else if (host === 'youtu.be') {
    if (pathname === '' || pathname === '/') {
      return { isValid: false, error: 'Please provide a valid youtu.be video link with a video ID.' };
    }
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    if (pathname.startsWith('/@') && !pathname.includes('/video/') && !pathname.includes('/photo/')) {
      return {
        isValid: false,
        error: 'This link points to a TikTok user profile. Please provide a direct link to a TikTok video or sound.',
      };
    }
    if (pathname === '/foryou' || pathname === '/explore' || pathname === '/live') {
      return {
        isValid: false,
        error: 'This link points to a TikTok feed tab. Please provide a direct video link.',
      };
    }
  }

  if (host === 'spotify.com' || host.endsWith('.spotify.com')) {
    const spotifyPath = pathname.replace(/^\/intl-[a-z-]+/, '');
    const isTrack = spotifyPath.startsWith('/track/');
    const isAlbum = spotifyPath.startsWith('/album/');
    const isPlaylist = spotifyPath.startsWith('/playlist/');
    const isEpisode = spotifyPath.startsWith('/episode/');
    if (!isTrack && !isAlbum && !isPlaylist && !isEpisode) {
      return {
        isValid: false,
        error: 'Please provide a direct Spotify track, album, or playlist link (e.g. open.spotify.com/track/...)',
      };
    }
  }

  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    const isPost = pathname.startsWith('/p/') || pathname.startsWith('/reel/') || pathname.startsWith('/reels/') || pathname.startsWith('/tv/');
    if (!isPost) {
      return {
        isValid: false,
        error: 'This link points to an Instagram profile or feed. Please provide a direct reel, post, or video link.',
      };
    }
  }

  if (host === 'twitter.com' || host === 'x.com') {
    const isStatus = pathname.includes('/status/');
    if (!isStatus) {
      return {
        isValid: false,
        error: 'This link points to a Twitter/X profile or feed. Please provide a direct tweet or post link containing media.',
      };
    }
  }

  return { isValid: true };
}

const PLATFORM_HOSTS = [
  ['youtube', ['youtube.com', 'youtu.be']],
  ['tiktok', ['tiktok.com']],
  ['spotify', ['spotify.com']],
  ['instagram', ['instagram.com', 'instagr.am', 'threads.net']],
  ['twitter', ['twitter.com', 'x.com', 't.co']],
  ['soundcloud', ['soundcloud.com']],
  ['twitch', ['twitch.tv']],
  ['facebook', ['facebook.com', 'fb.watch', 'fb.com']],
  ['reddit', ['reddit.com', 'redd.it']],
  ['vimeo', ['vimeo.com']],
];

function detectPlatform(url = '') {
  if (/^ytsearch\d*:/i.test(url)) return 'youtube';
  let host;
  try {
    host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
  } catch (e) {
    return 'generic';
  }
  const match = PLATFORM_HOSTS.find(([, domains]) => domains.some((d) => host === d || host.endsWith(`.${d}`)));
  return match ? match[0] : 'generic';
}

/** Localized Spotify links (open.spotify.com/intl-it/track/…) work like the plain ones. */
function normalizeMediaUrl(url = '') {
  const clean = url.trim();
  const withProtocol = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  return withProtocol.replace(/^(https?:\/\/(?:[\w-]+\.)?spotify\.com)\/intl-[a-z-]+\//i, '$1/');
}

module.exports = { WHITELIST_DOMAINS, isDomainAllowed, validateMediaUrl, detectPlatform, normalizeMediaUrl };
