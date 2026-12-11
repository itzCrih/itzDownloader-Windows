import React, { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';

const COUNTDOWN_SECONDS = 8;

/**
 * Non-blocking card for app updates. The download runs in the background, then
 * the app restarts on its own as soon as no download is running.
 */
export default function UpdateCard({ updateState, busy, onInstall }) {
  const { status, latestVersion, downloadPercent } = updateState;
  const [postponed, setPostponed] = useState(false);
  const [seconds, setSeconds] = useState(COUNTDOWN_SECONDS);
  const counting = status === 'downloaded' && !busy && !postponed;

  useEffect(() => {
    if (!counting) {
      setSeconds(COUNTDOWN_SECONDS);
      return undefined;
    }
    const timer = setInterval(() => setSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  useEffect(() => {
    if (counting && seconds === 0) onInstall();
  }, [counting, seconds]);

  if (!['downloading', 'downloaded', 'installing'].includes(status)) return null;
  if (status === 'downloaded' && postponed) return null;

  const version = latestVersion ? `v${latestVersion}` : '';
  let title = `Downloading update ${version}`;
  let detail = 'You can keep using the app.';
  if (status === 'downloaded') {
    title = `Update ${version} ready`;
    detail = busy ? 'It will install as soon as your downloads finish.' : `Restarting in ${seconds}s…`;
  } else if (status === 'installing') {
    title = `Installing ${version}`;
    detail = 'The app will reopen by itself.';
  }

  return (
    <div className="popup-surface update-card" role="status">
      <div className="popup-head">
        <div className="popup-icon"><Sparkles size={18} /></div>
        <div className="popup-text">
          <div className="popup-title">{title}</div>
          <div className="popup-sub">{detail}</div>
        </div>
        {status === 'downloading' && <span className="popup-percent">{downloadPercent}%</span>}
      </div>
      {status === 'downloading' && (
        <div className="popup-track">
          <div className="popup-fill" style={{ width: `${Math.max(4, downloadPercent)}%` }} />
        </div>
      )}
      {status === 'downloaded' && (
        <div className="popup-actions">
          <button type="button" className="popup-btn" onClick={() => setPostponed(true)}>When I close</button>
          <button type="button" className="popup-btn primary" onClick={onInstall}>Restart now</button>
        </div>
      )}
    </div>
  );
}
