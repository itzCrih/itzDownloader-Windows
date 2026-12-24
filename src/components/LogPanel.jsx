import React, { useEffect, useState } from 'react';
import { Terminal, ChevronDown, Copy, Check } from 'lucide-react';
import { Collapsible } from './ui/Collapsible';

/** Expandable engine log with a copy button, shown under every queue card. */
export default function LogPanel({ logs, onShowToast }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!logs?.length) return null;

  const handleCopy = async () => {
    const ok = await window.itzDownloaderAPI?.writeClipboard(logs.join('\n'));
    if (ok) setCopied(true);
    else onShowToast('Could not copy the log.', 'error');
  };

  return (
    <div className="queue-logs-accordion">
      <div className="queue-logs-header-bar">
        <button type="button" className="queue-logs-toggle-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Terminal size={13} />
          <span>Engine log ({logs.length} {logs.length === 1 ? 'line' : 'lines'})</span>
          <ChevronDown size={13} className={`ui-collapsible-chevron-icon ${open ? 'is-open' : ''}`} />
        </button>
        <button type="button" className={`btn-copy-logs ${copied ? 'is-copied' : ''}`} onClick={handleCopy} title="Copy the whole log">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Copied!' : 'Copy log'}</span>
        </button>
      </div>
      <Collapsible open={open}>
        <div className="queue-log-terminal">
          {open && logs.map((line, idx) => (
            <div key={idx} className="terminal-log-line">{line}</div>
          ))}
        </div>
      </Collapsible>
    </div>
  );
}
