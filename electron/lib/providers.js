const { fetchText, fetchJson } = require('./http');

const TIKTOK_ID = /(\d{17,21})/;

// ---------- Spotify ----------
// Spotify streams are DRM protected: only public metadata is read here, the
// audio is then searched on YouTube through `targetSearch`.

const cleanArtist = (name = '') => {
  const artist = String(name || '').trim();
  return /^(spotify|spotify artist)$/i.test(artist) ? '' : artist;
};

const joinArtists = (artists) => (Array.isArray(artists) ? artists.map((a) => a.name).filter(Boolean).join(', ') : '');

const buildSearch = (artist, title) => `ytsearch1:${artist ? `${artist} - ` : ''}${title} official audio`;

async function fetchSpotifyEntity(spotifyUrl) {
  const embedUrl = spotifyUrl.split('?')[0].replace(/spotify\.com\/(?:embed\/)?/, 'spotify.com/embed/');
  const html = await fetchText(embedUrl);
  const marker = html.indexOf('__NEXT_DATA__');
  if (marker === -1) return null;
  const start = html.indexOf('>', marker) + 1;
  const data = JSON.parse(html.slice(start, html.indexOf('</script>', start)));
  return data.props?.pageProps?.state?.data?.entity || null;
}

function spotifyTrack(url, { title, artist, duration = 0, thumbnail = null }) {
  return {
    url,
    title,
    author: artist || 'Unknown Artist',
    duration,
    thumbnail,
    platform: 'spotify',
    isPlaylist: false,
    isLive: false,
    isAudioOnly: true,
    targetSearch: buildSearch(artist, title),
    resolutions: [],
  };
}

async function inspectSpotify(url) {
  const isCollection = /\/(playlist|album)\//.test(url);
  const entity = await fetchSpotifyEntity(url).catch(() => null);

  if (isCollection) {
    if (!Array.isArray(entity?.trackList) || entity.trackList.length === 0) {
      throw new Error('Could not read this Spotify playlist or album. Check that it is public.');
    }
    const isAlbum = url.includes('/album/');
    const title = entity.name || (isAlbum ? 'Spotify Album' : 'Spotify Playlist');
    const author = entity.subtitle || joinArtists(entity.artists) || 'Spotify';
    const thumbnail = entity.coverArt?.sources?.[0]?.url || entity.visualIdentity?.image?.[0]?.url || null;
    const entries = entity.trackList.map((track, i) => {
      const id = track.uri ? track.uri.split(':').pop() : `track_${i}`;
      const artist = cleanArtist(track.subtitle || joinArtists(track.artists) || (isAlbum ? author : ''));
      const trackTitle = track.title || `Track ${i + 1}`;
      return {
        index: i + 1,
        id,
        title: trackTitle,
        author: artist || 'Unknown Artist',
        duration: Math.round((track.duration || 0) / 1000),
        thumbnail,
        url: `https://open.spotify.com/track/${id}`,
        targetSearch: buildSearch(artist, trackTitle),
      };
    });
    return {
      url,
      title,
      author,
      duration: entries.reduce((sum, e) => sum + e.duration, 0),
      thumbnail,
      platform: 'spotify',
      isPlaylist: true,
      isAlbum,
      isLive: false,
      isAudioOnly: true,
      itemCount: entries.length,
      entries,
      resolutions: [],
    };
  }

  const title = entity?.name || entity?.title;
  if (title) {
    return spotifyTrack(url, {
      title,
      artist: cleanArtist(joinArtists(entity.artists) || entity.subtitle),
      duration: Math.round((entity.duration || 0) / 1000),
      thumbnail: entity.visualIdentity?.image?.[0]?.url || entity.coverArt?.sources?.[0]?.url || null,
    });
  }

  // Fallback: oEmbed only exposes the title and the cover
  const oembed = await fetchJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`).catch(() => null);
  if (!oembed?.title) throw new Error('Could not retrieve Spotify track details. Check if the link is public.');
  return spotifyTrack(url, { title: oembed.title, artist: '', thumbnail: oembed.thumbnail_url || null });
}

// ---------- TikTok ----------

const canonicalTikTokUrl = (id) => `https://www.tiktok.com/@tiktok/video/${id}`;

/** Resolve mobile share links (vm./vt.tiktok.com) to a canonical video URL. */
async function resolveTikTokUrl(url) {
  const direct = url.match(TIKTOK_ID);
  if (direct) return canonicalTikTokUrl(direct[1]);
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const location = res.headers.get('location');
    if (!location) return url;
    const id = decodeURIComponent(location).match(TIKTOK_ID);
    return id ? canonicalTikTokUrl(id[1]) : location;
  } catch (e) {
    return url;
  }
}

// TikWM's free API rejects more than one request per second
const TIKWM_INTERVAL_MS = 1200;
let tikWmQueue = Promise.resolve();

function queryTikWm(url) {
  const turn = tikWmQueue;
  tikWmQueue = turn.then(() => new Promise((resolve) => setTimeout(resolve, TIKWM_INTERVAL_MS)));
  return turn.then(() => fetchJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`));
}

/** TikWM exposes the clean stream without watermark or login wall. */
async function inspectTikTok(url) {
  const query = async (target) => {
    const { code, data } = await queryTikWm(target);
    if (code !== 0 || !data) throw new Error('TikTok API could not retrieve this video.');
    // Photo slideshows report their soundtrack as "play"
    const isSlideshow = Array.isArray(data.images) && data.images.length > 0;
    return {
      url,
      id: String(data.id || ''),
      title: (data.title || '').trim() || 'TikTok Video',
      author: data.author?.nickname || (data.author?.unique_id ? `@${data.author.unique_id}` : 'TikTok Creator'),
      createdAt: data.create_time ? data.create_time * 1000 : null,
      duration: data.duration || 0,
      thumbnail: data.cover || data.origin_cover || null,
      platform: 'tiktok',
      isPlaylist: false,
      isLive: false,
      isAudioOnly: isSlideshow,
      resolutions: [],
      tiktokDirectVideo: isSlideshow ? null : data.play || null,
      tiktokDirectAudio: data.music || (isSlideshow ? data.play : null) || null,
    };
  };

  const resolved = await resolveTikTokUrl(url);
  try {
    return await query(resolved);
  } catch (err) {
    if (resolved === url) throw err;
    return query(url);
  }
}

module.exports = { inspectSpotify, inspectTikTok };
