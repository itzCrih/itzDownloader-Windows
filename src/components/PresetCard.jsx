import React from 'react';
import { Film, Music, Headphones, FileAudio, Radio } from 'lucide-react';

const MP3 = {
  id: 'mp3_320',
  title: 'MP3 Audio',
  desc: 'Highest MP3 quality with embedded title, artist and cover art.',
  specs: ['320 kbps', 'Tags & cover', '.MP3'],
  icon: Headphones,
  tone: 'purple',
  badge: 'Music',
};
const FLAC = {
  id: 'flac',
  title: 'Studio FLAC',
  desc: 'Lossless container: nothing is lost after the original stream.',
  specs: ['Lossless', 'Tags & cover', '.FLAC'],
  icon: Music,
  tone: 'green',
  badge: 'Audiophile',
};
const FULL_HD = {
  id: '1080p',
  title: 'Full HD 1080p',
  desc: 'Balanced file size and crisp quality. Fast to download.',
  specs: ['1080p Max', 'Fastest', '.MP4'],
  icon: Film,
  tone: 'blue',
  badge: 'Standard',
};

const AUDIO_PRESETS = [
  { ...MP3, tone: 'gold', badge: 'Recommended' },
  FLAC,
  {
    id: 'wav',
    title: 'WAV Audio',
    desc: 'Uncompressed PCM waveform, ready for editing in any DAW.',
    specs: ['Raw PCM', 'Studio DAW', '.WAV'],
    icon: FileAudio,
    tone: 'blue',
    badge: 'Uncompressed',
  },
  {
    id: 'aac',
    title: 'AAC / M4A Audio',
    desc: 'Native format for iPhone, iPad, Apple Music and modern devices.',
    specs: ['AAC', 'Apple Music', '.M4A'],
    icon: Radio,
    tone: 'purple',
    badge: 'Apple',
  },
];

const TIKTOK_PRESETS = [
  {
    id: 'tiktok_clean',
    title: 'No-Watermark Video',
    desc: 'Original vertical video stream without platform logos.',
    specs: ['Original', 'No Watermark', '.MP4'],
    icon: Film,
    tone: 'gold',
    badge: 'Recommended',
  },
  { ...MP3, title: 'Audio Only', desc: 'Save the background sound or music as a standalone MP3.', badge: 'Soundtrack' },
];

const VIDEO_PRESETS = [
  {
    id: 'best_video',
    title: 'Best Quality Video',
    desc: 'Best H.264 stream, ready for every player and editor. For 4K use Advanced.',
    specs: ['H.264', 'Stereo Audio', '.MP4'],
    icon: Film,
    tone: 'gold',
    badge: 'Recommended',
  },
  FULL_HD,
  MP3,
  FLAC,
];

/** Presets that make sense for the inspected media. */
export function getPresets({ isAudioOnly, isTikTok }) {
  if (isAudioOnly) return AUDIO_PRESETS;
  return isTikTok ? TIKTOK_PRESETS : VIDEO_PRESETS;
}

export default function PresetCard({ preset, selected, onSelect }) {
  const { id, title, desc, specs, icon: Icon, tone, badge } = preset;
  return (
    <div
      role="radio"
      tabIndex={0}
      aria-checked={selected}
      className={`preset-card ${selected ? 'selected' : ''}`}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onSelect(id);
      }}
    >
      <div className="preset-card-top">
        <div className={`preset-icon-box ${tone}`}>
          <Icon size={20} />
        </div>
        <span className={`preset-badge ${tone}`}>{badge}</span>
      </div>
      <div className="preset-title">{title}</div>
      <div className="preset-desc">{desc}</div>
      <div className="preset-specs">
        {specs.map((spec, i) => (
          <React.Fragment key={spec}>
            {i > 0 && <span>•</span>}
            <span>{spec}</span>
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
