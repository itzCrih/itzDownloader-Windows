import React from 'react';
import { DownloadCloud } from 'lucide-react';

export default function EngineSetupModal({ state }) {
  const percent = Math.max(0, Math.min(100, Math.round(state.percent || 0)));
  return (
    <div className="setup-overlay" role="dialog" aria-modal="true" aria-label="Setting up">
      <div className="popup-surface setup-dialog">
        <div className="popup-head">
          <div className="popup-icon"><DownloadCloud size={19} /></div>
          <div className="popup-text">
            <div className="popup-title">{state.title || 'Setting up itzDownloader'}</div>
            <div className="popup-sub">{state.detail || 'This only happens once.'}</div>
          </div>
          <span className="popup-percent">{percent}%</span>
        </div>
        <div className="popup-track">
          <div className="popup-fill" style={{ width: `${Math.max(4, percent)}%` }} />
        </div>
      </div>
    </div>
  );
}
